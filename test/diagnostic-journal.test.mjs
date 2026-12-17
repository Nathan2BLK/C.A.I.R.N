// The diagnostic journal (core/log): anonymous by construction (closed catalogue, typed fields, no message),
// kept small (14 days, 20 MB, 5 MB a file), readable (`cairn logs`), summarised as LOG-xx findings in the
// support report, and proven not to leak: canaries planted in a brain never reach a log file.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { EVENTS } from '../core/log/catalog.mjs';
import {
  brainAlias, cairnFrames, errorInfo, listLogFiles, logEvent, logStatus, MAX_FILE_BYTES, pruneLogs, readEvents, readLogConfig,
  registerRoutes, sanitizeEvent, writeLogConfig,
} from '../core/log/events.mjs';
import { formatSummary, summarizeEvents } from '../core/log/summary.mjs';
import { commandEvent, main, subcommandsOf } from '../cli/bin/cairn.mjs';
import { runLogs } from '../cli/commands/logs.mjs';
import { writeSupportReport } from '../core/support/report.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ON = { CAIRN_LOG: 'on' };

const sandbox = (t, prefix = 'cairn-journal-') => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// Turns the journal on for this process (node --test turns it off) and back to what it was.
function journalOn(t) {
  const before = process.env.CAIRN_LOG;
  process.env.CAIRN_LOG = 'on';
  t.after(() => { if (before === undefined) delete process.env.CAIRN_LOG; else process.env.CAIRN_LOG = before; });
}

const allLogText = (home) => listLogFiles(home).map(({ path }) => readFileSync(path, 'utf8')).join('');

// ---- the catalogue and the fields ----

test('journal: only catalogue events with declared, typed fields are written; the rest is dropped and counted', () => {
  assert.equal(sanitizeEvent({ ev: 'not.an.event', x: 1 }), null);
  const { line, dropped } = sanitizeEvent({
    ev: 'cli.command', lvl: 'warn', command: 'doctor', exit: 2, ms: 12.6, json: false,
    sub: 'My Secret Note', path: '/home/nate/brain', message: 'boom', error: 'has spaces in it',
  });
  assert.deepEqual(Object.keys(line).sort(), ['command', 'dropped', 'ev', 'exit', 'json', 'lvl', 'ms', 't']);
  assert.equal(line.ms, 13);
  assert.equal(dropped, 4);
  assert.equal(line.dropped, 4);
  // Types: a word is lowercase code, a version is a version, an alias is b + 6 hex, a route must be registered.
  assert.equal(sanitizeEvent({ ev: 'job.end', kind: 'Brains Pull' }).line.kind, undefined);
  assert.equal(sanitizeEvent({ ev: 'update.apply', from: '1.0.0-rc.1', to: 'latest!' }).line.to, undefined);
  assert.equal(sanitizeEvent({ ev: 'update.apply', from: '1.0.0-rc.1' }).line.from, '1.0.0-rc.1');
  assert.equal(sanitizeEvent({ ev: 'brain.sync', brain: 'life' }).line.brain, undefined);
  assert.equal(sanitizeEvent({ ev: 'hub.request', route: '/api/brain/note?path=Diary.md' }).line.route, undefined);
  registerRoutes(['/api/known']);
  assert.equal(sanitizeEvent({ ev: 'hub.request', route: '/api/known' }).line.route, '/api/known');
  assert.equal(sanitizeEvent({ ev: 'hub.request', method: 'TRACE' }).line.method, undefined);
});

test('journal: an error keeps its code, class and Cairn source lines, never its message', () => {
  const error = Object.assign(new Error('Cannot read /home/nate/brain/Diary of Anna.md'), { code: 'ENOENT' });
  const info = errorInfo(error);
  assert.equal(info.error, 'ENOENT');
  assert.equal(info.errname, 'Error');
  assert.equal(info.frames, undefined, 'thrown in a test file: not one of Cairn\'s folders');
  assert.ok(!JSON.stringify(info).includes('Diary'));
  // Frames: only Cairn's own folders, relative, forward slashes.
  const stack = [
    'Error: x',
    `    at run (${join(ROOT, 'core', 'hub', 'server.mjs')}:408:13)`,
    `    at file://${join(ROOT, 'cli', 'bin', 'cairn.mjs').split(sep).join('/')}:240:5`,
    '    at node:internal/process/task_queues:95:5',
    '    at /home/nate/projects/other/index.js:1:1',
  ].join('\n');
  assert.deepEqual(cairnFrames(stack), ['core/hub/server.mjs:408', 'cli/bin/cairn.mjs:240']);
  assert.equal(errorInfo({ name: 'Weird Name With Spaces', code: 'also bad code!' }).error, 'Error');
  assert.equal(errorInfo(Object.assign(new Error('x'), { code: 128 })).error, 'exit-128');
});

