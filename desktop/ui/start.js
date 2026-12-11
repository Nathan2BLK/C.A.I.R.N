// Cairn desktop start page.
// Talks to the app only through window.__TAURI__ (invoke + the cairn://state event).
// Everything that comes from the system (paths, errors, log lines) is written with textContent, never as HTML.
(function () {
  'use strict';

  var PHASES = ['checking', 'needs-node', 'needs-repo', 'cloning', 'starting', 'ready', 'error'];
  var PANEL_OF = {
    'checking': 'boot', 'starting': 'boot', 'ready': 'boot',
    'needs-node': 'node', 'needs-repo': 'repo', 'cloning': 'clone', 'error': 'error'
  };
  var MOOD_OF = {
    'checking': 'working', 'starting': 'working', 'cloning': 'working',
    'needs-node': 'idle', 'needs-repo': 'idle', 'ready': 'done', 'error': 'error'
  };
  var BOOT_TEXT = {
    'checking': ['Checking this computer…', 'This takes a few seconds.'],
    'starting': ['Starting your hub…', 'Cairn runs on this computer, in the background.'],
    'ready': ['Opening your hub…', 'Everything is in place.']
  };
  var MAX_TEXT = 4000;
  var MAX_LOG_LINES = 200;
  var EASE_OUT = 'cubic-bezier(0.16, 1, 0.3, 1)';

  var reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  var $ = function (id) { return document.getElementById(id); };

  var el = {
    body: document.body,
    logo: $('logo'),
    live: $('live'),
    panels: Array.prototype.slice.call(document.querySelectorAll('.panel')),
    bootTitle: $('boot-title'),
    bootSub: $('boot-sub'),
    nodeTitle: $('node-title'),
    nodeFinding: $('node-finding-text'),
    defaultRepo: $('default-repo'),
    gitNote: $('git-note'),
    defaultActions: $('default-actions'),
    gitActions: $('git-actions'),
    choiceDefault: $('choice-default'),
    repoError: $('repo-error'),
    repoErrorText: $('repo-error-text'),
    cloneLog: $('clone-log'),
    cloneDest: $('clone-dest'),
    errorMessage: $('error-message'),
    errorDetails: $('error-details'),
    errorLog: $('error-log'),
    actionError: $('action-error'),
    footApp: $('foot-app'),
    footSep: $('foot-sep'),
    footCairn: $('foot-cairn'),
    footPreview: $('foot-preview')
  };

  // ---------- state hygiene ----------

  function text(value) {
    if (typeof value !== 'string') return null;
    var trimmed = value.trim();
    if (!trimmed) return null;
    return trimmed.length > MAX_TEXT ? trimmed.slice(0, MAX_TEXT) + '…' : trimmed;
  }

  // Never trust the shape: every field is checked before it reaches the page.
  function normalize(raw) {
    var s = raw && typeof raw === 'object' ? raw : {};
    var log = Array.isArray(s.log) ? s.log.filter(function (l) { return typeof l === 'string'; }).slice(-MAX_LOG_LINES) : [];
    return {
      phase: PHASES.indexOf(s.phase) >= 0 ? s.phase : 'checking',
      appVersion: text(s.appVersion),
      node: text(s.node),
      nodeVersion: text(s.nodeVersion),
      nodeSupported: s.nodeSupported === true,
      git: text(s.git),
      repo: text(s.repo),
      defaultRepo: text(s.defaultRepo),
      url: text(s.url),
      cairnVersion: text(s.cairnVersion),
      error: text(s.error),
      log: log
    };
  }

  function version(v) {
    return v ? 'v' + v.replace(/^v/i, '') : null;
  }

  function lastLogLine(log) {
    for (var i = log.length - 1; i >= 0; i--) {
      var parts = log[i].split(/[\r\n]+/);
      for (var j = parts.length - 1; j >= 0; j--) {
        var line = parts[j].trim();
        if (line) return line.length > 300 ? line.slice(0, 300) + '…' : line;
      }
    }
    return '';
  }

  // ---------- small DOM helpers ----------

  function setText(node, value) {
    var next = value || '';
    if (node.textContent !== next) node.textContent = next;
  }

  // Same as setText, with a short fade when the words change.
  function swapText(node, value) {
    var next = value || '';
    if (node.textContent === next) return;
    var hadText = node.textContent !== '';
    node.textContent = next;
    if (hadText && !reducedMotion.matches && node.animate) {
      node.animate(
        [{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' }],
        { duration: 300, easing: EASE_OUT }
      );
    }
  }

  function setCheck(name, state, value) {
    var row = document.querySelector('.check[data-check="' + name + '"]');
    if (!row) return;
    if (row.getAttribute('data-state') !== state) row.setAttribute('data-state', state);
    var valueNode = row.querySelector('[data-value]');
    setText(valueNode, value);
    valueNode.title = value && value.length > 28 ? value : '';
  }

  // ---------- panels ----------

  var shownPanel = 'boot';
  var swapTimer = 0;
  var enterTimer = 0;
  var focusNext = false;

  function panelByName(name) {
    for (var i = 0; i < el.panels.length; i++) {
      if (el.panels[i].getAttribute('data-panel') === name) return el.panels[i];
    }
    return null;
  }

  function showPanel(name) {
    if (name === shownPanel) return;
    shownPanel = name;
    var target = panelByName(name);
    var instant = reducedMotion.matches;
    window.clearTimeout(swapTimer);
    window.clearTimeout(enterTimer);

    el.panels.forEach(function (p) {
      p.classList.remove('is-entering');
      if (!p.hidden && p !== target) p.classList.add('is-leaving');
    });

    var swap = function () {
      var before = el.logo.getBoundingClientRect().top;
      el.panels.forEach(function (p) {
        p.classList.remove('is-leaving');
        p.hidden = p !== target;
      });
      if (!instant) {
        target.classList.add('is-entering');
        enterTimer = window.setTimeout(function () { target.classList.remove('is-entering'); }, 700);
        // The page is centred, so a taller or shorter panel moves the logo: glide it instead of jumping.
        var delta = before - el.logo.getBoundingClientRect().top;
        if (Math.abs(delta) > 0.5 && el.logo.animate) {
          el.logo.animate(
            [{ transform: 'translateY(' + delta + 'px)' }, { transform: 'none' }],
            { duration: 420, easing: EASE_OUT }
          );
        }
      }
      if (focusNext) {
        focusNext = false;
        var heading = target.querySelector('.title');
        if (heading) heading.focus({ preventScroll: true });
      }
    };

    if (instant) swap();
    else swapTimer = window.setTimeout(swap, 180);
  }

  // ---------- logo ----------

  var settleTimer = 0;
  function setMood(mood) {
    var previous = el.logo.getAttribute('data-mood');
    if (previous === mood) return;
    el.logo.setAttribute('data-mood', mood);
    if (previous === 'working' && !el.logo.classList.contains('is-arriving')) {
      el.logo.classList.add('is-settling');
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(function () { el.logo.classList.remove('is-settling'); }, 720);
    }
  }
  window.setTimeout(function () { el.logo.classList.remove('is-arriving'); }, 1150);

  // ---------- render ----------

  var lastAnnounced = '';
  function announce(message) {
    if (message === lastAnnounced) return;
    lastAnnounced = message;
    el.live.textContent = message;
  }

  function renderBoot(s) {
    var words = BOOT_TEXT[s.phase];
    swapText(el.bootTitle, words[0]);
    swapText(el.bootSub, words[1]);
    var checking = s.phase === 'checking';

    if (s.node && s.nodeSupported) setCheck('node', 'ok', version(s.nodeVersion) || 'Found');
    else if (s.node) setCheck('node', 'warn', (version(s.nodeVersion) || 'Found') + ', too old');
    else setCheck('node', checking ? 'pending' : 'none', checking ? 'Looking…' : 'Not found');

    if (s.git) setCheck('git', 'ok', 'Found');
    else setCheck('git', checking ? 'pending' : 'none', checking ? 'Looking…' : 'Not found');

    if (s.repo) setCheck('repo', 'ok', s.repo);
    else setCheck('repo', checking ? 'pending' : 'none', checking ? 'Looking…' : 'Not set');

    if (s.phase === 'ready') setCheck('hub', 'ok', s.url ? s.url.replace(/^https?:\/\//, '').replace(/\/$/, '') : 'Running');
    else if (s.phase === 'starting') setCheck('hub', 'pending', 'Starting…');
    else setCheck('hub', 'idle', 'Waiting');
  }

  function renderNode(s) {
    if (s.node && !s.nodeSupported) {
      setText(el.nodeTitle, 'Node.js needs an update');
      setText(el.nodeFinding, s.nodeVersion
        ? 'This computer has Node.js ' + version(s.nodeVersion) + ', which is too old for Cairn.'
        : 'This computer has a version of Node.js that is too old for Cairn.');
    } else {
      setText(el.nodeTitle, 'Cairn needs Node.js');
      setText(el.nodeFinding, 'Node.js was not found on this computer.');
    }
  }

  function renderRepo(s) {
    setText(el.defaultRepo, s.defaultRepo || 'the Cairn data folder');
    var noGit = !s.git;
    el.gitNote.hidden = !noGit;
    el.gitActions.hidden = !noGit;
    el.defaultActions.hidden = noGit;
    el.choiceDefault.classList.toggle('is-unavailable', noGit);
    setText(el.repoErrorText, s.error);
    el.repoError.hidden = !s.error;
  }

  function renderClone(s) {
    swapText(el.cloneLog, lastLogLine(s.log) || 'Downloading…');
    setText(el.cloneDest, s.defaultRepo || '');
    el.cloneDest.parentNode.hidden = !s.defaultRepo;
  }

  function renderError(s) {
    setText(el.errorMessage, s.error || 'Something went wrong while starting Cairn.');
    var log = s.log.join('\n');
    setText(el.errorLog, log);
    el.errorDetails.hidden = !log;
  }

  function summary(s) {
    switch (s.phase) {
      case 'checking': return 'Checking this computer.';
      case 'starting': return 'Starting your hub.';
      case 'ready': return 'Your hub is ready. Opening it now.';
      case 'needs-node': return el.nodeTitle.textContent + '. ' + el.nodeFinding.textContent;
      case 'needs-repo': return 'Choose where Cairn lives.' + (s.error ? ' ' + s.error : '');
      case 'cloning': return 'Downloading Cairn. This only happens once.';
      case 'error': return 'Cairn could not start. ' + (s.error || '');
    }
    return '';
  }

  var lastPhase = null;
  function render(raw) {
    var s = normalize(raw);
    releaseButtons();

    setText(el.footApp, s.appVersion ? 'Cairn desktop ' + s.appVersion : 'Cairn desktop');
    setText(el.footCairn, s.cairnVersion ? 'Cairn ' + s.cairnVersion : '');
    el.footCairn.hidden = el.footSep.hidden = !s.cairnVersion;

    var panel = PANEL_OF[s.phase];
    if (panel === 'boot') renderBoot(s);
    else if (panel === 'node') renderNode(s);
    else if (panel === 'repo') renderRepo(s);
    else if (panel === 'clone') renderClone(s);
    else renderError(s);

    if (s.phase !== lastPhase) {
      lastPhase = s.phase;
      el.body.setAttribute('data-phase', s.phase);
      if (s.phase !== 'error') el.errorDetails.open = false;
      hideActionError();
    }
    setMood(MOOD_OF[s.phase]);
    if (panel === shownPanel && !busyButton) focusNext = false;
    showPanel(panel);
    announce(summary(s));
  }

  // ---------- actions ----------

  var COMMANDS = {
    'retry': { name: 'retry', wait: 'state' },
    'use_default_repo': { name: 'use_default_repo', wait: 'state' },
    'pick_repo': { name: 'pick_repo', wait: 'call' },
    'download-node': { name: 'open_download', args: { what: 'node' }, wait: 'call',
      failed: 'The download page did not open. In your browser, go to nodejs.org and download Node.js from there.' },
    'download-git': { name: 'open_download', args: { what: 'git' }, wait: 'call',
      failed: 'The download page did not open. In your browser, go to git-scm.com and download Git from there.' }
  };
  var buttons = Array.prototype.slice.call(document.querySelectorAll('button[data-action]'));
  var busyButton = null;
  var busyTimer = 0;

  function lockButtons(active, ms) {
    busyButton = active;
    active.setAttribute('aria-busy', 'true');
    buttons.forEach(function (b) { b.disabled = true; });
    window.clearTimeout(busyTimer);
    busyTimer = window.setTimeout(releaseButtons, ms);
  }

  function releaseButtons() {
    if (!busyButton) return;
    var had = busyButton;
    busyButton = null;
    window.clearTimeout(busyTimer);
    had.removeAttribute('aria-busy');
    buttons.forEach(function (b) { b.disabled = false; });
    // Give the keyboard its place back when the screen did not change.
    if (document.activeElement === document.body && had.offsetParent !== null) had.focus({ preventScroll: true });
  }

  function showActionError(message) {
    el.actionError.textContent = message;
    el.actionError.hidden = false;
  }
  function hideActionError() {
    el.actionError.hidden = true;
    el.actionError.textContent = '';
  }

  function run(button) {
    var command = COMMANDS[button.getAttribute('data-action')];
    if (!command || busyButton) return;
    hideActionError();
    focusNext = true;
    // 'state': the app answers with a new state; 'call': the call returning is the answer.
    lockButtons(button, command.wait === 'state' ? 6000 : 20000);
    var done = function () {
      if (command.wait === 'call') window.setTimeout(function () { focusNext = false; releaseButtons(); }, 500);
    };
    var call;
    try {
      call = Promise.resolve(bridge.invoke(command.name, command.args));
    } catch (error) {
      call = Promise.reject(error);
    }
    call.then(done, function () {
      focusNext = false;
      releaseButtons();
      showActionError(command.failed || 'That did not work. Please try again.');
    });
  }

  document.addEventListener('click', function (event) {
    var button = event.target instanceof Element ? event.target.closest('button[data-action]') : null;
    if (button && !button.disabled) run(button);
  });

  // ---------- bridge: the real app, or a preview in a plain browser ----------

  function tauriBridge(tauri) {
    return {
      invoke: function (name, args) { return tauri.core.invoke(name, args); },
      listen: function (handler) {
        return tauri.event.listen('cairn://state', function (event) { handler(event && event.payload); });
      }
    };
  }

  // Preview: ?phase=<phase> shows one sample state, ?demo walks through all of them.
  // Extra switches: &nogit (needs-repo without Git), &old (needs-node with an old Node.js), &err (needs-repo with an error).
  function previewBridge() {
    var params = new URLSearchParams(window.location.search);
    var handler = function () {};
    var timers = [];
    var node = 'C:\\Program Files\\nodejs\\node.exe';
    var git = 'C:\\Program Files\\Git\\cmd\\git.exe';
    var repo = 'C:\\Users\\Alex\\AppData\\Local\\Cairn\\cairn';
    var base = {
      phase: 'checking', appVersion: '0.10.0', node: node, nodeVersion: '24.22.1', nodeSupported: true,
      git: git, repo: null, defaultRepo: repo, url: null, cairnVersion: null, error: null, log: []
    };
    var current = base;

    function make(changes) {
      var next = {};
      Object.keys(base).forEach(function (k) { next[k] = base[k]; });
      Object.keys(changes).forEach(function (k) { next[k] = changes[k]; });
      return next;
    }

    function sample(phase) {
      var cloneLog = ['Downloading Cairn from https://github.com/Nathan2BLK/C.A.I.R.N.git …'];
      var startLog = cloneLog.concat(['Cairn downloaded.', 'Starting the Cairn hub in the background…']);
      switch (phase) {
        case 'checking': return make({ phase: phase, repo: null });
        case 'needs-node':
          return params.has('old')
            ? make({ phase: phase, nodeVersion: '20.11.1', nodeSupported: false })
            : make({ phase: phase, node: null, nodeVersion: null, nodeSupported: false });
        case 'needs-repo':
          return make({
            phase: phase,
            git: params.has('nogit') ? null : git,
            error: params.has('err') ? 'C:\\Users\\Alex\\Documents\\Projects is not a Cairn folder (no cli/bin/cairn.mjs).' : null
          });
        case 'cloning': return make({ phase: phase, log: cloneLog });
        case 'starting': return make({ phase: phase, repo: repo, log: startLog });
        case 'ready':
          return make({ phase: phase, repo: repo, url: 'http://127.0.0.1:4173/', cairnVersion: '0.10.0',
            log: startLog.concat(['Cairn 0.10.0 is running.']) });
        case 'error':
          return make({ phase: phase, repo: repo, error: 'The hub started but does not answer yet. Try again in a moment.',
            log: startLog.concat(['The hub started but does not answer yet. Try again in a moment.']) });
      }
      return make({});
    }

    function emit(state) { current = state; handler(state); }
    function later(ms, fn) { timers.push(window.setTimeout(fn, ms)); }
    function clear() { timers.forEach(window.clearTimeout); timers = []; }

    // A believable run: facts arrive one by one, then the hub starts.
    function play(from, end) {
      clear();
      var t = 0;
      if (from === 'checking') {
        emit(make({ phase: 'checking', node: null, nodeVersion: null, nodeSupported: false, git: null }));
        later(t += 700, function () { emit(make({ phase: 'checking', git: null })); });
        later(t += 500, function () { emit(make({ phase: 'checking' })); });
        later(t += 600, function () { emit(sample('starting')); });
      } else {
        emit(sample('cloning'));
        later(t += 2600, function () { emit(sample('starting')); });
      }
      later(t += 1800, function () { emit(sample(end || 'ready')); });
    }

    function demo() {
      var order = ['checking', 'needs-node', 'needs-repo', 'cloning', 'starting', 'ready', 'error'];
      var i = 0;
      var step = function () {
        var phase = order[i % order.length];
        i += 1;
        if (phase === 'checking') {
          emit(make({ phase: 'checking', node: null, nodeVersion: null, nodeSupported: false, git: null }));
          window.setTimeout(function () { emit(make({ phase: 'checking', git: null })); }, 900);
          window.setTimeout(function () { emit(make({ phase: 'checking' })); }, 1700);
        } else {
          emit(sample(phase));
        }
        window.setTimeout(step, 3400);
      };
      step();
    }

    var requested = params.get('phase');
    current = sample(PHASES.indexOf(requested) >= 0 ? requested : 'checking');
    el.footPreview.hidden = false;

    return {
      invoke: function (name) {
        if (name === 'get_state') {
          if (params.has('demo')) window.setTimeout(demo, 0);
          return Promise.resolve(current);
        }
        if (name === 'retry') play('checking');
        else if (name === 'use_default_repo') play('cloning');
        else if (name === 'pick_repo') {
          later(600, function () {
            emit(make({ phase: 'needs-repo', git: current.git, error: 'C:\\Users\\Alex\\Documents\\Projects is not a Cairn folder (no cli/bin/cairn.mjs).' }));
          });
        }
        return Promise.resolve(null);
      },
      listen: function (fn) { handler = fn; return Promise.resolve(function () {}); }
    };
  }

  var tauri = window.__TAURI__;
  var bridge = tauri && tauri.core && tauri.event ? tauriBridge(tauri) : previewBridge();

  // Listen first so no state change is missed, then ask for the current state.
  var gotEvent = false;
  Promise.resolve(bridge.listen(function (payload) { gotEvent = true; render(payload); }))
    .catch(function () {})
    .then(function () { return bridge.invoke('get_state'); })
    .then(function (state) { if (!gotEvent) render(state); })
    .catch(function () {
      render({ phase: 'error', error: 'The start page could not reach the Cairn app. Close Cairn and open it again.', log: [] });
    });
})();
