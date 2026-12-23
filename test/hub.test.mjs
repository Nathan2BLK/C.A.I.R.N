import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after, before } from 'node:test';
import { copilotAdapter } from '../adapters/copilot/index.mjs';
import { kiroAdapter } from '../adapters/kiro/index.mjs';
import { runHub } from '../cli/commands/hub.mjs';
import { runAudit, writeLatestAudit } from '../core/audit/audit.mjs';
import { createHub, SECURITY_HEADERS } from '../core/hub/server.mjs';
import { redactHome } from '../core/hub/util.mjs';
import { scaffoldPack } from '../core/pack-source/scaffold.mjs';
import { createProposal } from '../core/proposals/intake.mjs';
import { readProposal } from '../core/proposals/store.mjs';
import { useExamplePacks } from './support/example-packs.mjs';

// ---- No outbound network: every socket the test process opens must go to loopback. ----
const connections = [];
const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function connect(...args) {
  const [first] = args;
  const options = Array.isArray(first) ? first[0] : first;
  const host = typeof options === 'object' && options !== null ? (options.host ?? (options.path ? 'pipe' : 'localhost')) : (typeof args[1] === 'string' ? args[1] : 'localhost');
  connections.push(String(host));
  return originalConnect.apply(this, args);
};
const originalFetch = globalThis.fetch;
globalThis.fetch = () => { throw new Error('network call attempted during hub tests'); };


