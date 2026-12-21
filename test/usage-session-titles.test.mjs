// Session names in Hub > Usage > Sessions: what each tool calls a session (core/usage/session-titles.mjs), read
// from the tool's own files on request and shown only in the Hub. Every fixture is built here with synthetic
// names and ids. The names carry a marker (NAME_MARK) and the messages another (MESSAGE_MARK): the privacy tests
// prove the first never reaches a ledger, report or summary and the second is never read.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { readFileWithStat } from '../core/fs/json.mjs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { withSessionTitles } from '../hub/ui/lib/model-usage.mjs';
import { loadNodeSqlite } from '../core/node-sqlite.mjs';
import { createHub } from '../core/hub/server.mjs';
import { summarizeSessions, usageView, weekView } from '../core/hub/usage.mjs';
import { readKiroCliSessions, readKiroSessions } from '../core/transcripts/kiro.mjs';
import { readClaudeSessions } from '../core/transcripts/claude-code.mjs';
import { agentsReport } from '../core/usage/agents-report.mjs';
import { collectUsage } from '../core/usage/collect.mjs';
import { appendLedger, readLedgerReport } from '../core/usage/ledger.mjs';
import { MAX_TITLE, cleanTitle, readSessionTitles } from '../core/usage/session-titles.mjs';

const NAME_MARK = 'Synthetic-name';
const MESSAGE_MARK = 'PRIVATE-MESSAGE-TEXT';
const AT = '2026-12-01T10:00:00.000Z';
const REPO = fileURLToPath(new URL('..', import.meta.url));

const line = (id, payload, ts = AT) => JSON.stringify({ id, timestamp: ts, payload });

function writeKiro(root, id, { title, agentMode = 'cairn-coordinator' }) {
  const directory = join(root, 'ws', id);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'session.json'), JSON.stringify({ id, title, agentMode, createdAt: AT, workspacePaths: ['/work/a'], modelId: 'model-a' }));
  writeFileSync(join(directory, 'messages.jsonl'), `${[
    line(`${id}-u`, { type: 'user', content: MESSAGE_MARK }),
    line(`${id}-t`, { type: 'turn_start', turnId: 't' }),
    line(`${id}-usage`, { type: 'usage_summary', credits: 2 }, '2026-12-01T10:30:00.000Z'),
  ].join('\n')}\n`);
}

function writeKiroCli(root, id, title) {
  mkdirSync(join(root, 'cli'), { recursive: true });
  writeFileSync(join(root, 'cli', `${id}.json`), JSON.stringify({
    session_id: id, title, created_at: AT, updated_at: AT,
    session_state: { agent_name: 'cairn-developer', goal: MESSAGE_MARK, conversation_metadata: { user_turn_metadatas: [{ end_timestamp: AT, input_token_count: 1, output_token_count: 1, metering_usage: [{ value: 1.5 }] }] } },
  }));
}