test('journal: every event the source writes is in the catalogue', () => {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (['node_modules', '.git', 'dist', 'docs-site', 'test', 'evals', 'playtest'].includes(name)) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith('.mjs')) files.push(path);
    }
  };
  walk(ROOT);
  const used = new Map();
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(/(?:logEvent|event)\(\s*'([a-z]+(?:\.[a-z]+)+)'/g)) used.set(match[1], relative(ROOT, file));
  }
  assert.ok(used.size >= 15, `found ${used.size} events in the source`);
  for (const [event, file] of used) assert.ok(EVENTS[event], `${file} writes ${event}, which is not in core/log/catalog.mjs`);
});

// ---- writing, configuration, retention ----

test('journal: off under node --test unless CAIRN_LOG=on, off by config, debug only in detailed mode', (t) => {
  const home = sandbox(t);
  assert.equal(logEvent('cli.command', { command: 'doctor' }, { home, env: { NODE_TEST_CONTEXT: 'child' } }), null);
  assert.ok(logEvent('cli.command', { command: 'doctor' }, { home, env: ON }));
  assert.equal(logEvent('cli.command', { command: 'doctor' }, { home, env: { ...ON, CAIRN_LOG: 'off' } }), null);
  assert.equal(logEvent('hub.request', { status: 200 }, { home, env: ON, level: 'debug' }), null, 'debug is off by default');
  const now = new Date('2026-12-16T10:00:00Z');
  writeLogConfig(home, { detailedHours: 24 }, now);
  assert.ok(logEvent('hub.request', { status: 200 }, { home, env: ON, level: 'debug', now }));
  assert.equal(logEvent('hub.request', { status: 200 }, { home, env: ON, level: 'debug', now: new Date('2026-12-17T10:00:01Z') }), null, 'detailed mode ends by itself');
  writeLogConfig(home, { enabled: false });
  assert.equal(logEvent('cli.command', { command: 'doctor' }, { home, env: ON }), null);
  assert.equal(readLogConfig(home, { fresh: true }).detailedUntil, null, 'turning off also ends detailed mode');
  assert.throws(() => writeLogConfig(home, { detailedHours: 100 }), /0 to 72/);
  // A broken config file reads as the defaults; a write repairs it.
  writeFileSync(join(home, 'logs', 'config.json'), '{ not json');
  assert.equal(readLogConfig(home, { fresh: true }).enabled, true);
  assert.equal(writeLogConfig(home, { enabled: true }).enabled, true);
});

test('journal: a brain alias is stable on this computer and does not show the brain id', (t) => {
  const home = sandbox(t);
  const a = brainAlias(home, 'life');
  assert.match(a, /^b[0-9a-f]{6}$/);
  assert.equal(brainAlias(home, 'life'), a);
  assert.notEqual(brainAlias(home, 'work'), a);
  assert.notEqual(brainAlias(sandbox(t), 'life'), a, 'another computer (another salt) gives another alias');
});

test('journal: writing never throws, even when the logs folder cannot be created', (t) => {
  const home = sandbox(t);
  writeFileSync(join(home, 'logs'), 'a file where the folder should be');
  assert.equal(logEvent('cli.command', { command: 'doctor' }, { home, env: ON }), null);
});

