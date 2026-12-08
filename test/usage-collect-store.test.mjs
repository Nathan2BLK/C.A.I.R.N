import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { collectUsage, legacyCallKey } from '../core/usage/collect.mjs';
import { readSessionStore } from '../core/usage/copilot-store.mjs';
import { readLedger, removeLedgerRows, usageKey } from '../core/usage/ledger.mjs';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const NANO = 1e9;

function write(path, text) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
}

function session(root, id, client, records = []) {
  write(join(root, id, 'workspace.yaml'), `id: ${id}\nsummary: PRIVATE-SUMMARY\n${client ? `client_name: ${client}\n` : ''}`);
  write(join(root, id, 'events.jsonl'), records.map(({ ts, model, nano }) => JSON.stringify({
    type: 'session.usage_record', timestamp: ts, data: { usage: { model, copilotUsage: { totalNanoAiu: nano } } },
  })).join('\n'));
}

// A Copilot home: session-store.db with calls for A (app), B (VS Code, forked from A), C (CLI);
// D and E exist only in session-state (not in the store) and E replays D's history.
function world() {
  const root = mkdtempSync(join(tmpdir(), 'cairn-collect-store-'));
  const copilot = join(root, '.copilot');
  const sessions = join(copilot, 'session-state');
  mkdirSync(sessions, { recursive: true });
  const store = new DatabaseSync(join(copilot, 'session-store.db'));
  store.exec(`CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY, session_id TEXT, turn_index INTEGER, model TEXT, input_tokens INTEGER,
    output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, total_nano_aiu INTEGER, initiator TEXT, created_at TEXT)`);
  store.exec('CREATE TABLE turns (id INTEGER, session_id TEXT, user_message TEXT, assistant_response TEXT)');
  store.exec("INSERT INTO turns VALUES (1, 'A', 'PRIVATE-PROMPT', 'PRIVATE-ANSWER')");
  const insert = store.prepare('INSERT INTO assistant_usage_events (session_id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, total_nano_aiu, initiator, created_at) VALUES (?, ?, 10, 5, 2, 1, ?, ?, ?)');
  const calls = [
    ['A', 'model-x', 2.41521 * NANO, 'user', '2026-12-08T10:00:00.000Z'],
    ['A', 'model-x', 0.5 * NANO, 'sub-agent', '2026-12-08T10:01:00.000Z'],
    ['B', 'model-y', 1.24905 * NANO, 'user', '2026-12-08T12:05:00.000Z'],
    ['B', 'model-y', 0.08894 * NANO, 'agent', '2026-12-08T12:05:30.000Z'],
    ['C', 'model-z', 4.5785 * NANO, 'user', '2026-12-08T12:20:00.000Z'],
  ];
  for (const call of calls) insert.run(...call);
  store.close();
  session(sessions, 'A', 'github/autopilot', [{ ts: '2026-12-08T10:00:00.050Z', model: 'model-x', nano: 2.41521 * NANO }]);
  // B was forked from A: its events.jsonl replays A's call, then has a call the store missed before
  // its own first store call, then its own calls (lagging values).
  session(sessions, 'B', 'vscode-agent-host', [
    { ts: '2026-12-08T10:00:00.050Z', model: 'model-x', nano: 2.41521 * NANO },
    { ts: '2026-12-08T11:00:00.000Z', model: 'model-old', nano: 3 * NANO },
    { ts: '2026-12-08T12:05:00.010Z', model: 'model-y', nano: 1.2 * NANO },
  ]);
  write(join(sessions, 'C', 'workspace.yaml'), 'id: C\nlast_client_name: github/cli\n');
  session(sessions, 'D', 'github/autopilot', [{ ts: '2026-11-01T09:00:00.000Z', model: 'model-old', nano: 7 * NANO }]);
  session(sessions, 'E', 'github/autopilot', [
    { ts: '2026-11-01T09:00:00.000Z', model: 'model-old', nano: 7 * NANO },
    { ts: '2026-11-02T09:00:00.000Z', model: 'model-old', nano: 1 * NANO },
  ]);
  const ledgerPath = join(root, 'usage', 'ledger.jsonl');
  return { root, sessions, store: join(copilot, 'session-store.db'), ledgerPath, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const copilotTotal = (rows, filter = () => true) => rows.filter((row) => row.tool === 'copilot' && filter(row)).reduce((sum, row) => sum + row.cost_native, 0);

test('session-store.db rows carry the call, initiator, model and surface, and no content', (t) => {
  const w = world();
  t.after(w.cleanup);
  const { rows, sessions } = readSessionStore({ path: w.store, sessionStateRoot: w.sessions });
  assert.equal(rows.length, 5);
  assert.deepEqual([...new Set(rows.map((row) => `${row.session_id}:${row.surface}`))], ['A:copilot-app', 'B:vscode', 'C:copilot-cli']);
  assert.deepEqual(rows.filter((row) => row.session_id === 'B').map((row) => row.initiator), ['user', 'agent']);
  assert.equal(rows[0].cached, 3);
  assert.equal(rows[0].source, 'session-store');
  assert.equal(sessions.get('A').first, '2026-12-08T10:00:00.000Z');
  assert.equal(JSON.stringify(rows).includes('PRIVATE'), false);
});

test('collect uses session-store.db first, events.jsonl only as fallback, and never counts a call twice', (t) => {
  const w = world();
  t.after(w.cleanup);
  const first = collectUsage({ copilotRoot: w.sessions, kiroRoot: null, ledgerPath: w.ledgerPath, now: new Date('2026-12-08T13:00:00Z') });
  const rows = readLedger(w.ledgerPath);
  const { sessions } = readSessionStore({ path: w.store, sessionStateRoot: w.sessions });

  // Guardrail: for every session the store covers, the store rows in the ledger equal the store sum.
  for (const [id, entry] of sessions) {
    assert.equal(copilotTotal(rows, (row) => row.session_id === id && row.source === 'session-store'), entry.nano, `store total of ${id}`);
  }
  // B keeps only the call the store never recorded (before B's first store call, no store copy);
  // its replay of A's call and its lagging events.jsonl call are not counted.
  const legacyB = rows.filter((row) => row.session_id === 'B' && row.source !== 'session-store');
  assert.deepEqual(legacyB.map((row) => row.model), ['model-old']);
  // D and E: the replayed call counts once (kept on the smallest session id), E's own call once.
  assert.equal(copilotTotal(rows, (row) => ['D', 'E'].includes(row.session_id)), 8 * NANO);
  assert.equal(new Set(rows.filter((row) => row.tool === 'copilot').map(legacyCallKey)).size, rows.filter((row) => row.tool === 'copilot').length);
  const expected = [...sessions.values()].reduce((sum, entry) => sum + entry.nano, 0) + 3 * NANO + 8 * NANO;
  assert.equal(copilotTotal(rows), expected);
  assert.equal(first.sources.sessionStore.sessions, 3);
  assert.equal(first.sources.eventsFallback.sessions, 2);
  assert.ok(first.notes.some((note) => /2 Copilot session\(s\) read from events\.jsonl/.test(note)));
  assert.ok(first.notes.some((note) => /predate the store's first call/.test(note)));
  assert.ok(first.notes.some((note) => /copies of calls a forked or resumed session replays/.test(note)));

  const again = collectUsage({ copilotRoot: w.sessions, kiroRoot: null, ledgerPath: w.ledgerPath });
  assert.equal(again.added, 0, 'idempotent');
  assert.equal(again.migration.removed, 0);
  assert.equal(copilotTotal(readLedger(w.ledgerPath)), expected);
});

test('migration removes earlier events.jsonl rows the store replaces, keeps a backup, and totals equal the store', (t) => {
  const w = world();
  t.after(w.cleanup);
  // A ledger written by the earlier collector: every events.jsonl row of every session, fork copies included.
  const legacy = [
    ['A', '2026-12-08T10:00:00.050Z', 'model-x', 2.41521 * NANO],
    ['B', '2026-12-08T10:00:00.050Z', 'model-x', 2.41521 * NANO],
    ['B', '2026-12-08T11:00:00.000Z', 'model-old', 3 * NANO],
    ['B', '2026-12-08T12:05:00.010Z', 'model-y', 1.2 * NANO],
    ['D', '2026-11-01T09:00:00.000Z', 'model-old', 7 * NANO],
    ['E', '2026-11-01T09:00:00.000Z', 'model-old', 7 * NANO],
    ['E', '2026-11-02T09:00:00.000Z', 'model-old', 1 * NANO],
  ].map(([session_id, ts, model, cost]) => ({ tool: 'copilot', session_id, ts, model, input_tokens: 0, output_tokens: 0, cached: 0, cost_native: cost, unit: 'nano_aiu' }));
  const kiro = { tool: 'kiro', session_id: 'k1', ts: '2026-12-08T11:59:14.000Z', model: 'claude-haiku-4.5', input_tokens: 0, output_tokens: 0, cached: 0, cost_native: 0.021549, unit: 'credit' };
  write(w.ledgerPath, `${[...legacy, kiro].map((row) => JSON.stringify(row)).join('\n')}\nnot json\n`);
  assert.equal(copilotTotal(readLedger(w.ledgerPath)), 24_030_420_000, 'the earlier ledger double counts the fork copies');

  const result = collectUsage({ copilotRoot: w.sessions, kiroRoot: null, ledgerPath: w.ledgerPath, now: new Date('2026-12-08T13:00:00Z') });
  assert.equal(result.migration.removed, 4, 'A and B rows the store replaces, B and E fork copies');
  assert.deepEqual(result.migration.byReason, { store: { rows: 2, aiu: 4.83 }, afterStore: { rows: 1, aiu: 1.2 }, copy: { rows: 1, aiu: 7 } });
  assert.ok(result.notes.some((note) => /1 later than the store's first call of their session with no matching store call \(the store counts those calls itself\) \(1\.2 AIU\)/.test(note)), result.notes.join('\n'));
  assert.ok(existsSync(result.migration.backup));
  assert.ok(readdirSync(join(w.root, 'usage')).some((name) => name.startsWith('ledger.jsonl.bak-')));
  const rows = readLedger(w.ledgerPath);
  const storeSum = [...readSessionStore({ path: w.store }).sessions.values()].reduce((sum, entry) => sum + entry.nano, 0);
  assert.equal(copilotTotal(rows, (row) => row.source === 'session-store'), storeSum);
  assert.equal(copilotTotal(rows), storeSum + 3 * NANO + 8 * NANO);
  assert.equal(rows.filter((row) => row.tool === 'kiro').length, 1, 'Kiro rows are untouched');
  assert.equal(new Set(rows.map(usageKey)).size, rows.length);
});

test('without session-store.db, Copilot usage comes from events.jsonl and the note says why', (t) => {
  const w = world();
  t.after(w.cleanup);
  rmSync(w.store);
  const result = collectUsage({ copilotRoot: w.sessions, kiroRoot: null, ledgerPath: w.ledgerPath });
  assert.ok(result.notes.some((note) => /session-store\.db is missing/.test(note)));
  assert.equal(result.sources.sessionStore.exists, false);
  // Fork copies still count once: A's call (replayed in B) and D's call (replayed in E).
  assert.equal(copilotTotal(readLedger(w.ledgerPath)), 2_415_210_000 + 3_000_000_000 + 1_200_000_000 + 7_000_000_000 + 1_000_000_000);
});

test('a call replayed by a fork is attributed to the session created first (the parent), not the smallest id', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-collect-fork-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sessions = join(root, '.copilot', 'session-state');
  const call = { ts: '2026-11-01T09:00:00.000Z', model: 'model-old', nano: 7 * NANO };
  // The parent has the larger id; the fork (smaller id) was created a day later and replays the call.
  session(sessions, 'zz-parent', 'github/autopilot', [call]);
  write(join(sessions, 'zz-parent', 'workspace.yaml'), 'id: zz-parent\nclient_name: github/autopilot\ncreated_at: 2026-11-01T08:59:00.000Z\n');
  session(sessions, 'aa-fork', 'github/autopilot', [call, { ts: '2026-11-02T10:00:00.000Z', model: 'model-old', nano: 1 * NANO }]);
  write(join(sessions, 'aa-fork', 'workspace.yaml'), 'id: aa-fork\nclient_name: github/autopilot\ncreated_at: 2026-11-02T09:59:00.000Z\n');
  const ledgerPath = join(root, 'ledger.jsonl');
  // An earlier ledger that kept both copies is migrated to the same owner.
  write(ledgerPath, `${['aa-fork', 'zz-parent'].map((id) => JSON.stringify({ tool: 'copilot', session_id: id, ts: call.ts, model: call.model, input_tokens: 0, output_tokens: 0, cached: 0, cost_native: call.nano, unit: 'nano_aiu' })).join('\n')}\n`);
  const result = collectUsage({ copilotRoot: sessions, kiroRoot: null, ledgerPath });
  const rows = readLedger(ledgerPath);
  assert.deepEqual(rows.filter((row) => row.ts === call.ts).map((row) => row.session_id), ['zz-parent']);
  assert.equal(copilotTotal(rows), 8 * NANO);
  assert.equal(copilotTotal(rows, (row) => row.session_id === 'aa-fork'), 1 * NANO, 'the fork keeps only its own call');
  assert.equal(result.migration.removed, 1);
  assert.equal(collectUsage({ copilotRoot: sessions, kiroRoot: null, ledgerPath }).added, 0, 'stable on the next collect');
});

for (const [name, breakStore] of [
  ['deleted', (w) => rmSync(w.store)],
  ['unreadable', (w) => writeFileSync(w.store, 'not a database')],
  ['an older schema', (w) => { rmSync(w.store); const db = new DatabaseSync(w.store); db.exec('CREATE TABLE assistant_usage_events (id INTEGER, session_id TEXT, model TEXT)'); db.close(); }],
]) {
  test(`a store that is ${name} after a collect does not bring its sessions back from events.jsonl`, (t) => {
    const w = world();
    t.after(w.cleanup);
    collectUsage({ copilotRoot: w.sessions, kiroRoot: null, ledgerPath: w.ledgerPath });
    const before = copilotTotal(readLedger(w.ledgerPath));
    breakStore(w);
    const again = collectUsage({ copilotRoot: w.sessions, kiroRoot: null, ledgerPath: w.ledgerPath });
    assert.equal(copilotTotal(readLedger(w.ledgerPath)), before, 'the total does not move');
    assert.equal(again.added, 0);
    assert.equal(again.migration.removed, 0);
    assert.equal(again.sources.sessionStore.coveredFromLedger, 3);
    assert.ok(again.notes.some((note) => /already collected from session-store\.db keep their rows/.test(note)), again.notes.join('\n'));
  });
}

test('session-store.db rows without a session id or with a bad created_at are skipped and reported', (t) => {
  const w = world();
  t.after(w.cleanup);
  const db = new DatabaseSync(w.store);
  db.exec("INSERT INTO assistant_usage_events (session_id, model, total_nano_aiu, initiator, created_at) VALUES (NULL, 'm', 5, 'user', '2026-12-08T10:00:00Z'), ('A', 'm', 5, 'user', 'yesterday')");
  db.close();
  const result = collectUsage({ copilotRoot: w.sessions, kiroRoot: null, ledgerPath: w.ledgerPath });
  assert.equal(result.sources.sessionStore.skippedRows, 2);
  assert.ok(result.notes.some((note) => /2 session-store\.db row\(s\) skipped/.test(note)));
});

test('a ledger rewrite keeps the oldest (pre-migration) backup and the last three', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-ledger-bak-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'ledger.jsonl');
  for (const stamp of ['2026-12-01T00-00-00-000Z', '2026-12-02T00-00-00-000Z', '2026-12-03T00-00-00-000Z', '2026-12-04T00-00-00-000Z']) writeFileSync(`${path}.bak-${stamp}`, 'old');
  writeFileSync(join(root, 'other.jsonl.bak-2026-11-01T00-00-00-000Z'), 'not ours');
  writeFileSync(path, `${JSON.stringify({ tool: 'copilot', session_id: 'x', ts: '2026-12-08T00:00:00Z', model: 'm', cost_native: 1, unit: 'nano_aiu' })}\n`);
  const result = removeLedgerRows(path, () => true, new Date('2026-12-08T12:00:00Z'));
  assert.equal(result.removed, 1);
  const left = readdirSync(root).filter((name) => name.startsWith('ledger.jsonl.bak-')).sort();
  assert.deepEqual(left, ['ledger.jsonl.bak-2026-12-01T00-00-00-000Z', 'ledger.jsonl.bak-2026-12-03T00-00-00-000Z', 'ledger.jsonl.bak-2026-12-04T00-00-00-000Z', 'ledger.jsonl.bak-2026-12-08T12-00-00-000Z']);
  assert.ok(readdirSync(root).includes('other.jsonl.bak-2026-11-01T00-00-00-000Z'), 'other files are untouched');
  assert.deepEqual(result.pruned.map((p) => p.slice(-28)), ['bak-2026-12-02T00-00-00-000Z']);
});

test('since limits the rows appended, not the dedupe or the migration', (t) => {
  const w = world();
  t.after(w.cleanup);
  const result = collectUsage({ copilotRoot: w.sessions, kiroRoot: null, ledgerPath: w.ledgerPath, since: new Date('2026-12-08T12:00:00Z') });
  const rows = readLedger(w.ledgerPath);
  assert.equal(result.added, rows.length);
  assert.ok(rows.every((row) => row.ts >= '2026-12-08T12:00:00Z'));
  assert.deepEqual(rows.map((row) => row.session_id).sort(), ['B', 'B', 'C']);
});