function writeCrewChat(crewRoot, key, sid, header) {
  mkdirSync(join(crewRoot, 'sessions'), { recursive: true });
  const mapFile = join(crewRoot, 'session_map.json');
  let map = {};
  try { map = JSON.parse(readFileSync(mapFile, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  map[key] = { sid, provider: 'kiro' };
  writeFileSync(mapFile, JSON.stringify(map));
  writeFileSync(join(crewRoot, 'sessions', `${key.replace(':', '_')}.jsonl`), `${[
    JSON.stringify({ _type: 'metadata', title_origin: 'auto', ...header }),
    JSON.stringify({ _type: 'message', role: 'user', text: MESSAGE_MARK }),
  ].join('\n')}\n`);
}

const yamlString = (value) => JSON.stringify(value);
function writeCopilot(root, id, { name, userNamed = false, client = 'github/autopilot' }) {
  mkdirSync(join(root, id), { recursive: true });
  writeFileSync(join(root, id, 'workspace.yaml'), [
    `id: ${id}`, `cwd: /work/a`, `client_name: ${client}`, name === undefined ? null : `name: ${name}`, `user_named: ${userNamed}`,
    'summary_count: 0', `created_at: ${AT}`, `updated_at: ${AT}`,
  ].filter((entry) => entry !== null).join('\n'));
}

const claudeReply = (session, n) => JSON.stringify({
  type: 'assistant', sessionId: session, timestamp: `2026-12-01T10:0${n}:00Z`, requestId: `r${n}`, uuid: `u${n}`,
  message: { id: `m${n}`, model: 'claude-sonnet-5-5', role: 'assistant', content: [{ type: 'text', text: MESSAGE_MARK }], usage: { input_tokens: 4, cache_creation_input_tokens: 10, cache_read_input_tokens: 20, output_tokens: 5 } },
});
function writeClaude(root, session, records = []) {
  const project = join(root, '-work-repo');
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, `${session}.jsonl`), `${[
    JSON.stringify({ type: 'user', sessionId: session, timestamp: AT, message: { role: 'user', content: MESSAGE_MARK } }),
    claudeReply(session, 1),
    ...records.map((record) => JSON.stringify({ sessionId: session, ...record })),
    claudeReply(session, 2),
  ].join('\n')}\n`);
}

function sqliteAvailable() {
  try { loadNodeSqlite(); return true; } catch { return false; }
}
function writeStore(path, summaries) {
  const { DatabaseSync } = loadNodeSqlite();
  const database = new DatabaseSync(path);
  database.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, repository TEXT, host_type TEXT, branch TEXT, summary TEXT, created_at TEXT, updated_at TEXT)');
  const insert = database.prepare('INSERT INTO sessions (id, summary) VALUES (?, ?)');
  for (const [id, summary] of Object.entries(summaries)) insert.run(id, summary);
  database.close();
}

// One install: Kiro (IDE, CLI, Crew chat), Copilot, Claude Code, each with named, unnamed and junk-named sessions.
function world(t) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-session-titles-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const kiro = join(root, 'kiro', 'sessions');
  const crew = join(root, 'kiro', 'crew');
  const copilot = join(root, 'copilot', 'session-state');
  const claudeCode = join(root, 'claude', 'projects');
  mkdirSync(copilot, { recursive: true });
  writeKiro(kiro, 'sess_ide_named', { title: `${NAME_MARK} ide` });
  writeKiro(kiro, 'sess_ide_new', { title: 'New Session' });
  writeKiro(kiro, 'sess_ide_hook', { title: '[Hook context]', agentMode: 'cairn-developer' });
  writeKiro(kiro, 'sess_ide_injected', { title: '[SESSION CONTEXT -- background reference only, not a task' });
  writeKiro(kiro, 'sess_crew_named', { title: '[Hook context]' });
  writeKiro(kiro, 'sess_crew_low', { title: 'New Session' });
  writeKiro(kiro, 'sess_crew_low_ide', { title: `${NAME_MARK} ide fallback` });
  writeCrewChat(crew, 'dashboard:chat-1-100', 'sess_crew_named', { title: `${NAME_MARK} crew chat` });
  writeCrewChat(crew, 'dashboard:chat-2-200', 'sess_crew_low', { title: 'Hi', title_low_signal: true });
  writeCrewChat(crew, 'dashboard:chat-3-300', 'sess_crew_low_ide', { title: 'Hi', title_low_signal: true });
  writeKiroCli(kiro, 'cli-named-0000', `${NAME_MARK} cli`);
  writeKiroCli(kiro, 'cli-empty-0000', '');

  writeCopilot(copilot, 'cop-user-named', { name: yamlString(`${NAME_MARK} renamed "quoted"`), userNamed: true });
  writeCopilot(copilot, 'cop-auto-short', { name: yamlString(`${NAME_MARK} auto`) });
  writeCopilot(copilot, 'cop-auto-long', { name: yamlString(`${NAME_MARK} ${'a prompt that goes on '.repeat(8)}`) });
  writeCopilot(copilot, 'cop-user-long', { name: yamlString(`${NAME_MARK} ${'x'.repeat(120)}`), userNamed: true });
  writeCopilot(copilot, 'cop-multiline', { name: yamlString(`${NAME_MARK} first\nsecond`) });
  writeCopilot(copilot, 'cop-unnamed', {});
  writeCopilot(copilot, 'cop-store-only', {});
  writeCopilot(copilot, 'cop-store-long', {});
  if (sqliteAvailable()) writeStore(join(root, 'copilot', 'session-store.db'), { 'cop-store-only': `${NAME_MARK} summary`, 'cop-store-long': `${NAME_MARK} ${'z'.repeat(150)}`, 'cop-unnamed': '' });

  writeClaude(claudeCode, 'cc-custom', [
    { type: 'ai-title', aiTitle: `${NAME_MARK} generated` },
    { type: 'custom-title', customTitle: `${NAME_MARK} renamed` },
  ]);
  writeClaude(claudeCode, 'cc-ai', [{ type: 'ai-title', aiTitle: `${NAME_MARK} old` }, { type: 'ai-title', aiTitle: `${NAME_MARK} newest` }]);
  writeClaude(claudeCode, 'cc-summary', [{ type: 'summary', summary: `${NAME_MARK} legacy`, leafUuid: 'x' }]);
  writeClaude(claudeCode, 'cc-none');
  return { root, roots: { kiro, kiroCrew: crew, copilot, claudeCode }, kiro, crew, copilot, claudeCode };
}