test('journal: files older than 14 days go, then the oldest until 20 MB; a full file continues in the next', (t) => {
  const home = sandbox(t);
  const dir = join(home, 'logs');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-16T12:00:00Z');
  writeFileSync(join(dir, 'events-2026-11-20.jsonl'), 'x\n');
  writeFileSync(join(dir, 'app-2026-12-01.jsonl'), 'x\n');
  writeFileSync(join(dir, 'events-2026-12-10.jsonl'), Buffer.alloc(1024, 120));
  writeFileSync(join(dir, 'events-2026-12-12.jsonl'), Buffer.alloc(2048, 120));
  writeFileSync(join(dir, 'notes.txt'), 'not a journal file: left alone');
  let result = pruneLogs(home, { now });
  assert.equal(result.removed, 2);
  assert.deepEqual(listLogFiles(home).map(({ name }) => name), ['events-2026-12-10.jsonl', 'events-2026-12-12.jsonl']);
  result = pruneLogs(home, { now, maxBytes: 2500 });
  assert.equal(result.removed, 1);
  assert.deepEqual(listLogFiles(home).map(({ name }) => name), ['events-2026-12-12.jsonl']);
  assert.ok(readdirSync(dir).includes('notes.txt'));
  // A file at the size limit: the next line goes to events-<day>.1.jsonl.
  const day = '2026-12-16';
  writeFileSync(join(dir, `events-${day}.jsonl`), Buffer.alloc(MAX_FILE_BYTES, 120));
  logEvent('cli.command', { command: 'doctor' }, { home, env: ON, now });
  assert.ok(readdirSync(dir).includes(`events-${day}.1.jsonl`));
});

test('journal: reading checks every line again and filters by time, level and source', (t) => {
  const home = sandbox(t);
  const dir = join(home, 'logs');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'app-2026-12-16.jsonl'), [
    JSON.stringify({ t: '2026-12-16T08:00:00Z', lvl: 'error', ev: 'app.hub.fail', error: 'timeout', note: 'Secret title from a bad writer' }),
    '{ broken',
    JSON.stringify({ t: '2026-12-16T09:00:00Z', lvl: 'info', ev: 'app.start', ms: 900 }),
    JSON.stringify({ t: '2026-12-16T09:30:00Z', lvl: 'info', ev: 'made.up', ms: 1 }),
  ].join('\n'));
  writeFileSync(join(dir, 'events-2026-12-16.jsonl'), `${JSON.stringify({ t: '2026-12-16T08:30:00Z', lvl: 'warn', ev: 'cli.command', command: 'doctor', exit: 2 })}\n`);
  const all = readEvents(home);
  assert.deepEqual(all.map((line) => line.ev), ['app.hub.fail', 'cli.command', 'app.start']);
  assert.ok(!JSON.stringify(all).includes('Secret title'));
  assert.deepEqual(readEvents(home, { level: 'warn' }).map((line) => line.ev), ['app.hub.fail', 'cli.command']);
  assert.deepEqual(readEvents(home, { source: 'app' }).map((line) => line.ev), ['app.hub.fail', 'app.start']);
  assert.deepEqual(readEvents(home, { since: new Date('2026-12-16T08:45:00Z') }).map((line) => line.ev), ['app.start']);
});

// ---- summary (LOG-xx findings) ----

test('summary: warnings and errors grouped by event, subject and code; errors first, then the most frequent', () => {
  const at = (minute) => `2026-12-16T10:${String(minute).padStart(2, '0')}:00.000Z`;
  const events = [
    { t: at(1), lvl: 'warn', ev: 'hub.request.slow', route: '/api/usage', ms: 2500, v: '1.0.0-rc.2' },
    { t: at(2), lvl: 'warn', ev: 'hub.request.slow', route: '/api/usage', ms: 2600, v: '1.0.0-rc.2' },
    { t: at(3), lvl: 'warn', ev: 'hub.request.slow', route: '/api/usage', ms: 2700, v: '1.0.0-rc.2' },
    { t: at(4), lvl: 'error', ev: 'brain.sync', op: 'push', error: 'git-auth', v: '1.0.0-rc.2', frames: ['core/brain/sync.mjs:607'] },
    { t: at(5), lvl: 'info', ev: 'cli.command', command: 'doctor', exit: 0, v: '1.0.0-rc.2' },
    { t: at(6), lvl: 'warn', ev: 'cli.command', command: 'brain', sub: 'search', exit: 1, v: '1.0.0-rc.1', dropped: 1 },
  ];
  const summary = summarizeEvents(events, { now: new Date('2026-12-16T11:00:00Z') });
  assert.deepEqual(summary.findings.map(({ id, event, count }) => [id, event, count]), [
    ['LOG-01', 'brain.sync', 1], ['LOG-02', 'hub.request.slow', 3], ['LOG-03', 'cli.command', 1],
  ]);
  assert.deepEqual(summary.findings[2].subject, { command: 'brain', sub: 'search' });
  assert.equal(summary.counts.warn, 4);
  assert.deepEqual(summary.versions.map(({ version }) => version), ['1.0.0-rc.2', '1.0.0-rc.1']);
  assert.equal(summary.droppedFields, 1);
  assert.equal(summary.recentErrors.length, 1);
  const text = formatSummary(summary);
  assert.match(text, /LOG-01 error A brain sync \(push, pull or fetch\) failed: git-auth, 1x/);
  assert.match(text, /refused by the journal/);
});

