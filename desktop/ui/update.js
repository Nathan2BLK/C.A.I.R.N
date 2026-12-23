// Cairn desktop "new version" window.
// An update is always a proposal: the person installs it now, later, or skips this version, and every older version stays on the releases page.
// Talks to the app only through window.__TAURI__ (invoke + the cairn://update event).
// Everything that comes from outside (versions, release notes, errors) is written with textContent and DOM nodes, never as HTML.
(function () {
  'use strict';

  var PHASES = ['checking', 'none', 'available', 'downloading', 'installing', 'error'];
  var MOOD_OF = {
    'checking': 'working', 'downloading': 'working', 'installing': 'working',
    'available': 'idle', 'none': 'done', 'error': 'error'
  };
  var COMMANDS = {
    'install': 'install_update',
    'later': 'later_update',
    'skip': 'skip_update',
    'retry': 'check_update',
    'releases': 'open_releases',
    'channel': 'set_update_channel'
  };
  // The only address a link in the notes may open, and only through open_releases (the window cannot open arbitrary URLs).
  var RELEASES_URL = 'https://github.com/Nathan2BLK/C.A.I.R.N/releases';
  var MAX_TEXT = 4000;
  var MAX_NOTES = 60000;
  var MAX_INLINE_DEPTH = 4;
  var EASE_OUT = 'cubic-bezier(0.16, 1, 0.3, 1)';

  var reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  var $ = function (id) { return document.getElementById(id); };

  var el = {
    body: document.body,
    win: $('win'),
    logo: $('logo'),
    live: $('live'),
    title: $('title'),
    sub: $('sub'),
    metaCurrent: $('meta-current'),
    metaDate: $('meta-date'),
    notes: $('notes'),
    notesBody: $('notes-body'),
    yours: $('yours'),
    yoursTitle: $('yours-title'),
    yoursBody: $('yours-body'),
    progress: $('progress'),
    progressFill: $('progress-fill'),
    progressText: $('progress-text'),
    errorMessage: $('error-message'),
    actionError: $('action-error'),
    previewTag: $('preview-tag'),
    channelText: $('channel-text'),
    channelButton: $('channel-button'),
    phased: Array.prototype.slice.call(document.querySelectorAll('[data-show]'))
  };

  // ---------- state hygiene ----------

  function text(value, max) {
    if (typeof value !== 'string') return null;
    var trimmed = value.trim();
    if (!trimmed) return null;
    var limit = max || MAX_TEXT;
    return trimmed.length > limit ? trimmed.slice(0, limit) + '…' : trimmed;
  }

  function size(value) {
    return typeof value === 'number' && isFinite(value) && value >= 0 ? value : null;
  }

  function bare(v) {
    return v ? v.replace(/^v/i, '') : null;
  }

  // Never trust the shape: every field is checked before it reaches the page.
  function normalize(raw) {
    var s = raw && typeof raw === 'object' ? raw : {};
    var total = size(s.total);
    return {
      phase: PHASES.indexOf(s.phase) >= 0 ? s.phase : 'checking',
      channel: s.channel === 'preview' ? 'preview' : 'stable',
      currentVersion: bare(text(s.currentVersion, 40)),
      version: bare(text(s.version, 40)),
      date: text(s.date, 40),
      notes: text(s.notes, MAX_NOTES),
      error: text(s.error),
      downloaded: size(s.downloaded) || 0,
      total: total && total > 0 ? total : null
    };
  }

  // ---------- small helpers ----------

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

  function make(tag, className, content) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (content) node.textContent = content;
    return node;
  }

  // "2026-12-12" or a full ISO date, written out in words. Anything else is left out rather than guessed.
  function formatDate(iso) {
    if (!iso) return null;
    var dayOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    var date = dayOnly ? new Date(Date.UTC(+dayOnly[1], +dayOnly[2] - 1, +dayOnly[3])) : new Date(iso);
    if (isNaN(date.getTime())) return null;
    var options = { year: 'numeric', month: 'long', day: 'numeric' };
    if (dayOnly) options.timeZone = 'UTC';
    try {
      return date.toLocaleDateString('en-GB', options);
    } catch (error) {
      return null;
    }
  }

  function megabytes(bytes) {
    var mb = bytes / 1048576;
    return (mb >= 100 ? Math.round(mb) : mb.toFixed(1)) + ' MB';
  }

  // ---------- release notes: a small Markdown reader ----------
  // Understands what the Cairn CHANGELOG uses: "#" headings, "-" bullets (wrapped or nested once), paragraphs,
  // **bold**, *emphasis*, `code` and [text](url). Everything else stays plain text.

  function parseNotes(markdown, version) {
    var lines = markdown.replace(/\r\n?/g, '\n').split('\n');
    var sections = [{ title: null, blocks: [] }];
    var section = sections[0];
    var paragraph = null;
    var list = null;
    var blankBefore = false;

    function flush() {
      if (paragraph) section.blocks.push({ type: 'p', text: paragraph.join(' ') });
      if (list) section.blocks.push({ type: 'list', items: list });
      paragraph = null;
      list = null;
    }

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].replace(/\t/g, '    ');
      if (!line.trim()) { blankBefore = true; if (paragraph) flush(); continue; }

      var heading = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
      var rule = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
      var bullet = !rule && /^(\s*)(?:[-*+]|(\d{1,3})[.)])\s+(.*)$/.exec(line);

      if (heading) {
        flush();
        var title = heading[2].trim();
        // The CHANGELOG's own "## [0.11.0] - 2026-12-12" line repeats the window title: skip it.
        var repeatsVersion = heading[1].length <= 2 && version && title.indexOf(version) >= 0;
        if (title && !repeatsVersion) {
          section = { title: title, blocks: [] };
          sections.push(section);
        }
      } else if (rule) {
        flush();
      } else if (bullet) {
        if (paragraph) flush();
        if (!list) list = [];
        list.push({
          depth: bullet[1].length >= 2 && list.length ? 1 : 0,
          marker: bullet[2] ? bullet[2] + '.' : null,
          text: bullet[3]
        });
      } else if (list && (!blankBefore || /^\s{2,}/.test(line))) {
        // a long bullet wrapped over several lines
        list[list.length - 1].text += ' ' + line.trim();
      } else {
        if (list) flush();
        if (!paragraph) paragraph = [];
        paragraph.push(line.trim());
      }
      blankBefore = false;
    }
    flush();
    return sections.filter(function (s) { return s.title || s.blocks.length; });
  }

  function isReleasesUrl(url) {
    if (url.indexOf(RELEASES_URL) !== 0) return false;
    var next = url.charAt(RELEASES_URL.length);
    return next === '' || next === '/' || next === '?' || next === '#';
  }

  // Inline marks, written as nodes. Links never become real links: the releases page gets a button
  // that asks the app to open it, any other address is shown as text with its URL as a tooltip.
  function appendInline(parent, source, depth, inLink) {
    var pattern = /(`+)([^`]+?)\1|\*\*([^*]+?)\*\*|__([^_]+?)__|\[([^\]]+)\]\(\s*((?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"]*")?\s*\)|\*([^*\s](?:[^*]*?[^*\s])?)\*/g;
    var last = 0;
    var match;
    if (depth > MAX_INLINE_DEPTH) { parent.appendChild(document.createTextNode(source)); return; }
    while ((match = pattern.exec(source))) {
      if (match.index > last) parent.appendChild(document.createTextNode(source.slice(last, match.index)));
      last = pattern.lastIndex;
      if (match[2] !== undefined) {
        parent.appendChild(make('code', null, match[2].trim()));
      } else if (match[3] !== undefined || match[4] !== undefined) {
        var strong = make('strong');
        appendInline(strong, match[3] !== undefined ? match[3] : match[4], depth + 1, inLink);
        parent.appendChild(strong);
      } else if (match[5] !== undefined) {
        var url = match[6];
        var link;
        if (!inLink && isReleasesUrl(url)) {
          link = make('button', 'link');
          link.type = 'button';
          link.setAttribute('data-action', 'releases');
        } else {
          link = make('span', 'note-ext');
          link.title = url;
        }
        appendInline(link, match[5], depth + 1, true);
        parent.appendChild(link);
      } else {
        var em = make('em');
        appendInline(em, match[7], depth + 1, inLink);
        parent.appendChild(em);
      }
    }
    if (last < source.length) parent.appendChild(document.createTextNode(source.slice(last)));
  }

  function appendBlocks(parent, blocks) {
    blocks.forEach(function (block) {
      if (block.type === 'p') {
        var p = make('p', 'note-text');
        appendInline(p, block.text, 0, false);
        parent.appendChild(p);
        return;
      }
      var ul = make('ul', 'note-list');
      block.items.forEach(function (item) {
        var li = make('li', 'note-item');
        if (item.depth) li.setAttribute('data-depth', String(item.depth));
        if (item.marker) li.setAttribute('data-marker', item.marker);
        appendInline(li, item.text, 0, false);
        ul.appendChild(li);
      });
      parent.appendChild(ul);
    });
  }

  function calloutKind(title) {
    var t = title.toLowerCase();
    if (/^why (should (i|you) )?(update|upgrade)/.test(t)) return 'why';
    if (/^compatib/.test(t)) return 'compat';
    return null;
  }

  function sectionKind(title) {
    var word = /^[a-z]+/.exec(title.toLowerCase());
    return word && ['added', 'fixed', 'changed', 'removed', 'deprecated', 'security'].indexOf(word[0]) >= 0 ? word[0] : null;
  }

  function buildCallout(section, kind) {
    var box = make('section', 'callout');
    box.setAttribute('data-kind', kind);
    var icon = $(kind === 'why' ? 'icon-why' : 'icon-compat');
    if (icon && icon.content) box.appendChild(icon.content.cloneNode(true));
    box.appendChild(make('h2', 'callout-title', section.title));
    var body = make('div', 'callout-body');
    appendBlocks(body, section.blocks);
    box.appendChild(body);
    return box;
  }

  function buildSection(section) {
    var box = make('section', 'note-section');
    var kind = sectionKind(section.title);
    if (kind) box.setAttribute('data-kind', kind);
    box.appendChild(make('h2', 'note-heading', section.title));
    appendBlocks(box, section.blocks);
    return box;
  }

  var renderedNotes = null;
  function renderNotes(s) {
    var key = (s.version || '') + '\n' + (s.notes || '');
    if (key === renderedNotes) return;
    renderedNotes = key;
    var fragment = document.createDocumentFragment();
    var sections = s.notes ? parseNotes(s.notes, s.version) : [];
    var lead = null;
    var callouts = { why: null, compat: null };
    var rest = [];

    sections.forEach(function (section) {
      if (!section.title) { lead = section; return; }
      var kind = calloutKind(section.title);
      if (kind && !callouts[kind]) callouts[kind] = section;
      else rest.push(section);
    });

    // One line of introduction if the notes have one, then why and compatibility, then the detail.
    if (lead) {
      var intro = make('div', 'note-lead');
      appendBlocks(intro, lead.blocks);
      fragment.appendChild(intro);
    }
    if (callouts.why) fragment.appendChild(buildCallout(callouts.why, 'why'));
    if (callouts.compat) fragment.appendChild(buildCallout(callouts.compat, 'compat'));
    rest.forEach(function (section) { fragment.appendChild(buildSection(section)); });

    if (!sections.length) {
      fragment.appendChild(make('p', 'notes-empty', 'This version comes without release notes. The releases page has the details of every version.'));
    }
    el.notesBody.replaceChildren(fragment);
    el.notes.scrollTop = 0;
  }

  // ---------- your packs and brains with this version ----------
  // The report of `cairn compat --for <version>`. It informs and never holds the update back: Install now stays available.

  var STATUSES = ['blocked', 'converted', 'unknown', 'ok'];
  var MAX_ITEMS = 8;

  // Never trust the shape: a report this window does not understand is no report.
  function normalizeCompat(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.packs) || !Array.isArray(raw.brains)) return null;
    var items = [];
    [['pack', raw.packs], ['brain', raw.brains]].forEach(function (group) {
      group[1].slice(0, 500).forEach(function (item) {
        if (!item || typeof item !== 'object') return;
        items.push({
          kind: group[0],
          name: group[0] === 'brain' && item.own === true ? 'Your main brain' : text(item.id, 80) || 'Unnamed',
          off: group[0] === 'pack' && item.enabled === false,
          status: STATUSES.indexOf(item.status) >= 0 ? item.status : 'unknown',
          why: text(item.why, 400) || '',
          fix: text(item.fix, 400)
        });
      });
    });
    return items;
  }

  function counted(count, one) { return count + ' ' + one + (count === 1 ? '' : 's'); }

  function whatYouHave(items) {
    var packs = items.filter(function (i) { return i.kind === 'pack'; }).length;
    var brains = items.length - packs;
    return [packs ? counted(packs, 'pack') : '', brains ? counted(brains, 'brain') : ''].filter(Boolean).join(' and ');
  }

  function compatItem(item) {
    var li = make('li', 'yours-item');
    li.setAttribute('data-status', item.status);
    var words = { blocked: 'Needs you', converted: 'Works, converted', unknown: 'Not checked' };
    var head = make('p', 'yours-name');
    head.appendChild(make('strong', null, item.name));
    head.appendChild(document.createTextNode(' '));
    head.appendChild(make('span', 'yours-word', words[item.status] + (item.off ? ', turned off' : '')));
    li.appendChild(head);
    if (item.why) li.appendChild(make('p', 'note-text', item.why));
    if (item.fix) li.appendChild(/^cairn /.test(item.fix) ? make('code', null, item.fix) : make('p', 'note-text', item.fix));
    return li;
  }

  function showCompat(version, items) {
    var state = 'unknown';
    var title = 'Your packs and brains could not be checked';
    var body = document.createDocumentFragment();
    if (!items) {
      body.appendChild(make('p', 'note-text', 'You can still update. Afterwards, this command says how each one is doing:'));
      body.appendChild(make('code', null, 'cairn compat'));
    } else {
      var rest = items.filter(function (i) { return i.status !== 'ok'; });
      rest.sort(function (a, b) { return STATUSES.indexOf(a.status) - STATUSES.indexOf(b.status); });
      var blocked = rest.filter(function (i) { return i.status === 'blocked'; }).length;
      var unknown = rest.filter(function (i) { return i.status === 'unknown'; }).length;
      if (blocked) {
        state = 'blocked';
        title = blocked + ' of your ' + whatYouHave(items) + (blocked === 1 ? ' needs' : ' need') + ' you with Cairn ' + version;
      } else if (unknown) {
        title = 'Nothing is blocked, but ' + unknown + ' could not be checked';
      } else {
        state = 'ok';
        title = 'Your ' + whatYouHave(items) + (items.length === 1 ? ' works' : ' work') + ' with Cairn ' + version;
      }
      if (rest.length) {
        var list = make('ul', 'yours-list');
        rest.slice(0, MAX_ITEMS).forEach(function (item) { list.appendChild(compatItem(item)); });
        body.appendChild(list);
        if (rest.length > MAX_ITEMS) body.appendChild(make('p', 'note-text', 'And ' + (rest.length - MAX_ITEMS) + ' more: cairn compat lists them all.'));
      }
      if (items.some(function (i) { return i.kind === 'pack'; })) body.appendChild(make('p', 'yours-note', 'For packs, Cairn checks the versions each one says it is made for.'));
    }
    el.yours.setAttribute('data-state', state);
    setText(el.yoursTitle, title);
    el.yoursBody.replaceChildren(body);
    el.yours.hidden = false;
  }

  var askedCompat = null;
  function askCompat(version) {
    if (!version || askedCompat === version) return;
    askedCompat = version;
    el.yours.setAttribute('data-state', 'checking');
    setText(el.yoursTitle, 'Checking your packs and brains…');
    el.yoursBody.replaceChildren();
    el.yours.hidden = false;
    var shown = version.replace(/[-.]preview\..*$/, '');
    var call;
    try { call = Promise.resolve(bridge.invoke('get_compat')); } catch (error) { call = Promise.reject(error); }
    call.then(normalizeCompat, function () { return null; }).then(function (items) {
      if (askedCompat !== version) return;
      if (items && !items.length) el.yours.hidden = true;
      else showCompat(shown, items);
    });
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

  function named(version) {
    return version ? 'Cairn ' + version : 'the new version';
  }

  function renderProgress(s) {
    var known = s.phase === 'downloading' && s.total !== null;
    el.progress.setAttribute('data-mode', known ? 'determinate' : 'indeterminate');
    if (known) {
      var ratio = Math.max(0, Math.min(1, s.downloaded / s.total));
      var percent = Math.round(ratio * 100);
      el.progressFill.style.setProperty('--progress', ratio.toFixed(4));
      el.progress.setAttribute('aria-valuemin', '0');
      el.progress.setAttribute('aria-valuemax', '100');
      el.progress.setAttribute('aria-valuenow', String(percent));
      el.progress.removeAttribute('aria-busy');
      setText(el.progressText, megabytes(Math.min(s.downloaded, s.total)) + ' of ' + megabytes(s.total) + ' · ' + percent + '%');
    } else {
      el.progress.removeAttribute('aria-valuenow');
      el.progress.setAttribute('aria-busy', 'true');
      setText(el.progressText, s.phase === 'downloading' && s.downloaded > 0 ? megabytes(s.downloaded) + ' downloaded' : '');
    }
  }

  // A test build's version carries a "preview" part (0.12.3-preview.57.pr98, scripts/preview-channel.mjs).
  function isTestBuild(version) {
    return !!version && /-(.+\.)?preview(\.|$)/.test(version);
  }

  var channel = 'stable';
  function renderChannel(s) {
    channel = s.channel;
    if (s.channel === 'preview') {
      setText(el.channelText, 'Preview versions are on: test builds are offered before their release.');
      setText(el.channelButton, 'Back to final releases');
    } else {
      setText(el.channelText, 'Want to try what comes next?');
      setText(el.channelButton, 'Get preview versions');
    }
  }

  var shownPhase = null;
  var swapTimer = 0;
  var focusNext = false;

  function render(raw) {
    var s = normalize(raw);
    var changed = s.phase !== shownPhase;
    var title = '';
    var sub = '';

    switch (s.phase) {
      case 'checking':
        title = 'Checking for a new version…';
        sub = 'This takes a moment.';
        break;
      case 'none':
        title = 'Cairn is up to date';
        sub = 'You have the latest version' + (s.currentVersion ? ' (' + s.currentVersion + ')' : '') + '.';
        break;
      case 'available':
        title = s.version ? (isTestBuild(s.version) ? 'Test build ' : 'Cairn ') + s.version + ' is ready' : 'A new version of Cairn is ready';
        setText(el.metaCurrent, s.currentVersion ? 'You have ' + s.currentVersion : '');
        var date = formatDate(s.date);
        setText(el.metaDate, date ? 'Released ' + date : '');
        renderNotes(s);
        askCompat(s.version);
        break;
      case 'downloading':
        title = 'Downloading ' + named(s.version) + '…';
        break;
      case 'installing':
        title = 'Installing ' + named(s.version) + '…';
        sub = 'Your brains, packs and settings stay in place.';
        break;
      case 'error':
        title = 'The update did not go through';
        sub = 'Nothing was changed.' + (s.currentVersion ? ' You still have Cairn ' + s.currentVersion + '.' : '');
        setText(el.errorMessage, s.error || 'Cairn could not check for a new version. Check the connection and try again.');
        break;
    }

    if (s.phase === 'downloading' || s.phase === 'installing') renderProgress(s);
    renderChannel(s);

    if (changed) {
      shownPhase = s.phase;
      el.body.setAttribute('data-phase', s.phase);
      el.phased.forEach(function (node) {
        node.hidden = node.getAttribute('data-show').split(' ').indexOf(s.phase) < 0;
      });
      setText(el.title, title);
      setText(el.sub, sub);
      releaseButtons();
      hideActionError();
      if (!reducedMotion.matches) {
        el.win.classList.remove('is-swapping');
        void el.win.offsetWidth;
        el.win.classList.add('is-swapping');
        window.clearTimeout(swapTimer);
        swapTimer = window.setTimeout(function () { el.win.classList.remove('is-swapping'); }, 700);
      }
      if (focusNext) {
        focusNext = false;
        el.title.focus({ preventScroll: true });
      }
      announce(sub ? title + ' ' + sub : title);
    } else {
      swapText(el.title, title);
      swapText(el.sub, sub);
    }
    setMood(MOOD_OF[s.phase]);
    document.title = s.phase === 'available' && s.version ? 'Cairn ' + s.version + ' is ready' : 'Cairn update';
  }

  // ---------- actions ----------

  var busyButton = null;
  var busyTimer = 0;

  function allButtons() {
    return Array.prototype.slice.call(document.querySelectorAll('button[data-action]'));
  }

  function lockButtons(button, ms) {
    busyButton = button;
    button.setAttribute('aria-busy', 'true');
    allButtons().forEach(function (b) { b.disabled = true; });
    window.clearTimeout(busyTimer);
    busyTimer = window.setTimeout(releaseButtons, ms);
  }

  function releaseButtons() {
    window.clearTimeout(busyTimer);
    if (busyButton) busyButton.removeAttribute('aria-busy');
    busyButton = null;
    allButtons().forEach(function (b) { b.disabled = false; });
  }

  function showActionError(message) {
    el.actionError.textContent = message;
    el.actionError.hidden = false;
  }

  function hideActionError() {
    el.actionError.hidden = true;
    el.actionError.textContent = '';
  }

  function run(action, button) {
    var command = COMMANDS[action];
    if (!command || busyButton) return;
    hideActionError();
    var opensBrowser = action === 'releases';
    // The app answers with a new state (or closes the window), which releases the buttons.
    if (button) {
      focusNext = !opensBrowser;
      lockButtons(button, opensBrowser ? 1200 : 6000);
    }
    var call;
    try {
      call = Promise.resolve(bridge.invoke(command, action === 'channel' ? { preview: channel !== 'preview' } : undefined));
    } catch (error) {
      call = Promise.reject(error);
    }
    call.then(function () {
      if (opensBrowser) announce('The releases page opens in your browser.');
    }).catch(function () {
      focusNext = false;
      releaseButtons();
      showActionError(opensBrowser
        ? 'The releases page could not be opened. Please try again.'
        : 'That did not work. Please try again.');
    });
  }

  document.addEventListener('click', function (event) {
    var button = event.target instanceof Element ? event.target.closest('button[data-action]') : null;
    if (button && !button.disabled) run(button.getAttribute('data-action'), button);
  });

  // Escape means "not now" wherever the window offers a way out; it never interrupts an install.
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (shownPhase === 'available' || shownPhase === 'none' || shownPhase === 'error') run('later', null);
  });

  // ---------- bridge: the real app, or a preview in a plain browser ----------

  function tauriBridge(tauri) {
    return {
      invoke: function (name, args) { return tauri.core.invoke(name, args); },
      listen: function (handler) {
        return tauri.event.listen('cairn://update', function (event) { handler(event && event.payload); });
      }
    };
  }

  var SAMPLE_NOTES = [
    'A release about packs: they install faster, say what they will change before they change it, and are easier to remove.',
    '',
    '### Why update',
    '',
    '- Installing a pack is about three times faster, and Cairn now shows what a pack adds to a brain **before** you confirm.',
    '- Fixes a start problem some people met after Windows woke from sleep: Cairn stayed on "Starting Cairn…" until it was closed and opened again.',
    '',
    '### Compatibility',
    '',
    'Your brains, packs and settings are kept as they are. Packs written for Cairn 0.9 and 0.10 work without changes, and a brain opened in 0.11.0 still opens in 0.10. Nothing is converted in place, so going back to an older version stays possible.',
    '',
    '### Added',
    '',
    '- Pack preview: `cairn pack add <name> --dry-run` lists every file a pack would create or change, and the hub shows the same list in a confirmation step before anything is written to the brain.',
    '- A "new version" window with these notes. Updates are never mandatory: install now, later, or skip a version.',
    '- `cairn doctor` checks the Node.js runtime bundled with the desktop app.',
    '',
    '### Changed',
    '',
    '- Packs are unpacked in a temporary folder and moved in one step, so an interrupted install leaves nothing half-written.',
    '- The hub remembers the last opened brain per window instead of per computer.',
    '',
    '### Fixed',
    '',
    '- The start page no longer waits forever when the background engine was stopped by the system during sleep.',
    '- `settings.yaml` files saved with Windows line endings are read correctly.',
    '- Pack names with capital letters are found again on case-sensitive disks.',
    '',
    'Every version, with its installer, stays on the [releases page](https://github.com/Nathan2BLK/C.A.I.R.N/releases). The full list of changes is in the [changelog](https://github.com/Nathan2BLK/C.A.I.R.N/blob/main/CHANGELOG.md).'
  ].join('\n');

  // Preview in a plain browser: ?phase=<phase> shows one sample state (&indeterminate: a download of unknown size),
  // ?demo walks through available, downloading and installing. The buttons only move between sample states.
  function previewBridge() {
    var params = new URLSearchParams(window.location.search);
    var handler = function () {};
    var timers = [];
    var TOTAL = 50960000;
    var base = {
      phase: 'checking', channel: params.has('preview-channel') ? 'preview' : 'stable', currentVersion: '0.10.0', version: null, date: null, notes: null,
      error: null, downloaded: 0, total: null
    };
    var current = base;

    function state(changes) {
      var next = {};
      Object.keys(base).forEach(function (k) { next[k] = base[k]; });
      Object.keys(changes).forEach(function (k) { next[k] = changes[k]; });
      return next;
    }

    function sample(phase) {
      var found = { phase: phase, version: '0.11.0', date: '2026-12-12', notes: SAMPLE_NOTES };
      switch (phase) {
        case 'available': return state(found);
        case 'downloading':
          found.downloaded = Math.round(TOTAL * 0.38);
          found.total = params.has('indeterminate') ? null : TOTAL;
          return state(found);
        case 'installing': found.downloaded = TOTAL; found.total = TOTAL; return state(found);
        case 'none': return state({ phase: phase });
        case 'error':
          return state({ phase: phase, error: 'Cairn could not reach the update server (github.com did not answer in time). Check the connection and try again.' });
      }
      return state({ phase: 'checking' });
    }

    // &compat=ok|none|failed shows the other answers about packs and brains.
    function sampleCompat(kind) {
      if (kind === 'failed') return null;
      var works = { id: 'writing', enabled: true, status: 'ok', why: 'Made for Cairn >=0.10 <2.', fix: null };
      var main = { id: 'own', own: true, status: 'ok', why: 'In the current layout (2).', fix: null };
      if (kind === 'none') return { packs: [], brains: [] };
      if (kind === 'ok') return { packs: [works], brains: [main] };
      return {
        packs: [works, { id: 'team-tools', enabled: true, status: 'blocked', why: 'Made for Cairn >=0.9 <0.11: Cairn 0.11.0 would not load it.', fix: 'cairn pack update team-tools' }],
        brains: [main, { id: 'recipes', own: false, status: 'converted', why: 'In an older layout (1). It can still be read.', fix: 'cairn brain migrate --to 2 --vault "C:/Users/alex/recipes"' }]
      };
    }

    function emit(next) { current = next; handler(next); }
    function later(ms, fn) { timers.push(window.setTimeout(fn, ms)); }
    function clear() { timers.forEach(window.clearTimeout); timers = []; }

    function download(loop) {
      clear();
      var steps = 28;
      var step = function (n) {
        var next = sample('downloading');
        next.downloaded = Math.round(TOTAL * n / steps);
        next.total = TOTAL;
        emit(next);
        if (n < steps) later(130, function () { step(n + 1); });
        else later(400, function () {
          emit(sample('installing'));
          if (loop) later(2600, function () { demo(); });
        });
      };
      step(0);
    }

    function demo() {
      clear();
      emit(sample('available'));
      later(3200, function () { download(true); });
    }

    function check() {
      clear();
      emit(sample('checking'));
      later(1400, function () { emit(sample('available')); });
    }

    var requested = params.get('phase');
    current = sample(PHASES.indexOf(requested) >= 0 ? requested : (params.has('demo') ? 'available' : 'checking'));
    el.previewTag.hidden = false;

    return {
      invoke: function (name, args) {
        switch (name) {
          case 'set_update_channel':
            base.channel = args && args.preview ? 'preview' : 'stable';
            check();
            break;
          case 'get_update':
            if (params.has('demo')) window.setTimeout(demo, 0);
            return Promise.resolve(current);
          case 'get_compat':
            return new Promise(function (resolve) { window.setTimeout(function () { resolve(sampleCompat(params.get('compat'))); }, 500); });
          case 'install_update': download(false); break;
          case 'later_update':
          case 'skip_update': clear(); emit(sample('none')); break;
          case 'check_update': check(); break;
        }
        return Promise.resolve(null);
      },
      listen: function (fn) { handler = fn; return Promise.resolve(function () {}); }
    };
  }

  var tauri = window.__TAURI__;
  var bridge = tauri && tauri.core && tauri.event ? tauriBridge(tauri) : previewBridge();

  // Listen first so no change is missed, then ask for the current state.
  var gotEvent = false;
  Promise.resolve(bridge.listen(function (payload) { gotEvent = true; render(payload); }))
    .catch(function () {})
    .then(function () { return bridge.invoke('get_update'); })
    .then(function (state) { if (!gotEvent) render(state); })
    .catch(function () {
      render({ phase: 'error', error: 'This window could not reach the Cairn app. Close it and check for updates again from Cairn.' });
    });
})();
