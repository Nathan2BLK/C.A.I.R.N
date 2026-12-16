// Cairn desktop start page.
// Talks to the app only through window.__TAURI__ (invoke + the cairn://state event).
// Everything that comes from the system (versions, errors, log lines) is written with textContent, never as HTML.
(function () {
  'use strict';

  var PHASES = ['checking', 'starting', 'ready', 'updating', 'error'];
  var PANEL_OF = { 'checking': 'boot', 'starting': 'boot', 'ready': 'boot', 'updating': 'update', 'error': 'error' };
  var MOOD_OF = { 'checking': 'working', 'starting': 'working', 'updating': 'working', 'ready': 'done', 'error': 'error' };
  var BOOT_TEXT = {
    'checking': ['Getting Cairn ready…', 'This takes a few seconds.'],
    'starting': ['Starting Cairn…', 'Cairn runs on this computer, in the background.'],
    'ready': ['Opening Cairn…', 'Everything is in place.']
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
    updateTitle: $('update-title'),
    errorMessage: $('error-message'),
    errorDetails: $('error-details'),
    errorLog: $('error-log'),
    actionError: $('action-error'),
    actionNote: $('action-note'),
    footApp: $('foot-app'),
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
      cairnVersion: text(s.cairnVersion),
      url: text(s.url),
      error: text(s.error),
      log: log,
      update: text(s.update)
    };
  }

  function bare(v) {
    return v ? v.replace(/^v/i, '') : null;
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

    if (checking) setCheck('files', 'pending', 'Checking…');
    else setCheck('files', 'ok', s.cairnVersion ? 'Version ' + bare(s.cairnVersion) : 'In place');

    if (s.phase === 'ready') setCheck('engine', 'ok', 'Running');
    else if (s.phase === 'starting') setCheck('engine', 'pending', 'Starting…');
    else setCheck('engine', 'idle', 'Waiting');
  }

  function updateTitle(s) {
    return s.update ? 'Updating Cairn to ' + bare(s.update) + '…' : 'Updating Cairn…';
  }

  function renderUpdate(s) {
    swapText(el.updateTitle, updateTitle(s));
  }

  function renderError(s) {
    setText(el.errorMessage, s.error || 'Something went wrong while starting Cairn.');
    var log = s.log.join('\n');
    setText(el.errorLog, log);
    el.errorDetails.hidden = !log;
  }

  function summary(s) {
    switch (s.phase) {
      case 'checking': return 'Getting Cairn ready.';
      case 'starting': return 'Starting Cairn.';
      case 'ready': return 'Cairn is ready. Opening it now.';
      case 'updating': return updateTitle(s).replace('…', '.') + ' Cairn restarts on its own when the update is done.';
      case 'error': return 'Cairn could not start. ' + (s.error || '');
    }
    return '';
  }

  var lastPhase = null;
  function render(raw) {
    var s = normalize(raw);
    releaseButtons();

    setText(el.footApp, s.appVersion ? 'Cairn ' + bare(s.appVersion) : 'Cairn');

    var panel = PANEL_OF[s.phase];
    if (panel === 'boot') renderBoot(s);
    else if (panel === 'update') renderUpdate(s);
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

  // The app has three commands: get_state, retry and export_diagnostics. Retry and export are buttons.
  var COMMANDS = { 'retry': 'retry', 'export': 'export_diagnostics' };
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

  // Export answers with the report's path (no new state): say where it went, then free the buttons.
  function exportDiagnostics(button) {
    hideActionError();
    el.actionNote.hidden = true;
    lockButtons(button, 120000);
    var call;
    try {
      call = Promise.resolve(bridge.invoke('export_diagnostics'));
    } catch (error) {
      call = Promise.reject(error);
    }
    call.then(function (path) {
      releaseButtons();
      el.actionNote.textContent = 'Diagnostics saved to ' + text(path) + '. Read the file before you share it: it holds versions, checks and event codes, never your notes.';
      el.actionNote.hidden = false;
    }, function (error) {
      releaseButtons();
      showActionError(text(error) || 'The diagnostics could not be exported.');
    });
  }

  function run(button) {
    var command = COMMANDS[button.getAttribute('data-action')];
    if (!command || busyButton) return;
    if (command === 'export_diagnostics') return exportDiagnostics(button);
    hideActionError();
    focusNext = true;
    // The app answers with a new state, which releases the button.
    lockButtons(button, 6000);
    var call;
    try {
      call = Promise.resolve(bridge.invoke(command));
    } catch (error) {
      call = Promise.reject(error);
    }
    call.catch(function () {
      focusNext = false;
      releaseButtons();
      showActionError('That did not work. Please try again.');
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

  // Preview in a plain browser: ?phase=<phase> shows one sample state,
  // ?demo walks through checking, starting and ready.
  function previewBridge() {
    var params = new URLSearchParams(window.location.search);
    var handler = function () {};
    var timers = [];
    var base = {
      phase: 'checking', appVersion: '0.10.0', cairnVersion: null, url: null, error: null, log: [], update: null
    };
    var current = base;

    function make(changes) {
      var next = {};
      Object.keys(base).forEach(function (k) { next[k] = base[k]; });
      Object.keys(changes).forEach(function (k) { next[k] = changes[k]; });
      return next;
    }

    function sample(phase) {
      var startLog = ['Cairn 0.10.0 is in place.', 'Starting Cairn in the background…'];
      var problem = 'Cairn started but does not answer yet. Try again in a moment.';
      switch (phase) {
        case 'starting': return make({ phase: phase, cairnVersion: '0.10.0', log: startLog });
        case 'ready':
          return make({ phase: phase, cairnVersion: '0.10.0', url: 'http://localhost/',
            log: startLog.concat(['Cairn 0.10.0 is running.']) });
        case 'updating': return make({ phase: phase, cairnVersion: '0.10.0', update: '0.11.0', log: ['Downloading Cairn 0.11.0…'] });
        case 'error': return make({ phase: phase, cairnVersion: '0.10.0', error: problem, log: startLog.concat([problem]) });
      }
      return make({ phase: 'checking' });
    }

    function emit(state) { current = state; handler(state); }
    function later(ms, fn) { timers.push(window.setTimeout(fn, ms)); }
    function clear() { timers.forEach(window.clearTimeout); timers = []; }

    // A believable run: the files are checked, then Cairn starts.
    function play() {
      clear();
      emit(sample('checking'));
      later(1600, function () { emit(sample('starting')); });
      later(3800, function () { emit(sample('ready')); });
    }

    var requested = params.get('phase');
    current = sample(PHASES.indexOf(requested) >= 0 ? requested : 'checking');
    el.footPreview.hidden = false;

    return {
      invoke: function (name) {
        if (name === 'get_state') {
          if (params.has('demo')) window.setTimeout(play, 0);
          return Promise.resolve(current);
        }
        if (name === 'retry') play();
        if (name === 'export_diagnostics') return Promise.resolve('C:\\Users\\you\\.cairn\\support\\cairn-report-sample.json');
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