// ---- the CLI ----

test('cli: one line per command, with its subcommand only when the help names it, never other arguments', () => {
  assert.ok(subcommandsOf('brain').has('search'));
  assert.ok(subcommandsOf('backup').has('run'));
  const plain = commandEvent(['brain', 'search', 'Anna diary'], { code: 0, ms: 5 });
  assert.equal(plain.level, 'info');
  assert.deepEqual(plain.fields, { command: 'brain', sub: 'search', exit: 0, ms: 5, json: false });
  assert.equal(commandEvent(['new', 'my-private-agent'], { code: 0, ms: 1 }).fields.sub, undefined);
  assert.equal(commandEvent(['Secret', 'x'], { code: 1, ms: 1 }).fields.command, 'unknown');
  assert.equal(commandEvent(['hook', 'pre-tool'], { code: 0, ms: 1 }).level, 'debug', 'hooks run often: detailed mode only');
  assert.equal(commandEvent(['hook', 'pre-tool'], { code: 1, ms: 1 }).level, 'warn');
  assert.equal(commandEvent(['service', 'status', '--json'], { code: 0, ms: 1 }).level, 'debug', 'the app asks every 15 s');
  assert.equal(commandEvent(['service', 'restart'], { code: 0, ms: 1 }).level, 'info');
  const crashed = commandEvent(['doctor'], { code: 1, ms: 1, failure: Object.assign(new Error('at /home/x'), { code: 'EACCES' }) });
  assert.equal(crashed.level, 'error');
  assert.equal(crashed.fields.error, 'EACCES');
});

test('cli: `cairn logs` turns the journal on, off and detailed, and reads it back', async (t) => {
  journalOn(t);
  const home = sandbox(t);
  const out = [];
  const write = process.stdout.write;
  process.stdout.write = (chunk) => { out.push(String(chunk)); return true; };
  try {
    assert.equal(await runLogs(['detailed', '--hours', '2', '--home', home]), 0);
    assert.equal(logStatus(home).detailed, true);
    assert.equal(await runLogs(['off', '--home', home]), 0);
    assert.equal(logStatus(home).enabled, false);
    assert.equal(await runLogs(['on', '--home', home, '--json']), 0);
    assert.equal(JSON.parse(out.at(-1)).schema, 'cairn.logs-status/1');
    logEvent('job.end', { kind: 'brains-pull', ok: false, error: 'EPERM' }, { home, level: 'error' });
    out.length = 0;
    assert.equal(await runLogs(['--level', 'error', '--home', home]), 0);
    assert.match(out.join(''), /error job\.end kind=brains-pull ok=false error=EPERM/);
    out.length = 0;
    assert.equal(await runLogs(['summary', '--home', home]), 0);
    assert.match(out.join(''), /LOG-01 error A background job failed \(brains-pull\): EPERM/);
    out.length = 0;
    assert.equal(await runLogs(['--json', '--home', home, '--source', 'job']), 0);
    assert.equal(JSON.parse(out.join('')).events.length, 1);
    out.length = 0;
    // --follow prints new lines as they arrive.
    let round = 0;
    const sleep = async () => { if (round++ === 0) logEvent('job.end', { kind: 'brains-index', ok: false }, { home, level: 'error' }); };
    assert.equal(await runLogs(['--follow', '--level', 'error', '--home', home], { sleep, rounds: 2 }), 0);
    assert.match(out.join(''), /brains-index/);
    // A line written in the same millisecond as the last one shown is still new, and is shown once.
    out.length = 0;
    const sameMs = new Date(Date.now() + 5000);
    logEvent('job.end', { kind: 'packs-sync', ok: false }, { home, level: 'error', now: sameMs });
    round = 0;
    const twin = async () => { if (round++ === 0) logEvent('job.end', { kind: 'brains-push', ok: false }, { home, level: 'error', now: sameMs }); };
    assert.equal(await runLogs(['--follow', '--level', 'error', '--home', home], { sleep: twin, rounds: 3 }), 0);
    assert.equal(out.join('').match(/brains-push/g)?.length, 1);
    assert.equal(out.join('').match(/packs-sync/g)?.length, 1);
  } finally {
    process.stdout.write = write;
  }
  const errors = [];
  const err = process.stderr.write;
  process.stderr.write = (chunk) => { errors.push(String(chunk)); return true; };
  try {
    assert.equal(await runLogs(['--since', 'yesterday', '--home', home]), 1);
    assert.equal(await runLogs(['--level', 'loud', '--home', home]), 1);
  } finally {
    process.stderr.write = err;
  }
  assert.match(errors.join(''), /--since takes a duration/);
});