const ask = (harness, ...ids) => ids.map((id) => ({ harness, id }));

test('cleanTitle keeps a real name and drops placeholders, injected context, prompt-like text and secrets', () => {
  assert.equal(cleanTitle('Plan the release'), 'Plan the release');
  assert.equal(cleanTitle('  Plan   the\trelease  '), 'Plan the release');
  assert.equal(cleanTitle('[WIP] Plan the release'), '[WIP] Plan the release', 'a bracket tag before text is a name');
  for (const junk of ['', '   ', 'New Session', 'new chat', 'Untitled', 'Default chat', '[Hook context]', '[SESSION CONTEXT -- background', '<command-name>x</command-name>', 'first\nsecond', 'x'.repeat(201)]) {
    assert.equal(cleanTitle(junk), null, JSON.stringify(junk));
  }
  assert.equal(cleanTitle(null), null);
  assert.equal(cleanTitle(42), null);
  const long = cleanTitle('word '.repeat(30).trim());
  assert.equal(Array.from(long).length, MAX_TITLE);
  assert.ok(long.endsWith('…'));
  assert.equal(cleanTitle('x'.repeat(100), { auto: true }), null, 'a derived name over the limit looks like a prompt, not a name');
  assert.equal(cleanTitle('x'.repeat(100)).length, MAX_TITLE, 'a name the person chose is cut instead');
  const secret = ['gh', 'p_', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('');
  assert.ok(!cleanTitle(`deploy with ${secret}`).includes(secret), 'a secret in a name is masked');
});

test('Kiro: the Crew chat name wins, then the IDE title, then the CLI file; placeholders and injected context are dropped', (t) => {
  const w = world(t);
  const { titles, counts } = readSessionTitles({
    roots: w.roots,
    sessions: ask('kiro', 'sess_ide_named', 'sess_ide_new', 'sess_ide_hook', 'sess_ide_injected', 'sess_crew_named', 'sess_crew_low', 'sess_crew_low_ide', 'cli-named-0000', 'cli-empty-0000', 'sess_gone'),
  });
  assert.deepEqual(titles, {
    'kiro:sess_ide_named': `${NAME_MARK} ide`,
    'kiro:sess_crew_named': `${NAME_MARK} crew chat`,
    'kiro:sess_crew_low_ide': `${NAME_MARK} ide fallback`,
    'kiro:cli-named-0000': `${NAME_MARK} cli`,
  });
  assert.deepEqual(counts, { requested: 10, named: 4, noName: 2, skipped: 4, unsupported: 0, invalid: 0 });
});

test('Kiro: the Crew folder defaults to the sibling of the sessions folder', (t) => {
  const w = world(t);
  const { titles } = readSessionTitles({ roots: { kiro: w.kiro }, sessions: ask('kiro', 'sess_crew_named') });
  assert.equal(titles['kiro:sess_crew_named'], `${NAME_MARK} crew chat`);
});

test('Copilot: a name the person chose, a short derived name, a store summary; prompt-like text is dropped', { skip: !sqliteAvailable() && 'node:sqlite is not available' }, (t) => {
  const w = world(t);
  const { titles, counts, notes } = readSessionTitles({
    roots: w.roots,
    sessions: ask('copilot', 'cop-user-named', 'cop-auto-short', 'cop-auto-long', 'cop-user-long', 'cop-multiline', 'cop-unnamed', 'cop-store-only', 'cop-store-long', 'cop-nothing'),
  });
  assert.equal(titles['copilot:cop-user-named'], `${NAME_MARK} renamed "quoted"`);
  assert.equal(titles['copilot:cop-auto-short'], `${NAME_MARK} auto`);
  assert.equal(titles['copilot:cop-user-long'].length, MAX_TITLE, 'a chosen name is cut, not dropped');
  assert.equal(titles['copilot:cop-store-only'], `${NAME_MARK} summary`);
  for (const id of ['cop-auto-long', 'cop-multiline', 'cop-unnamed', 'cop-store-long', 'cop-nothing']) assert.equal(titles[`copilot:${id}`], undefined, id);
  assert.deepEqual(counts, { requested: 9, named: 4, noName: 2, skipped: 3, unsupported: 0, invalid: 0 });
  assert.ok(notes.some((note) => /2 sessions have no name/.test(note)) && notes.some((note) => /3 names left out/.test(note)), notes.join(' | '));
});

test('Copilot without session-store.db still reads workspace.yaml, and a store without a summary column is skipped quietly', (t) => {
  const w = world(t);
  rmSync(join(w.root, 'copilot', 'session-store.db'), { force: true });
  const { titles } = readSessionTitles({ roots: w.roots, sessions: ask('copilot', 'cop-user-named', 'cop-store-only') });
  assert.deepEqual(Object.keys(titles), ['copilot:cop-user-named']);
});

test('Claude Code: a renamed session beats a generated title; the newest record of a kind wins; message text is not returned', (t) => {
  const w = world(t);
  const { titles, counts } = readSessionTitles({ roots: w.roots, sessions: ask('claude-code', 'cc-custom', 'cc-ai', 'cc-summary', 'cc-none', 'cc-absent') });
  assert.deepEqual(titles, {
    'claude-code:cc-custom': `${NAME_MARK} renamed`,
    'claude-code:cc-ai': `${NAME_MARK} newest`,
    'claude-code:cc-summary': `${NAME_MARK} legacy`,
  });
  assert.equal(counts.noName, 2);
  assert.ok(!JSON.stringify(titles).includes(MESSAGE_MARK));
});

test('every requested session is accounted for: unsupported tools and unsafe ids are counted, never read', (t) => {
  const w = world(t);
  const result = readSessionTitles({
    roots: w.roots,
    sessions: [...ask('kiro', 'sess_ide_named', '../escape', 'a/b'), { harness: 'vscode', id: 'x' }, { harness: 'kiro', id: 'sess_ide_named' }],
  });
  const { counts } = result;
  assert.equal(counts.requested, 4, 'a repeated session counts once');
  assert.equal(counts.requested, counts.named + counts.noName + counts.skipped + counts.unsupported + counts.invalid);
  assert.equal(counts.invalid, 2);
  assert.equal(counts.unsupported, 1);
  assert.ok(result.notes.some((note) => /not a plain session id/.test(note)));
  assert.ok(result.notes.every((note) => !note.includes(NAME_MARK)), 'notes describe counts, never a name');
  assert.equal(readSessionTitles({ roots: {}, sessions: [] }).counts.requested, 0);
  assert.deepEqual(readSessionTitles({ roots: { kiro: join(w.root, 'missing') }, sessions: ask('kiro', 'sess_ide_named') }).titles, {});
});

// ---- Privacy: a name is for the Hub screen only ----

test('privacy: no name reaches the ledger, the session summary, the usage views or `cairn usage agents --explain`', (t) => {
  const w = world(t);
  const ledgerPath = join(w.root, 'ledger.jsonl');
  const since = new Date('2026-11-01T00:00:00Z');
  collectUsage({ copilotRoot: null, kiroRoot: w.kiro, claudeRoot: w.claudeCode, ledgerPath, since });
  appendLedger(ledgerPath, [{ tool: 'copilot', session_id: 'cop-user-named', ts: AT, model: 'model-a', input_tokens: 1, output_tokens: 1, cached: 0, cost_native: 1e9, unit: 'nano_aiu' }]);
  const ledger = readLedgerReport(ledgerPath);
  assert.ok(ledger.rows.length >= 4, 'the fixture produced ledger rows');
  assert.ok(!readFileSync(ledgerPath, 'utf8').includes(NAME_MARK), 'ledger file');

  const kiro = readKiroSessions({ root: w.kiro, since });
  const cli = readKiroCliSessions({ root: w.kiro, since });
  const claude = readClaudeSessions({ root: w.claudeCode, since });
  const summary = summarizeSessions([...kiro.sessions, ...cli.sessions, ...claude.sessions], new Date('2026-12-02T00:00:00Z'), 90);
  assert.ok(Object.keys(summary.sessions).length > 0);
  assert.ok(!JSON.stringify(summary).includes(NAME_MARK), 'hub/sessions.json content');

  const now = new Date('2026-12-02T00:00:00Z');
  assert.ok(!JSON.stringify(usageView({ ledger, days: 30, now, summary })).includes(NAME_MARK), 'GET /api/usage data');
  assert.ok(!JSON.stringify(weekView({ ledger, now, summary })).includes(NAME_MARK), 'overview usage block');

  for (const explain of [false, true]) {
    const report = agentsReport({ roots: { kiro: w.kiro, copilot: w.copilot, claudeCode: w.claudeCode }, since, now, explain });
    assert.ok(!JSON.stringify(report).includes(NAME_MARK), `agents report (explain: ${explain})`);
    assert.ok(!JSON.stringify(report).includes(MESSAGE_MARK), `agents report keeps no message text (explain: ${explain})`);
  }
});

function sourceFiles(directory, out = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (['node_modules', '.git', 'docs-site', 'test'].includes(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) sourceFiles(path, out);
    else if (/\.(mjs|js|cjs)$/.test(entry.name)) out.push(path);
  }
  return out;
}

test('privacy: only the Hub server code imports the session-name reader', () => {
  const allowed = new Set(['core/hub/data.mjs', 'core/hub/job-worker.mjs', 'core/usage/session-titles.mjs']);
  const importers = [];
  for (const file of sourceFiles(REPO)) {
    const { text } = readFileWithStat(file, { maxBytes: 2_000_000 });
    if (text !== null && /session-titles\.mjs|readSessionTitles/.test(text)) importers.push(relative(REPO, file).split(sep).join('/'));
  }
  const stray = importers.filter((file) => !allowed.has(file));
  assert.deepEqual(stray, [], 'a ledger, report, export, audit or eval module must not read session names');
  assert.deepEqual([...importers].sort(), [...allowed].sort());
});

let hubToken = '';
function get(port, path, { token = true } = {}) {
  return new Promise((resolvePromise, reject) => {
    const headers = { host: `127.0.0.1:${port}`, ...(token ? { 'x-cairn-token': hubToken } : {}) };
    httpRequest({ host: '127.0.0.1', port, path, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const body = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(body); } catch { /* not json */ } resolvePromise({ status: res.statusCode, json, body }); });
    }).on('error', reject).end();
  });
}