// Client network APIs and network tools a hub source must not use (the server side, createServer, is fine).
function networkFindings(text) {
  const rules = [
    [/from 'node:(https|net|dns|tls|dgram|http2)'/, 'imports a network client module'],
    [/import\s+(\w+|\*\s+as\s+\w+)\s+from 'node:http'/, 'imports node:http as a whole (client API reachable)'],
    [/import \{[^}]*\b(request|get|Agent)\b[^}]*\} from 'node:http'/, 'imports the node:http client'],
    [/require\(['"]node:(https?|net|dns|tls|dgram|http2)['"]\)/, 'requires a network module'],
    [/import\(['"]node:(https?|net|dns|tls|dgram|http2)['"]\)/, 'imports a network module dynamically'],
    [/\bfetch\(/, 'calls fetch'],
    [/\b(exec|execSync|execFile|execFileSync|spawn|spawnSync)\([^)]*\b(curl|wget|Invoke-WebRequest|Invoke-RestMethod|iwr|irm|bitsadmin)\b/, 'runs a network tool'],
    [/\b(exec|execSync|execFile|execFileSync|spawn|spawnSync)\(\s*['"]gh['"]\s*,\s*\[\s*['"]api['"]/, 'calls gh api'],
  ];
  return rules.filter(([pattern]) => pattern.test(text)).map(([, label]) => label);
}

const link = (target, path) => symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');
const DAY = 86400000;
const iso = (offsetDays) => new Date(Date.now() - offsetDays * DAY).toISOString();

function note(props, body) {
  const lines = Object.entries(props).map(([key, value]) => `${key}: ${value}`);
  return `---\n${lines.join('\n')}\n---\n\n${body}\n`;
}

// <root> plays the user profile; <root>/.cairn is the Cairn home.
async function world() {
  const root = mkdtempSync(join(tmpdir(), 'cairn-hub-'));
  const home = join(root, '.cairn');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ packs: ['core', 'dev', 'brain-skill'] }));
  const vault = join(root, 'vault');
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({ vault_id: 'test-vault', owner: 'test-owner', schema_version: 2 }));
  mkdirSync(join(vault, 'Knowledge'), { recursive: true });
  mkdirSync(join(vault, 'Inbox'), { recursive: true });
  writeFileSync(join(vault, 'Knowledge', 'Green harbor.md'), note({ type: 'concept', title: 'Green harbor', summary: 'A public concept about the harbor used by the hub tests to check visible notes.', privacy: 'green', updated: '2026-12-01' }, '# Green harbor\n\n## Details\n\nHarbor text.'));
  writeFileSync(join(vault, 'Knowledge', 'Red falcon.md'), note({ type: 'decision', title: 'Red falcon', summary: 'A restricted falcon decision that must stay hidden on shared screens by default.', privacy: 'red', updated: '2026-12-05' }, '# Red falcon\n\nFalcon secret plan.'));
  writeFileSync(join(vault, 'Inbox', 'Raw capture.md'), note({ type: 'concept', summary: 'raw' }, 'raw'));

  const sessions = join(root, 'sessions');
  const session = join(sessions, 'sess-1');
  mkdirSync(session, { recursive: true });
  writeFileSync(join(session, 'events.jsonl'), [
    { type: 'session.start', data: { sessionId: 'sess-1', startTime: iso(1), context: {} }, timestamp: iso(1) },
    { type: 'subagent.selected', data: { agentName: 'agent-dev-team:coordinator', agentDisplayName: 'coordinator', tools: [] }, timestamp: iso(1) },
    { type: 'user.message', data: { content: 'PRIVATE-SENTINEL-MESSAGE' }, timestamp: iso(1) },
    { type: 'tool.execution_start', data: { toolName: 'task', arguments: { agent_type: 'developer', prompt: 'PRIVATE-ARG' }, toolCallId: 'c1' }, timestamp: iso(1) },
    { type: 'session.usage_record', timestamp: iso(1), data: { usage: { model: 'model-a', inputTokens: 10, outputTokens: 5, copilotUsage: { totalNanoAiu: 5000 } } } },
  ].map((event) => JSON.stringify(event)).join('\n'));
  const roots = { copilot: sessions, kiro: join(root, 'no-kiro'), vscode: join(root, 'no-vscode') };
  const ledgerPath = join(home, 'usage', 'ledger.jsonl');
  mkdirSync(join(home, 'usage'), { recursive: true });
  writeFileSync(ledgerPath, `${JSON.stringify({ tool: 'copilot', session_id: 'sess-0', ts: iso(2), model: 'model-b', input_tokens: 1, output_tokens: 1, cached: 0, cost_native: 1200, unit: 'nano_aiu' })}\n`);

  const audit = await runAudit({ home, packs: ['core', 'dev', 'brain-skill'], adapters: [copilotAdapter, kiroAdapter], roots, ledgerPath });
  writeLatestAudit(home, audit);
  const ui = join(root, 'ui');
  mkdirSync(ui);
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head><title>UI</title></head><body><script src="/app.js"></script></body></html>');
  writeFileSync(join(ui, 'app.js'), 'console.log("ui");');
  writeFileSync(join(root, 'secret.txt'), 'OUTSIDE-SECRET');
  return { root, home, vault, roots, ledgerPath, ui, finding: audit.findings[0].id, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function request(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolvePromise, reject) => {
    // agent: false: one connection per request. Node's default agent keeps sockets alive, and a request sent
    // on one the hub is closing after its keep-alive timeout (5 s, reached on slow Windows runners) gets
    // ECONNRESET; a browser retries that, this helper would not.
    const req = httpRequest({ agent: false, host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { json = null; }
        resolvePromise({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

async function startHub(w, extra = {}) {
  const hub = createHub({ home: w.home, vault: w.vault, roots: w.roots, ledgerPath: w.ledgerPath, uiDir: w.ui, ...extra });
  await hub.warm();
  const { port } = await hub.listen(0);
  const post = (path, body, headers = {}) => request(port, { method: 'POST', path, body, headers: { 'content-type': 'application/json', 'x-cairn-token': hub.token, ...headers } });
  // GETs carry the token as the UI does (reads of notes, search excerpts and session traces need it).
  return { hub, port, get: (path, headers) => request(port, { path, headers: { 'x-cairn-token': hub.token, ...headers } }), post };
}

async function waitJob(get, id) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const response = await get(`/api/jobs/${id}`);
    if (response.json.data.status !== 'running') return response.json.data;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  }
  throw new Error(`job ${id} did not finish`);
}

let w;
let s;
const updateCalls = [];
before(async () => {
  w = await world();
  s = await startHub(w, { checkUpdate: (options) => { updateCalls.push(options); return { current: '0.0.0', available: null, update: false, offline: false, fetched: options.fetch }; } });
});
after(async () => {
  await s?.hub.close();
  w?.cleanup();
  net.Socket.prototype.connect = originalConnect;
  globalThis.fetch = originalFetch;
});

test('hub binds 127.0.0.1 only and refuses any other host', async () => {
  assert.equal(s.hub.address().address, '127.0.0.1');
  assert.throws(() => createHub({ home: w.home, host: '0.0.0.0' }), /binds 127\.0\.0\.1 only/);
  const errors = [];
  const original = console.error;
  console.error = (line) => errors.push(line);
  try {
    assert.equal(await runHub(['--host', '0.0.0.0', '--home', w.home, '--no-open']), 1);
  } finally {
    console.error = original;
  }
  assert.match(errors.join('\n'), /binds 127\.0\.0\.1 only/);
});

test('Host header check rejects other hosts (DNS rebinding) and accepts localhost with the port', async () => {
  const evil = await s.get('/api/overview', { host: `evil.example:${s.port}` });
  assert.equal(evil.status, 403);
  assert.equal(evil.json.error.code, 'bad_host');
  assert.equal((await s.get('/', { host: `evil.example:${s.port}` })).status, 403, 'static files are protected too');
  assert.equal((await s.get('/api/overview', { host: `127.0.0.1:${s.port + 1}` })).status, 403);
  assert.equal((await s.get('/api/overview', { host: `localhost:${s.port}` })).status, 200);
});

test('POST and PUT need the run token, the hub origin and a body of at most 64 KB', async () => {
  const none = await request(s.port, { method: 'POST', path: '/api/actions/doctor', headers: { 'content-type': 'application/json' }, body: { preview: true } });
  assert.equal(none.status, 403);
  assert.equal(none.json.error.code, 'bad_token');
  const wrong = await s.post('/api/actions/doctor', { preview: true }, { 'x-cairn-token': 'x'.repeat(s.hub.token.length) });
  assert.equal(wrong.status, 403);
  assert.equal(wrong.json.error.code, 'bad_token');
  const origin = await s.post('/api/actions/doctor', { preview: true }, { origin: 'http://evil.example' });
  assert.equal(origin.status, 403);
  assert.equal(origin.json.error.code, 'bad_origin');
  const settings = await request(s.port, { method: 'PUT', path: '/api/settings', headers: { 'content-type': 'application/json' }, body: { theme: 'dark' } });
  assert.equal(settings.status, 403, 'settings PUT needs the token too');
  const ok = await s.post('/api/actions/doctor', { preview: true }, { origin: `http://127.0.0.1:${s.port}` });
  assert.equal(ok.status, 200, ok.text);
  const big = await s.post('/api/actions/doctor', { preview: true, pad: 'x'.repeat(70 * 1024) });
  assert.equal(big.status, 413, 'streamed (chunked) body over the limit');
  assert.equal(big.json.error.code, 'body_too_large');
  const declared = JSON.stringify({ preview: true, pad: 'x'.repeat(70 * 1024) });
  const bigDeclared = await s.post('/api/actions/doctor', declared, { 'content-length': Buffer.byteLength(declared) });
  assert.equal(bigDeclared.status, 413, 'declared Content-Length over the limit');
  assert.equal((await s.post('/api/actions/doctor', { preview: true })).status, 200, 'the server still answers afterwards');
  const pasted = await s.post('/api/workspace/sessions/ws-none/prompt', { text: 'é"\n'.repeat(33_000) });
  assert.equal(pasted.json.error.code, 'unknown_session', 'a long log pasted in the Workspace passes the size check');
  const huge = await s.post('/api/workspace/sessions/ws-none/prompt', { text: 'x'.repeat(1100 * 1024) });
  assert.equal(huge.status, 413);
  const bad = await s.post('/api/actions/doctor', '{not json');
  assert.equal(bad.status, 400);
  const unknown = await s.post('/api/actions/doctor', { preview: true, extra: 1 });
  assert.equal(unknown.status, 400, 'unknown arguments are refused');
  assert.equal((await s.get('/api/actions/doctor')).status, 405);
});

test('index.html gets the run token only after a launch; static paths cannot leave hub/ui; MIME types are set', async () => {
  // A browser tab opened by hand (no launch key, no cookie): the locked page, no token.
  const locked = await s.get('/');
  assert.equal(locked.status, 200);
  assert.match(locked.text, /Open Cairn from its app/);
  assert.equal(locked.text.includes(s.hub.token), false);
  assert.equal((await s.get(`/?launch=${'x'.repeat(43)}`)).status, 403, 'a wrong launch key is refused');
  // The launch address sets an HttpOnly cookie and drops the key from the address.
  const launch = new URL(s.hub.launchUrl());
  const opened = await s.get(`${launch.pathname}${launch.search}`);
  // A page that moves on, not a redirect: WebKitGTK 2.52 drops a Strict cookie sent with a redirect.
  assert.equal(opened.status, 200);
  assert.equal(opened.headers.location, undefined);
  assert.match(opened.text, /<meta http-equiv="refresh" content="0; url=\/">/);
  assert.equal(opened.text.includes(launch.searchParams.get('launch')), false, 'the page moves to the address without the key');
  assert.equal(opened.text.includes(s.hub.token), false);
  const cookie = String(opened.headers['set-cookie']).split(';')[0];
  assert.match(String(opened.headers['set-cookie']), /HttpOnly; SameSite=Strict/);
  assert.equal(String(opened.headers['set-cookie']).includes(s.hub.token), false, 'the cookie holds the launch key, not the token');
  const index = await s.get('/', { cookie });
  assert.equal(index.status, 200);
  assert.match(index.headers['content-type'], /^text\/html/);
  assert.ok(index.text.includes(`<meta name="cairn-token" content="${s.hub.token}">`));
  assert.equal(index.headers['cache-control'], 'no-store');
  const script = await s.get('/app.js');
  assert.equal(script.status, 200);
  assert.equal(script.headers['content-type'], 'text/javascript; charset=utf-8');
  assert.equal((await s.get('/some/client/route', { cookie })).text.includes('cairn-token'), true, 'client routes get the app');
  assert.equal((await s.get('/some/client/route')).text.includes('cairn-token'), false, 'not without the cookie');
  assert.equal((await s.get('/missing.png')).status, 404);
  for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/%2e%2e%5csecret.txt', '/..%5c..%5csecret.txt', '/%00', '/.git/config', '/%2fsecret.txt', '/C:%5cWindows%5cwin.ini']) {
    const response = await s.get(path);
    assert.notEqual(response.status, 200, path);
    assert.equal(response.text.includes('OUTSIDE-SECRET'), false, path);
  }
});

test('a missing UI serves the built-in fallback page with the token', async () => {
  const hub = createHub({ home: w.home, vault: w.vault, roots: w.roots, ledgerPath: w.ledgerPath, uiDir: join(w.root, 'no-ui') });
  const { port } = await hub.listen(0);
  try {
    const launch = await request(port, { path: new URL(hub.launchUrl()).search.replace(/^/, '/') });
    const page = await request(port, { path: '/', headers: { cookie: String(launch.headers['set-cookie']).split(';')[0] } });
    assert.equal(page.status, 200);
    assert.match(page.text, /no UI is installed/);
    assert.ok(page.text.includes(hub.token));
    assert.equal(page.text.includes('<script'), false, 'no inline script (CSP)');
  } finally {
    await hub.close();
  }
});

test('security headers on every response; /api is never cached', async () => {
  for (const path of ['/', '/app.js', '/api/overview', '/api/nope', '/missing.png']) {
    const response = await s.get(path);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) assert.equal(response.headers[name.toLowerCase()], value, `${name} on ${path}`);
  }
  assert.equal(SECURITY_HEADERS['Content-Security-Policy'], "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  assert.equal((await s.get('/api/overview')).headers['cache-control'], 'no-store');
  assert.equal((await s.get('/api/nope')).headers['cache-control'], 'no-store');
});

const GETS = {
  overview: '/api/overview',
  usage: '/api/usage?days=30',
  quality: '/api/quality',
  audit: '/api/audit',
  proposals: '/api/proposals',
  install: '/api/install',
  agents: '/api/agents',
  'brain/context': '/api/brain/context',
  'brain/search': '/api/brain/search?q=harbor',
  'brain/note': '/api/brain/note?path=Knowledge/Green%20harbor.md&mode=outline',
  'brain/health': '/api/brain/health',
  'brain/timeline': '/api/brain/timeline',
  settings: '/api/settings',
  jobs: '/api/jobs',
};

test('GET /api/brain/timeline: the brain history, read-only, restricted notes counted and never shown', async () => {
  const response = await s.get('/api/brain/timeline');
  assert.equal(response.status, 200, response.text);
  const { data } = response.json;
  assert.deepEqual(data.kinds, ['decision', 'release', 'milestone']);
  assert.ok(Array.isArray(data.entries) && Array.isArray(data.chains));
  assert.ok(!response.text.includes('Red falcon'), 'a note without a shared classification stays out');
  assert.ok(data.skipped.hiddenByClassification >= 1, 'and is counted');
  assert.equal((await s.post('/api/brain/timeline', {})).status, 405);
});

test('every GET answers the cairn.hub/1 envelope; errors answer { schema, error }', async () => {
  for (const [resource, path] of Object.entries(GETS)) {
    const response = await s.get(path);
    assert.equal(response.status, 200, `${path}: ${response.text}`);
    assert.deepEqual(Object.keys(response.json).sort(), ['data', 'generatedAt', 'notes', 'resource', 'schema'], path);
    assert.equal(response.json.schema, 'cairn.hub/1');
    assert.equal(response.json.resource, resource);
    assert.ok(Number.isFinite(Date.parse(response.json.generatedAt)));
    assert.ok(Array.isArray(response.json.notes), path);
    assert.match(response.headers['content-type'], /^application\/json/);
  }
  for (const [path, status] of [['/api/nope', 404], ['/api/usage?days=3', 400], ['/api/usage?days=91', 400], ['/api/proposals/not-an-id', 404], ['/api/jobs/unknown', 404], ['/api/brain/search?q=', 400], ['/api/brain/note?path=Knowledge/Green%20harbor.md&mode=section', 400]]) {
    const response = await s.get(path);
    assert.equal(response.status, status, path);
    assert.deepEqual(Object.keys(response.json).sort(), ['error', 'schema'], path);
    assert.equal(typeof response.json.error.code, 'string');
    assert.equal(typeof response.json.error.message, 'string');
  }
});

test('overview follows the shared contract, lists what it lacks in notes and answers in under a second', async () => {
  const started = Date.now();
  const { json } = await s.get('/api/overview');
  assert.ok(Date.now() - started < 1000, 'overview answers in < 1 s');
  const data = json.data;
  assert.equal(typeof data.version, 'string');
  assert.equal(data.owner, 'test-owner');
  assert.match(data.health.doctor, /^(ok|warn|error)$/);
  assert.equal(typeof data.health.drift, 'number');
  assert.ok(data.health.check === null || /^(ok|warn|error)$/.test(data.health.check));
  assert.deepEqual(data.usage.week.units.nano_aiu, { total: 1200, exact: true });
  assert.equal(data.usage.week.sessions, 1);
  assert.equal(data.usage.week.trend.length, 7);
  assert.ok(data.usage.week.trend.every(({ day, value }) => /^\d{4}-\d{2}-\d{2}$/.test(day) && typeof value === 'number'));
  assert.equal(data.usage.topSessions[0].session, 'sess-0');
  assert.equal(data.quality.replay, null);
  assert.equal(data.quality.gates, null);
  assert.equal(data.proposals.pending, 0);
  assert.equal(data.brain.notes, 1);
  assert.deepEqual(Object.keys(data.brain.recent[0]).sort(), ['path', 'summary', 'title', 'type', 'updated']);
  assert.equal(typeof data.brain.lint.errors, 'number');
  assert.ok(Array.isArray(data.alerts) && data.alerts.every(({ level, message }) => ['info', 'warn', 'error', 'attention'].includes(level) && message));
  assert.deepEqual(data.automations, []);
  const notes = json.notes.join('\n');
  assert.match(notes, /no replay results yet/);
  assert.match(notes, /no baseline report yet/);
  assert.match(notes, /no session summary yet/);
  assert.match(notes, /automations are not recorded/);
});

test('red notes are hidden by default, counted in notes, and shown with showRestricted', async () => {
  const overview = await s.get('/api/overview');
  assert.equal(overview.text.includes('Red falcon'), false);
  assert.match(overview.json.notes.join('\n'), /1 restricted note \(privacy: red\) hidden/);
  const context = await s.get('/api/brain/context');
  assert.equal(context.json.data.notes, 1);
  assert.equal(context.text.includes('Red falcon'), false);
  assert.match(context.json.notes.join('\n'), /1 restricted note/);
  const search = await s.get('/api/brain/search?q=falcon');
  assert.deepEqual(search.json.data.results, []);
  assert.match(search.json.notes.join('\n'), /1 restricted result/);
  const note = await s.get('/api/brain/note?path=Knowledge/Red%20falcon.md');
  assert.equal(note.status, 403);
  assert.equal(note.json.error.code, 'restricted');
  const health = await s.get('/api/brain/health');
  assert.equal(health.json.data.notes.visible, 1);
  assert.equal(health.json.data.notes.skippedRawLayer, 1, 'the raw-layer note is counted as skipped');
  assert.equal(health.text.includes('Red falcon'), false);

  assert.equal((await s.post('/api/settings', {})).status, 405, 'settings are written with PUT');
  const shown = await request(s.port, { method: 'PUT', path: '/api/settings', headers: { 'content-type': 'application/json', 'x-cairn-token': s.hub.token }, body: { showRestricted: true } });
  assert.equal(shown.status, 200, shown.text);
  try {
    assert.equal((await s.get('/api/brain/context')).json.data.notes, 2);
    assert.equal((await s.get('/api/brain/search?q=falcon')).json.data.results[0].title, 'Red falcon');
    assert.equal((await s.get('/api/brain/note?path=Knowledge/Red%20falcon.md')).status, 200);
  } finally {
    await request(s.port, { method: 'PUT', path: '/api/settings', headers: { 'content-type': 'application/json', 'x-cairn-token': s.hub.token }, body: { showRestricted: false } });
  }
});

test('brain search carries updated and privacy, a note carries its Obsidian link, the owner has a greeting name', async () => {
  const search = await s.get('/api/brain/search?q=harbor');
  const [harbor] = search.json.data.results;
  assert.equal(harbor.path, 'Knowledge/Green harbor.md');
  assert.equal(harbor.updated, '2026-12-01', 'freshness from the brain snapshot');
  assert.equal(harbor.privacy, 'green');
  const note = await s.get('/api/brain/note?path=Knowledge/Green%20harbor.md&mode=outline');
  assert.equal(note.json.data.obsidianUri, 'obsidian://open?vault=vault&file=Knowledge%2FGreen%20harbor');
  const overview = (await s.get('/api/overview')).json.data;
  assert.equal(overview.owner, 'test-owner');
  // A single first-name token from git config or the cleaned OS login id; null when the login is a system or
  // service account (root, runner, Administrator…): the hub then greets without a name.
  if (overview.displayName !== null) assert.match(overview.displayName, /^\S+$/, 'no display_name in the vault config: a single first-name token, never null-looking text');
});

test('brain-index: preview names the command and the cache, the job rebuilds the index the health card reads', async () => {
  const preview = await s.post('/api/actions/brain-index', { preview: true });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.json.data.job, true);
  assert.equal(preview.json.data.command, 'cairn brain index');
  assert.match(preview.json.data.writes[0], /_brain\/cache\/index\.sqlite/);
  assert.equal((await s.post('/api/actions/brain-index', { full: true })).status, 400, 'unknown arguments are refused');
  rmSync(join(w.vault, '_brain', 'cache'), { recursive: true, force: true });
  assert.equal((await s.get('/api/brain/health')).json.data.index.backend, null, 'the preview built nothing');
  const started = await s.post('/api/actions/brain-index', {});
  assert.equal(started.status, 202, started.text);
  const job = await waitJob(s.get, started.json.data.jobId);
  assert.equal(job.status, 'done', job.error);
  assert.equal(job.result.notes, 2, 'both knowledge notes are indexed (privacy is filtered at read time)');
  assert.equal(job.result.skipped, 1, 'the raw-layer note is counted, not dropped silently');
  const health = (await s.get('/api/brain/health')).json.data;
  assert.ok(health.index.backend);
  assert.equal(health.index.indexedNotes, 2);
  const noVault = await startHub(w, { vault: null });
  try {
    const refused = await noVault.post('/api/actions/brain-index', { preview: true });
    assert.equal(refused.status, 404);
    assert.equal(refused.json.error.code, 'no_vault');
  } finally {
    await noVault.hub.close();
  }
});

test('settings PUT validates hub-settings/1 and writes only ~/.cairn/hub/settings.json', async () => {
  const put = (body) => request(s.port, { method: 'PUT', path: '/api/settings', headers: { 'content-type': 'application/json', 'x-cairn-token': s.hub.token }, body });
  for (const body of [{ theme: 'neon' }, { colour: 'red' }, { accent: 'red' }, { layout: [{ card: 'Bad Card', size: 'M' }] }, { layout: [{ card: 'usage', size: 'XL' }] }, { showRestricted: 'yes' }, { schema: 'hub-settings/2' }]) {
    const response = await put(body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal(response.json.error.code, 'invalid_settings');
  }
  const saved = await put({ theme: 'dark', density: 'compact', accent: '#3366FF', layoutPreset: 'ops', layout: [{ card: 'usage', size: 'L' }, { card: 'brain', size: 'S', hidden: true }] });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.json.data.schema, 'hub-settings/1');
  assert.equal(saved.json.data.accent, '#3366ff');
  const stored = JSON.parse(readFileSync(join(w.home, 'hub', 'settings.json'), 'utf8'));
  assert.equal(stored.theme, 'dark');
  assert.equal((await s.get('/api/settings')).json.data.layoutPreset, 'ops');
});

test('settings PUT refuses a link under the Cairn home', async () => {
  const other = await world();
  const outside = join(other.root, 'outside');
  mkdirSync(outside);
  link(outside, join(other.home, 'hub'));
  const hub = await startHub(other);
  try {
    const response = await request(hub.port, { method: 'PUT', path: '/api/settings', headers: { 'content-type': 'application/json', 'x-cairn-token': hub.hub.token }, body: { theme: 'dark' } });
    assert.equal(response.status, 409, response.text);
    assert.equal(response.json.error.code, 'refused');
    assert.deepEqual(readdirSync(outside), [], 'nothing is written through the link');
  } finally {
    await hub.hub.close();
    other.cleanup();
  }
});

test('proposal accept via the API: preview changes nothing, apply changes the status', async () => {
  const { proposal } = createProposal({ home: w.home, findingId: w.finding, kind: 'instruction-add', content: '- Hub test rule: say which consumers of a shared file were checked.' });
  const list = await s.get('/api/proposals');
  assert.equal(list.json.data.pending, 1);
  assert.equal(list.text.includes('Hub test rule'), false, 'the list carries no content');
  const detail = await s.get(`/api/proposals/${proposal.id}`);
  assert.match(detail.json.data.content, /Hub test rule/);
  assert.equal(detail.json.data.contentTruncated, false);
  // The descriptor is additive: the old fields stay, and the list still reports written files in `files`.
  assert.equal(detail.json.data.preview.schema, 'cairn.proposal-preview/1');
  assert.deepEqual(detail.json.data.preview.touches, { files: ['instructions.md'], keys: [] });
  assert.deepEqual(list.json.data.proposals[0].files, []);
  assert.equal(list.json.data.proposals[0].content, undefined);

  const preview = await s.post('/api/actions/proposal-accept', { id: proposal.id, preview: true });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.json.data.preview, true);
  assert.deepEqual(preview.json.data.plan.files, [{ file: 'instructions.md', operation: 'append-block' }]);
  assert.equal(readProposal(w.home, proposal.id).status, 'proposed', 'preview changes nothing');
  assert.equal(existsSync(join(w.home, 'packs', 'personal', 'instructions.md')), false);

  const applied = await s.post('/api/actions/proposal-accept', { id: proposal.id });
  assert.equal(applied.status, 200, applied.text);
  assert.equal(applied.json.data.result.status, 'accepted');
  assert.equal(readProposal(w.home, proposal.id).status, 'accepted');
  assert.match(readFileSync(join(w.home, 'packs', 'personal', 'instructions.md'), 'utf8'), /Hub test rule/);
  const again = await s.post('/api/actions/proposal-accept', { id: proposal.id });
  assert.equal(again.status, 409);
  assert.equal(again.json.error.code, 'refused');
  assert.equal((await s.post('/api/actions/proposal-accept', { id: '../../etc' })).status, 400);

  const revert = await s.post('/api/actions/proposal-revert', { id: proposal.id });
  assert.equal(revert.status, 200, revert.text);
  assert.equal(readProposal(w.home, proposal.id).status, 'reverted');
});

test('job lifecycle: collect runs in a worker, reports a log tail, and feeds the usage view', async () => {
  const started = await s.post('/api/actions/collect', {});
  assert.equal(started.status, 202, started.text);
  const { jobId } = started.json.data;
  assert.match(jobId, /^[0-9a-f-]{36}$/);
  const job = await waitJob(s.get, jobId);
  assert.equal(job.status, 'done', job.error);
  assert.equal(job.kind, 'collect');
  assert.ok(job.finishedAt);
  assert.ok(job.result.added >= 1);
  assert.equal(job.result.sessionsSummarized, 1);
  assert.ok(job.log.some((line) => /Usage collected/.test(line)));
  const summary = readFileSync(join(w.home, 'hub', 'sessions.json'), 'utf8');
  assert.equal(summary.includes('PRIVATE-SENTINEL-MESSAGE') || summary.includes('PRIVATE-ARG'), false, 'no message text or arguments are kept');
  const usage = await s.get('/api/usage?days=7');
  const session = usage.json.data.sessions.find((item) => item.session === 'sess-1');
  assert.equal(session.agent, 'coordinator');
  assert.equal(session.dispatches, 1);
  assert.equal(session.precision, 'exact');
  assert.deepEqual(session.cost, { nano_aiu: 5000 });
  assert.ok(usage.json.data.byDay.length >= 1 && usage.json.data.byModel.length >= 1 && usage.json.data.byTool.length >= 1);
  assert.ok((await s.get('/api/jobs')).json.data.jobs.some(({ id }) => id === jobId));
});

test('one job of a kind at a time; a failing job is reported as failed', async () => {
  let release;
  const gate = new Promise((resolvePromise) => { release = resolvePromise; });
  const runners = {
    audit: async ({ log }) => { log('waiting'); await gate; return { ok: true }; },
    replay: async () => { throw new Error('replay broke'); },
  };
  const hub = await startHub(w, { runners });
  try {
    const preview = await hub.post('/api/actions/audit', { days: 14, preview: true });
    assert.equal(preview.status, 200);
    assert.equal(preview.json.data.command, 'cairn audit --days 14');
    assert.equal((await hub.post('/api/actions/audit', { days: 0 })).status, 400);
    const first = await hub.post('/api/actions/audit', { days: 14 });
    assert.equal(first.status, 202);
    const running = await hub.get(`/api/jobs/${first.json.data.jobId}`);
    assert.equal(running.json.data.status, 'running');
    assert.deepEqual(running.json.data.log, ['waiting']);
    const second = await hub.post('/api/actions/audit', {});
    assert.equal(second.status, 409);
    assert.equal(second.json.error.code, 'job_running');
    assert.equal(second.json.error.jobId, first.json.data.jobId);
    release();
    assert.equal((await waitJob(hub.get, first.json.data.jobId)).status, 'done');
    const failed = await hub.post('/api/actions/replay', { since: '2026-11-01' });
    const job = await waitJob(hub.get, failed.json.data.jobId);
    assert.equal(job.status, 'failed');
    assert.equal(job.error, 'replay broke');
    assert.equal((await hub.post('/api/actions/baseline', {})).status, 400, 'baseline needs a split date');
  } finally {
    release();
    await hub.hub.close();
  }
});

test('pack toggle and install: preview leaves config and files alone; apply installs with a backup', async (t) => {
  useExamplePacks(t);
  const config = () => readFileSync(join(w.home, 'config.json'), 'utf8');
  const before = config();
  const preview = await s.post('/api/actions/pack-enable', { name: 'example-org', preview: true });
  assert.equal(preview.status, 200, preview.text);
  assert.ok(preview.json.data.plan.install.changed.length > 0);
  assert.ok(preview.json.data.plan.packs.includes('example-org'));
  assert.equal(config(), before, 'preview does not write the config');
  assert.equal(existsSync(join(w.root, '.copilot')), false, 'preview renders nothing to disk');
  assert.equal((await s.post('/api/actions/pack-enable', { name: 'nope' })).status, 404);

  const applied = await s.post('/api/actions/pack-enable', { name: 'example-org' });
  assert.equal(applied.status, 200, applied.text);
  assert.ok(JSON.parse(config()).packs.includes('example-org'));
  assert.ok(existsSync(join(w.root, '.copilot', 'agents')));
  assert.ok(applied.json.data.result.install.backup);
  const install = await s.get('/api/install');
  assert.ok(install.json.data.packs.enabled.includes('example-org'));
  const coreContents = install.json.data.packs.available.find(({ name }) => name === 'core').contents;
  assert.ok(coreContents.agents.some(({ name }) => name === 'coordinator'), 'each pack lists what it holds');
  assert.ok(install.json.data.harnesses.find(({ harness }) => harness === 'copilot').counts.agents > 0);
  assert.equal(install.json.data.drift.drifted.length, 0);
  const agents = await s.get('/api/agents');
  const coordinator = agents.json.data.agents.find(({ name }) => name === 'coordinator');
  assert.equal(coordinator.userInvocable, true);
  assert.ok(coordinator.contract.length > 0 && coordinator.tools.length > 0 && coordinator.tier);

  const disabled = await s.post('/api/actions/pack-disable', { name: 'example-org' });
  assert.equal(disabled.status, 200, disabled.text);
  assert.equal(JSON.parse(config()).packs.includes('example-org'), false);
  const again = await s.post('/api/actions/install', { preview: true });
  assert.deepEqual(again.json.data.result.changed, [], 'nothing left to install');
});

test('update from the hub: check online on request, preview the commits, fast-forward to the checked commit only', async () => {
  const target = 'a'.repeat(40);
  let state = { current: '0.9.0', available: '0.9.1', update: true, upstream: 'origin/main', branch: 'main', ahead: 0, behind: 2, upstreamCommit: target,
    incoming: [{ id: 'aaaaaaa', subject: 'Hub: update from the UI' }], changelog: [], offline: false };
  const checks = [];
  const applies = [];
  const hub = await startHub(w, {
    checkUpdate: (options) => { checks.push(options); if (state instanceof Error) throw state; return { ...state, fetched: options.fetch }; },
    applyUpdate: async (options) => { applies.push(options); return { ...state, applied: true, install: await options.install() }; },
  });
  try {
    const online = await hub.post('/api/actions/update-check', { fetch: true });
    assert.equal(online.status, 200, online.text);
    assert.equal(checks.at(-1).fetch, true, 'fetch only when asked');
    assert.equal((await hub.post('/api/actions/update-check', { fetch: 'yes' })).status, 400);

    const preview = await hub.post('/api/actions/update-apply', { preview: true });
    assert.equal(preview.status, 200, preview.text);
    assert.equal(checks.at(-1).fetch, false, 'the preview does not fetch');
    assert.deepEqual([preview.json.data.plan.behind, preview.json.data.plan.target, preview.json.data.plan.blocked], [2, target, null]);
    assert.equal(applies.length, 0, 'preview changes nothing');

    assert.equal((await hub.post('/api/actions/update-apply', {})).status, 400, 'apply names the commit it was shown');
    const applied = await hub.post('/api/actions/update-apply', { target });
    assert.equal(applied.status, 200, applied.text);
    assert.deepEqual([applies[0].fetch, applies[0].target], [false, target]);
    assert.equal(applied.json.data.result.restart, true);
    assert.match(applied.json.notes.join(' '), /restart the hub/);

    state = { ...state, ahead: 1 };
    assert.match((await hub.post('/api/actions/update-apply', { preview: true })).json.data.plan.blocked, /fast-forward/);
    assert.equal((await hub.post('/api/actions/update-apply', { target })).status, 409);
    state = { ...state, ahead: 0, behind: 0, update: false };
    assert.match((await hub.post('/api/actions/update-apply', { preview: true })).json.data.plan.blocked, /already up to date/);
    state = new Error('Cairn clone has uncommitted changes. Commit or stash them before updating.');
    const dirty = await hub.post('/api/actions/update-apply', { preview: true });
    assert.equal(dirty.status, 409);
    assert.match(dirty.json.error.message, /^Refused: Cairn clone has uncommitted changes/);
    state = Object.assign(new Error('Could not fetch the Cairn upstream (origin).'), { code: 'fetch-failed', hint: 'auth' });
    const failed = await hub.post('/api/actions/update-check', { fetch: true });
    assert.deepEqual([failed.status, failed.json.error.hint], [502, 'auth']);
    assert.equal(applies.length, 1);
  } finally {
    await hub.hub.close();
  }
});

test('packs from a repository: add, update and remove through the hub, preview first, refusals explained', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'cairn-hub-pack-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const dir = scaffoldPack({ id: 'river-tools', dir: join(folder, 'river-tools'), kinds: ['skills', 'agents'] }).path;
  const lockFile = join(w.home, 'packs.lock.json');
  const lockText = () => (existsSync(lockFile) ? readFileSync(lockFile, 'utf8') : '');
  const before = lockText();
  t.after(async () => { await s.post('/api/actions/pack-remove', { id: 'river-tools' }); });

  const bad = await s.post('/api/actions/pack-add', { preview: true });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error.message, /source is required/);
  assert.equal((await s.post('/api/actions/pack-add', { source: dir, sha256: 'nope', preview: true })).status, 400);
  assert.equal((await s.post('/api/actions/pack-add', { source: dir, extra: 1, preview: true })).status, 400);
  const folderRef = await s.post('/api/actions/pack-add', { source: dir, ref: 'v1', preview: true });
  assert.equal(folderRef.status, 400);
  assert.equal(folderRef.json.error.reason, 'ref-invalid');
  const ssh = await s.post('/api/actions/pack-add', { source: 'ssh://host/owner/pack.git', preview: true });
  assert.equal(ssh.status, 400, 'only https is read');

  const preview = await s.post('/api/actions/pack-add', { source: dir, preview: true });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.json.data.plan.added.id, 'river-tools');
  assert.equal(preview.json.data.plan.dryRun, true);
  assert.match(preview.json.data.command, /^cairn pack add /);
  assert.equal(lockText(), before, 'preview writes no pin');
  assert.equal(existsSync(join(w.home, 'packs', 'river-tools')), false, 'preview copies nothing');

  const wrongHash = await s.post('/api/actions/pack-add', { source: dir, sha256: '0'.repeat(64) });
  assert.equal(wrongHash.status, 422);
  assert.equal(wrongHash.json.error.reason, 'hash-mismatch');

  const added = await s.post('/api/actions/pack-add', { source: dir, sha256: preview.json.data.plan.added.sha256 });
  assert.equal(added.status, 200, added.text);
  assert.equal(added.json.data.result.enabled, false, 'an added pack starts off');
  assert.ok(existsSync(join(w.home, 'packs', 'river-tools', 'pack.json')));
  const listed = (await s.get('/api/install')).json.data.packs.available.find(({ name }) => name === 'river-tools');
  assert.equal(listed.origin, 'external');
  assert.equal(listed.source, 'home:packs/river-tools');
  assert.equal(listed.enabled, false);
  assert.ok(listed.contents.agents.length > 0 && listed.contents.skills.length > 0, 'an added pack shows its agents and skills before it is turned on');

  const again = await s.post('/api/actions/pack-add', { source: dir, preview: true });
  assert.equal(again.status, 409);
  assert.equal(again.json.error.reason, 'pack-exists');
  const update = await s.post('/api/actions/pack-update', { id: 'river-tools', preview: true });
  assert.equal(update.status, 400, 'a pack added from a folder is updated from the CLI with its folder');
  assert.equal((await s.post('/api/actions/pack-update', { id: 'Bad Id', preview: true })).status, 400);

  const enabled = await s.post('/api/actions/pack-enable', { name: 'river-tools', preview: true });
  assert.equal(enabled.status, 200, `an added pack can be turned on from the hub: ${enabled.text}`);

  const removePreview = await s.post('/api/actions/pack-remove', { id: 'river-tools', preview: true });
  assert.equal(removePreview.status, 200, removePreview.text);
  assert.ok(existsSync(join(w.home, 'packs', 'river-tools')), 'remove preview deletes nothing');
  const removed = await s.post('/api/actions/pack-remove', { id: 'river-tools' });
  assert.equal(removed.status, 200, removed.text);
  assert.equal(existsSync(join(w.home, 'packs', 'river-tools')), false);
  assert.equal((await s.post('/api/actions/pack-remove', { id: 'river-tools' })).status, 404);
});

test('pack-check: arguments checked, a preview writes nothing; the last check shows on the pack row', async (t) => {
  assert.equal((await s.post('/api/actions/pack-check', { id: 'Bad Id' })).status, 400);
  assert.equal((await s.post('/api/actions/pack-check', { extra: 1 })).status, 400);
  const preview = await s.post('/api/actions/pack-check', { preview: true });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.json.data.command, 'cairn pack outdated');
  assert.equal(existsSync(join(w.home, 'packs-updates.json')), false);
  // With no pack from a git repository, the check asks nothing and finds nothing.
  const none = await s.post('/api/actions/pack-check', {});
  assert.equal(none.status, 200, none.text);
  assert.deepEqual([none.json.data.result.available, none.json.data.result.packs], [0, []]);
  assert.equal((await s.post('/api/actions/pack-check', { id: 'river-tools' })).status, 404, 'a named pack must come from a git repository');

  // A check the CLI or the maintenance job saved is read by GET /api/install (no network).
  const lockFile = join(w.home, 'packs.lock.json');
  const cacheFile = join(w.home, 'packs-updates.json');
  const lockBefore = existsSync(lockFile) ? readFileSync(lockFile, 'utf8') : null;
  t.after(() => { rmSync(cacheFile, { force: true }); if (lockBefore === null) rmSync(lockFile, { force: true }); else writeFileSync(lockFile, lockBefore); });
  writeFileSync(cacheFile, JSON.stringify({ schema: 'cairn.pack-updates/1', checkedAt: '2026-12-11T20:00:00.000Z', available: 1, failed: 0,
    packs: [{ id: 'river-tools', update: true, track: 'version-tag', latest: { ref: 'v0.2.0', commit: 'b'.repeat(40) } }] }));
  const { packUpdateRows } = await import('../core/hub/packs-source.mjs');
  assert.deepEqual(packUpdateRows(w.home).get('river-tools'), { available: true, checkedAt: '2026-12-11T20:00:00.000Z', latestRef: 'v0.2.0', latestCommit: 'b'.repeat(40), track: 'version-tag' });
});

test('update from the hub under the Cairn app: checking asks the app through a request file, without fetching', async (t) => {
  const previous = process.env.CAIRN_DISTRIBUTION;
  process.env.CAIRN_DISTRIBUTION = 'desktop-app';
  t.after(() => { if (previous === undefined) delete process.env.CAIRN_DISTRIBUTION; else process.env.CAIRN_DISTRIBUTION = previous; });
  const checks = [];
  const hub = await startHub(w, { checkUpdate: (options) => { checks.push(options); return { current: '0.12.0', update: false, managed: 'desktop-app' }; } });
  const request = join(w.home, 'state', 'app-update-request.json');
  rmSync(request, { force: true });
  try {
    const asked = await hub.post('/api/actions/update-check', { fetch: true });
    assert.equal(asked.status, 200, asked.text);
    assert.equal(asked.json.data.result.requested, true);
    assert.equal(asked.json.data.result.current, '0.12.0');
    assert.match(asked.json.data.result.hint, /tray/);
    assert.ok(checks.every((options) => options.fetch === false), 'the hub never fetches for the app');
    assert.ok(existsSync(request), 'the app watches this file');
    assert.ok(Date.parse(JSON.parse(readFileSync(request, 'utf8')).requestedAt));
  } finally {
    rmSync(request, { force: true });
    await hub.hub.close();
  }
});

test('no outbound network: update-check never fetches, hub sources import no client APIs, sockets stay on loopback', async () => {
  const response = await s.post('/api/actions/update-check', {});
  assert.equal(response.status, 200, response.text);
  assert.equal(updateCalls.at(-1).fetch, false);
  assert.match(response.json.notes.join('\n'), /no network call/);
  const dir = (path) => readdirSync(fileURLToPath(new URL(path, import.meta.url))).filter((name) => name.endsWith('.mjs')).map((name) => fileURLToPath(new URL(`${path}${name}`, import.meta.url)));
  // The one allowed exception: the opt-in Copilot quota reader, pinned to api.github.com (test/usage-github-quota.test.mjs).
  const optIn = fileURLToPath(new URL('../core/usage/github-quota.mjs', import.meta.url));
  const sources = [...dir('../core/hub/'), ...dir('../core/usage/').filter((file) => file !== optIn), fileURLToPath(new URL('../cli/commands/hub.mjs', import.meta.url))];
  for (const file of sources) assert.deepEqual(networkFindings(readFileSync(file, 'utf8')), [], file);
  // The scan itself catches every form, including the ones the first version missed.
  for (const planted of [
    "import https from 'node:https';", "import * as http from 'node:http';", "import http from 'node:http';", "import { request } from 'node:http';",
    "const https = require('node:https');", "await import('node:net')", "fetch('https://example.com')",
    "execFile('curl', ['https://x'])", "spawn('powershell', ['Invoke-WebRequest', url])", "execFileSync('gh', ['api', 'user'])", "exec('wget https://x')",
  ]) assert.notDeepEqual(networkFindings(planted), [], planted);
  assert.deepEqual(networkFindings("import { createServer } from 'node:http';"), [], 'serving on loopback is allowed');
  assert.match(readFileSync(optIn, 'utf8'), /export const GITHUB_API_HOST = 'api\.github\.com';/);
  assert.ok(connections.length > 0, 'the stub saw the test client connections');
  assert.deepEqual([...new Set(connections)].filter((host) => !['127.0.0.1', 'localhost', 'pipe'].includes(host)), []);
});

test('replay, audit and baseline jobs run the core functions in a worker and save results the GETs read', async () => {
  const fixtures = fileURLToPath(new URL('./fixtures/transcripts/', import.meta.url));
  const hub = await startHub(w, { roots: { ...w.roots, copilot: join(fixtures, 'sessions') }, scenariosDir: join(fixtures, 'scenarios') });
  try {
    const ids = {};
    for (const [action, body] of [['replay', { since: '2026-01-01' }], ['audit', { days: 30 }], ['baseline', { split: new Date(Date.now() - 3 * DAY).toISOString().slice(0, 10) }]]) {
      const response = await hub.post(`/api/actions/${action}`, body);
      assert.equal(response.status, 202, `${action}: ${response.text}`);
      ids[action] = response.json.data.jobId;
    }
    for (const [action, id] of Object.entries(ids)) {
      const job = await waitJob(hub.get, id);
      assert.equal(job.status, 'done', `${action}: ${job.error}`);
      assert.ok(job.log.length > 0, `${action} logs`);
    }
    const quality = await hub.get('/api/quality');
    assert.ok(quality.json.data.replay.summary.scenarios > 0);
    assert.ok(quality.json.data.replay.scenarios.length > 0);
    assert.ok(quality.json.data.baseline.gates.g1.verdict);
    const overview = await hub.get('/api/overview');
    assert.equal(typeof overview.json.data.quality.replay.pass, 'number');
    assert.ok(overview.json.data.quality.gates.g1.status && overview.json.data.quality.gates.g2.status);
    const audit = await hub.get('/api/audit');
    assert.equal(audit.json.data.schema, 'cairn.audit/1');
    const text = JSON.stringify([quality.json, audit.json]);
    assert.equal(text.includes('PRIVATE-SENTINEL-MESSAGE') || text.includes('PRIVATE-ARG'), false, 'no message text reaches the API');
  } finally {
    await hub.hub.close();
  }
});

test('paths under the user profile are shown as ~ in API data', () => {
  const home = process.platform === 'win32' ? 'C:\\Users\\someone' : '/home/someone';
  const sample = { path: `${home}${process.platform === 'win32' ? '\\' : '/'}.cairn`, list: [`${home.replaceAll('\\', '/')}/x`], keep: 'C:\\Other' };
  assert.deepEqual(redactHome(sample, home), { path: `~${process.platform === 'win32' ? '\\' : '/'}.cairn`, list: ['~/x'], keep: 'C:\\Other' });
});

test('busy port: the hub says so and takes one of the next 5 ports', async () => {
  const blocker = net.createServer();
  await new Promise((resolvePromise) => blocker.listen(0, '127.0.0.1', resolvePromise));
  const busy = blocker.address().port;
  const hub = createHub({ home: w.home, vault: w.vault, roots: w.roots, ledgerPath: w.ledgerPath, uiDir: w.ui });
  const messages = [];
  try {
    const { port } = await hub.listen(busy, { onBusy: (value) => messages.push(value) });
    assert.ok(port > busy && port <= busy + 5, `port ${port}`);
    assert.equal(messages[0], busy);
  } finally {
    await hub.close();
    await new Promise((resolvePromise) => blocker.close(resolvePromise));
  }
});

test('cairn hub starts, prints the URL, serves and stops cleanly', async () => {
  const lines = [];
  const opened = [];
  let overview;
  const code = await runHub(['--no-open', '--port', '0', '--home', w.home, '--vault', w.vault], {
    log: (line) => lines.push(line),
    open: (url) => opened.push(url),
    roots: w.roots,
    ledgerPath: w.ledgerPath,
    uiDir: w.ui,
    waitForStop: async (hub) => { overview = await request(hub.address().port, { path: '/api/overview' }); },
  });
  assert.equal(code, 0);
  assert.equal(overview.status, 200);
  assert.match(lines[0], /^Cairn Hub on http:\/\/127\.0\.0\.1:\d+\/ /);
  assert.match(lines.at(-1), /stopped/);
  assert.deepEqual(opened, [], '--no-open opens nothing');
  assert.equal(await runHub(['--port', 'abc']), 1);
});

test('setup actions from the CLI: verify reads, uninstall one tool previews then backs up, doctor --fix and the support report', async (t) => {
  useExamplePacks(t);
  assert.equal((await s.post('/api/actions/install', {})).status, 200);
  const verify = await s.post('/api/actions/verify', { tool: 'copilot' });
  assert.equal(verify.status, 200, verify.text);
  assert.equal(verify.json.data.result.tools[0].id, 'copilot');
  assert.equal((await s.post('/api/actions/verify', { tool: 'nope' })).status, 400);
  assert.equal((await s.post('/api/actions/uninstall', {})).status, 400, 'uninstall needs one tool');

  const agents = join(w.root, '.copilot', 'agents');
  const preview = await s.post('/api/actions/uninstall', { tool: 'copilot', preview: true });
  assert.equal(preview.status, 200, preview.text);
  assert.ok(preview.json.data.plan.remove.length > 0, 'the preview lists the exact files');
  assert.ok(preview.json.data.plan.remove.every((item) => ['copilot', 'install'].includes(item.tool)), 'only the tool asked for, and the install state');
  assert.ok(readdirSync(agents).length > 0, 'preview removes nothing');
  const applied = await s.post('/api/actions/uninstall', { tool: 'copilot' });
  assert.equal(applied.status, 200, applied.text);
  assert.ok(applied.json.data.result.backup, 'a backup is taken first');
  assert.ok(!existsSync(agents) || readdirSync(agents).every((file) => !file.endsWith('.agent.md')), 'Cairn agents are gone');

  const fix = await s.post('/api/actions/doctor-fix', { preview: true });
  assert.equal(fix.status, 200, fix.text);
  assert.ok(Array.isArray(fix.json.data.plan.steps) && Array.isArray(fix.json.data.plan.manual));
  const ran = [];
  const hub = await startHub(w, { doctorFixRun: (node, args) => { ran.push(args.slice(1).join(' ')); return { status: 0, stdout: 'ok', stderr: '' }; } });
  try {
    // Apply runs as a job: the hub answers 202 at once and the jobs dock follows each step.
    const started = await hub.post('/api/actions/doctor-fix', {});
    assert.equal(started.status, 202, started.text);
    assert.equal(started.json.data.kind, 'doctor-fix');
    const job = await waitJob(hub.get, started.json.data.jobId);
    assert.equal(job.status, 'done', job.error);
    assert.equal(job.result.results.length, ran.length);
    assert.equal(typeof job.result.after.findings, 'number');
    assert.ok(job.log.some((line) => /Checking again/.test(line)), 'the job log says what it does');
    const health = await hub.get('/api/jobs');
    assert.ok(JSON.stringify(health.json).includes('doctor-fix'), 'the jobs list shows it');
  } finally { await hub.hub.close(); }

  const report = await s.post('/api/actions/support-report', { preview: true });
  assert.equal(report.status, 200, report.text);
  assert.ok(report.json.data.plan.contains.length > 0 && report.json.data.plan.never.length > 0);
  assert.equal(existsSync(join(w.home, 'support')), false, 'preview writes nothing');
  const written = await s.post('/api/actions/support-report', {});
  assert.equal(written.status, 200, written.text);
  assert.equal(readdirSync(join(w.home, 'support')).length, 1);
  assert.ok(written.json.data.result.bytes > 0);
});

test('reads that return what people wrote need the token: notes, search excerpts, session traces and messages', async () => {
  for (const path of ['/api/brain/note?path=x.md', '/api/brain/search?q=a', '/api/brain/search/all?q=a', '/api/agents/work/session?tool=kiro&id=x', '/api/agents/work/messages?tool=kiro&id=x']) {
    const response = await request(s.port, { path });
    assert.equal(response.status, 403, path);
    assert.equal(response.json.error.code, 'bad_token', path);
  }
  assert.equal((await request(s.port, { path: '/api/overview' })).status, 200, 'summaries stay open to the same-origin page');
});