// ---- canaries: nothing a person wrote reaches the journal ----

const CANARY = {
  title: 'Canary Title Zebra Quill',
  body: 'canary body pelican sentence',
  email: ['canary.person', '@', 'example.org'].join(''),
  token: ['ghp', '_', 'C4n4ryT0k3nC4n4ryT0k3nC4n4ryT0k3n12'].join(''),
  folder: 'CanaryFolderOtter',
};

function canaryProfile(t) {
  const root = sandbox(t, 'cairn-canary-');
  const home = join(root, '.cairn');
  const vault = join(root, CANARY.folder);
  mkdirSync(join(vault, '_brain'), { recursive: true });
  mkdirSync(join(vault, 'notes'), { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({ schema_version: 2 }));
  writeFileSync(join(vault, 'notes', `${CANARY.title}.md`), `# ${CANARY.title}\n${CANARY.body}\n${CANARY.email}\n${CANARY.token}\n`);
  return { root, home, vault };
}

function assertNoCanary(text, where) {
  for (const [name, value] of Object.entries(CANARY)) assert.ok(!text.includes(value), `${where} holds the ${name} canary`);
  for (const word of ['Zebra', 'pelican', 'Otter']) assert.ok(!text.includes(word), `${where} holds "${word}"`);
}

function call(port, token, method, path, body) {
  return new Promise((resolvePromise, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', 'x-cairn-token': token } }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolvePromise({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

test('canary: commands, hub requests, failed actions and the support report leave no note, path, email or token in the journal', async (t) => {
  journalOn(t);
  const { home, vault } = canaryProfile(t);
  const quiet = (stream) => { const write = stream.write; stream.write = () => true; return () => { stream.write = write; }; };
  const restoreOut = quiet(process.stdout);
  const restoreErr = quiet(process.stderr);
  try {
    await main(['brain', 'search', CANARY.title, '--vault', vault, '--home', home]);
    await main(['brain', 'get', `notes/${CANARY.title}.md`, '--vault', vault, '--home', home]);
    await main(['brain', 'new', CANARY.title, '--vault', vault, '--home', home, '--body', CANARY.body]);
    await main([CANARY.title, CANARY.email, '--home', home]);
    await main(['doctor', '--home', home, '--vault', vault, '--json']);
    await main(['backup', 'run', '--vault', vault, '--home', home]);
    await main(['logs', '--since', CANARY.title, '--home', home]);
  } finally {
    restoreOut();
    restoreErr();
  }
  const { createHub } = await import('../core/hub/server.mjs');
  const hub = createHub({ home, vault, ledgerPath: join(home, 'usage', 'ledger.jsonl'), roots: { copilot: join(home, 'none'), claude: join(home, 'none'), kiro: join(home, 'none') } });
  const { port } = await hub.listen(0);
  try {
    writeLogConfig(home, { detailedHours: 1 });
    const q = encodeURIComponent;
    await call(port, hub.token, 'GET', `/api/brain/search?q=${q(CANARY.title)}`);
    await call(port, hub.token, 'GET', `/api/brain/note?path=${q(`notes/${CANARY.title}.md`)}`);
    await call(port, hub.token, 'GET', `/api/${q(CANARY.title)}`);
    await call(port, hub.token, 'GET', `/${q(CANARY.folder)}/x.js`);
    await call(port, hub.token, 'POST', '/api/actions/brain-sync', { id: 'zebra-quill', op: 'push', reason: CANARY.body });
    await call(port, hub.token, 'POST', '/api/actions/diagnostics-set', { enabled: true, note: CANARY.title });
    const diagnostics = await call(port, hub.token, 'GET', '/api/diagnostics');
    assert.equal(diagnostics.status, 200);
    assertNoCanary(diagnostics.text, 'GET /api/diagnostics');
  } finally {
    await hub.close();
  }
  const { path } = writeSupportReport({ home, vault });
  const report = JSON.parse(readFileSync(path, 'utf8'));
  const logText = allLogText(home);
  assert.ok(logText.split('\n').filter(Boolean).length >= 8, `the journal recorded the run:\n${logText}`);
  assert.match(logText, /"ev":"cli.command","[^\n]*"command":"brain","sub":"search"/);
  assert.match(logText, /"command":"unknown"/);
  assert.match(logText, /"ev":"hub.request"/);
  assert.match(logText, /"ev":"hub.start"|"ev":"hub.request"/);
  assertNoCanary(logText, 'the journal files');
  assertNoCanary(JSON.stringify(report.journal), 'the support report journal');
  assertNoCanary(JSON.stringify(report.findings), 'the support report findings');
  assert.ok(report.journal.events.length >= 8);
  assert.equal(report.journal.status.enabled, true);
  assert.ok(Array.isArray(report.findings));
});

test('hub: diagnostics-set validates its arguments and previews the command', async (t) => {
  journalOn(t);
  const home = sandbox(t);
  const { createHub } = await import('../core/hub/server.mjs');
  const hub = createHub({ home, vault: null, ledgerPath: join(home, 'usage', 'ledger.jsonl'), roots: { copilot: join(home, 'none'), claude: join(home, 'none'), kiro: join(home, 'none') } });
  const { port } = await hub.listen(0);
  try {
    const preview = JSON.parse((await call(port, hub.token, 'POST', '/api/actions/diagnostics-set', { detailedHours: 24, preview: true })).text);
    assert.equal(preview.data.command, 'cairn logs detailed --hours 24');
    assert.equal(logStatus(home).detailed, false, 'a preview writes nothing');
    assert.equal((await call(port, hub.token, 'POST', '/api/actions/diagnostics-set', { detailedHours: 999 })).status, 400);
    assert.equal((await call(port, hub.token, 'POST', '/api/actions/diagnostics-set', { enabled: 'yes' })).status, 400);
    const done = JSON.parse((await call(port, hub.token, 'POST', '/api/actions/diagnostics-set', { detailedHours: 24 })).text);
    assert.equal(done.data.result.detailed, true);
    const view = JSON.parse((await call(port, hub.token, 'GET', '/api/diagnostics')).text);
    assert.equal(view.data.detailed, true);
    assert.equal(view.data.summary.schema, 'cairn.log-summary/1');
  } finally {
    await hub.close();
  }
});

test('journal: the doctor and install-state timings only use fields their events declare', async () => {
  const { doctorReport } = await import('../core/doctor.mjs');
  const { computeInstallView } = await import('../core/hub/data.mjs');
  const home = mkdtempSync(join(tmpdir(), 'cairn-journal-parts-'));
  const doctor = {};
  doctorReport({ home, timings: doctor, detectEngine: (id) => ({ id, known: true, found: false, version: null, via: null, reason: 'not-found' }), detectTools: () => ({}) });
  assert.ok(Object.keys(doctor).length >= 6, JSON.stringify(doctor));
  for (const key of Object.keys(doctor)) assert.equal(EVENTS['hub.doctor'][key], 'ms', `hub.doctor declares ${key}`);
  const install = {};
  await computeInstallView({ home, adapters: [], budgetAdapters: [], timings: install });
  assert.ok(Object.keys(install).length >= 4, JSON.stringify(install));
  for (const key of Object.keys(install)) assert.equal(EVENTS['hub.install'][key], 'ms', `hub.install declares ${key}`);
  for (const value of [...Object.values(doctor), ...Object.values(install)]) assert.ok(Number.isInteger(value) && value >= 0);
});