test('GET /api/usage/session-titles needs the token; GET /api/usage never carries a name', async (t) => {
  const w = world(t);
  const home = join(w.root, 'home');
  const ui = join(w.root, 'ui');
  mkdirSync(home, { recursive: true });
  mkdirSync(ui, { recursive: true });
  writeFileSync(join(ui, 'index.html'), '<!doctype html><title>UI</title>');
  const ledgerPath = join(w.root, 'ledger.jsonl');
  const recent = new Date(Date.now() - 3600_000).toISOString();
  appendLedger(ledgerPath, [
    { tool: 'kiro', session_id: 'sess_ide_named', ts: recent, model: 'm', input_tokens: 1, output_tokens: 1, cached: 0, cost_native: 2, unit: 'credit' },
    { tool: 'kiro', session_id: 'sess_ide_new', ts: recent, model: 'm', input_tokens: 1, output_tokens: 1, cached: 0, cost_native: 1, unit: 'credit' },
    { tool: 'claude-code', session_id: 'cc-custom', ts: recent, model: 'm', input_tokens: 1, output_tokens: 1, cached: 0, cost_native: 9, unit: 'token' },
    { tool: 'copilot', session_id: 'cop-user-named', ts: recent, model: 'm', input_tokens: 1, output_tokens: 1, cached: 0, cost_native: 1e9, unit: 'nano_aiu' },
  ]);
  const hub = createHub({ home, vault: null, ledgerPath, roots: w.roots, uiDir: ui });
  hubToken = hub.token;
  const { port } = await hub.listen(0);
  try {
    const refused = await get(port, '/api/usage/session-titles?days=7', { token: false });
    assert.equal(refused.status, 403, refused.body);
    assert.ok(!refused.body.includes(NAME_MARK));

    const ok = await get(port, '/api/usage/session-titles?days=7');
    assert.equal(ok.status, 200, ok.body);
    assert.deepEqual(ok.json.data.titles, {
      'kiro:sess_ide_named': `${NAME_MARK} ide`,
      'claude-code:cc-custom': `${NAME_MARK} renamed`,
      'copilot:cop-user-named': `${NAME_MARK} renamed "quoted"`,
    });
    assert.equal(ok.json.data.counts.requested, 4);
    assert.deepEqual(ok.json.data.counts, { requested: 4, named: 3, noName: 0, skipped: 1, unsupported: 0, invalid: 0 });
    assert.ok(ok.json.notes.some((note) => /1 name left out/.test(note)), ok.json.notes.join(' | '));
    assert.equal((await get(port, '/api/usage/session-titles?days=1')).status, 400, 'the same range rules as /api/usage');

    for (const path of ['/api/usage?days=7', '/api/overview', '/api/agents/work?days=7']) {
      const open = await get(port, path, { token: false });
      assert.ok(!open.body.includes(NAME_MARK), `${path} without a token carries no name`);
      const withToken = await get(port, path);
      assert.ok(!withToken.body.includes(NAME_MARK), `${path} carries no name`);
    }
  } finally {
    await hub.close();
  }
});

test('UI model: a name is attached by tool and id; a session without one keeps its display', () => {
  const sessions = [{ harness: 'kiro', id: 'a', title: null }, { harness: 'copilot', id: 'b', title: null }, { harness: 'copilot', id: 'c', title: null }];
  const named = withSessionTitles(sessions, { 'kiro:a': 'First', 'copilot:b': '  ', 'copilot:other': 'Elsewhere' });
  assert.equal(named[0].title, 'First');
  assert.equal(named[1].title, null, 'a blank name is not shown');
  assert.equal(named[2].title, null);
  assert.equal(sessions[0].title, null, 'the input is not changed');
  assert.equal(withSessionTitles(sessions, null), sessions);
  assert.equal(withSessionTitles(sessions, undefined), sessions);
});
