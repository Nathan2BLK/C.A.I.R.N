// Kiro Crew deletes a specialist's Kiro session folder when the run ends, so a run that starts and ends
// between two collects never reaches the ledger from messages.jsonl. Kiro Crew's own log still has what it
// cost: these tests pin that the credits are recovered once, never twice, under the coordinator and the
// agent's name, that a log in another shape degrades with a note, and that no task text is read.
// Every id, name and number is synthetic; the task text is a marker (PRIVATE-) that must never be read.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Worker } from 'node:worker_threads';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { summarizeSessions, usageView } from '../core/hub/usage.mjs';
import { readKiroSessions } from '../core/transcripts/kiro.mjs';
import { collectUsage } from '../core/usage/collect.mjs';
import { readLedger } from '../core/usage/ledger.mjs';
import { CREW_SOURCE, crewSessions, kiroCrewHome, readKiroCrew } from '../core/usage/kiro-crew.mjs';

const PARENT = 'sess_00000000-0000-4000-8000-000000000001';
const CHILD = { planner: 'sess_00000000-0000-4000-8000-0000000000a1', developer: 'sess_00000000-0000-4000-8000-0000000000a2', qa: 'sess_00000000-0000-4000-8000-0000000000a3' };
const RUN = { planner: '1111111111111111', developer: '2222222222222222', qa: '3333333333333333' };
const T0 = Date.parse('2026-12-02T09:00:00.000Z');
const AT = '2026-12-02T09:30:00.000Z';

function world(t) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-kiro-crew-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, sessions: join(root, 'sessions'), crew: join(root, 'crew'), ledger: join(root, 'usage', 'ledger.jsonl') };
}

const event = (type, seq, time, data) => JSON.stringify({ type, seq, time, src: 'gateway', data });
const spawned = (seq, run, agent) => event('subagent/spawned', seq, T0 + seq, { agent_id: run, turn: 1, agent, task: 'PRIVATE-TASK-TEXT', scope: { memory: false } });
const completed = (seq, run, child, credits) => event('subagent/completed', seq, T0 + seq * 1000, { agent_id: run, ms: 5000, credits, child_sid: child });
const failed = (seq, run, child, credits) => event('subagent/failed', seq, T0 + seq * 1000, { agent_id: run, reason: 'PRIVATE-REASON', outcome: 'failed', ms: 5000, credits, child_sid: child });
const background = (seq, credits) => event('background/completed', seq, T0 + seq * 1000, { kind: 'title', model: 'auto', provider: 'acp', credits, ms: 10 });

function writeCrewLog(w, lines, { parent = PARENT, suffix = 'abcdef12', projection = null } = {}) {
  const directory = join(w.crew, 'crew-log', 'sessions', `${parent}-${suffix}`);
  mkdirSync(join(directory, 'projections'), { recursive: true });
  writeFileSync(join(directory, 'log.jsonl'), `${[JSON.stringify({ type: 'session', version: 1, id: parent, agent: 'cairn-coordinator', task: null }), ...lines].join('\n')}\n`);
  if (projection) writeFileSync(join(directory, 'projections', 'subagents.json'), JSON.stringify({ state: { by_id: projection } }));
}

// A Kiro session folder with one usage_summary of `credits`.
function writeSession(w, id, credits, { agentMode = 'cairn-developer', events = [] } = {}) {
  const directory = join(w.sessions, 'ws', id);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'session.json'), JSON.stringify({ id, agentMode, modelId: 'model-x', workspacePaths: [] }));
  const lines = [...events, JSON.stringify({ id: `${id}-usage`, timestamp: AT, payload: { type: 'usage_summary', credits } })];
  writeFileSync(join(directory, 'messages.jsonl'), `${lines.join('\n')}\n`);
}

const collect = (w, extra = {}) => collectUsage({ copilotRoot: null, kiroRoot: w.sessions, ledgerPath: w.ledger, ...extra });
const crewRows = (w) => readLedger(w.ledger).filter((row) => row.source === CREW_SOURCE);
const credits = (rows) => Math.round(rows.reduce((sum, row) => sum + row.cost_native, 0) * 1e6) / 1e6;

test('a run whose session folder is gone is recovered from the crew log once, under its coordinator and agent', (t) => {
  const w = world(t);
  mkdirSync(w.sessions, { recursive: true });
  writeCrewLog(w, [spawned(1, RUN.planner, 'cairn-planner'), completed(2, RUN.planner, CHILD.planner, 44.5)]);
  const first = collect(w);
  assert.equal(first.added, 1);
  assert.equal(first.sources.kiroCrew.runs, 1);
  assert.equal(first.sources.kiroCrew.rows, 1);
  assert.equal(first.sources.kiroCrew.credits, 44.5);
  const [row] = readLedger(w.ledger);
  assert.deepEqual({ tool: row.tool, session_id: row.session_id, unit: row.unit, cost_native: row.cost_native, agent: row.agent, parent_session_id: row.parent_session_id, source: row.source },
    { tool: 'kiro', session_id: CHILD.planner, unit: 'credit', cost_native: 44.5, agent: 'planner', parent_session_id: PARENT, source: CREW_SOURCE });
  assert.equal(row.ts, new Date(T0 + 2000).toISOString());
  assert.equal(collect(w).added, 0, 'reading the log again adds nothing');
  assert.equal(collect(w).added, 0);
});

test('credits the ledger already holds for the session are never added again, and only the missing part is', (t) => {
  const w = world(t);
  writeSession(w, CHILD.planner, 44.5);
  writeSession(w, CHILD.developer, 1);
  writeCrewLog(w, [
    spawned(1, RUN.planner, 'cairn-planner'), completed(2, RUN.planner, CHILD.planner, 44.5),
    spawned(3, RUN.developer, 'cairn-developer'), completed(4, RUN.developer, CHILD.developer, 3.25),
  ]);
  // Both folders exist: messages.jsonl is the source, the crew log adds nothing yet.
  const before = collect(w);
  assert.equal(before.sources.kiroCrew.stillOnDisk, 2);
  assert.equal(crewRows(w).length, 0);
  assert.equal(credits(readLedger(w.ledger)), 45.5);
  // Kiro Crew deletes both folders. The planner was fully collected (same credits): nothing to add.
  // The developer was collected with 1 of its 3.25 credits: the 2.25 missing are added.
  rmSync(join(w.sessions, 'ws'), { recursive: true });
  mkdirSync(w.sessions, { recursive: true });
  const after = collect(w);
  assert.equal(after.sources.kiroCrew.alreadyCounted, 1);
  assert.deepEqual(crewRows(w).map((row) => [row.session_id, row.cost_native]), [[CHILD.developer, 2.25]]);
  assert.equal(credits(readLedger(w.ledger)), 47.75);
  assert.equal(collect(w).added, 0);
  assert.equal(credits(readLedger(w.ledger)), 47.75, 'the total stays the crew total (44.5 + 3.25) on every collect');
});

test('a run that failed counts, and background credits are rows of the coordinator, once each', (t) => {
  const w = world(t);
  mkdirSync(w.sessions, { recursive: true });
  writeCrewLog(w, [spawned(1, RUN.qa, 'cairn-qa'), failed(2, RUN.qa, CHILD.qa, 9.5), background(3, 0.025), background(4, 0.5), background(5, 0)]);
  const result = collect(w);
  assert.equal(result.added, 3, 'a failed run and two background events (a zero-credit one is not a row)');
  assert.equal(result.sources.kiroCrew.backgroundRows, 2);
  assert.equal(result.sources.kiroCrew.backgroundCredits, 0.53);
  const rows = readLedger(w.ledger);
  assert.equal(rows.find((row) => row.session_id === CHILD.qa).cost_native, 9.5);
  assert.deepEqual(rows.filter((row) => row.call_id.startsWith('crew-bg:')).map((row) => [row.session_id, row.model]), [[PARENT, 'auto'], [PARENT, 'auto']]);
  assert.equal(collect(w).added, 0);
});

test('the agent comes from the projection when the spawn event is not in the log, and a rewritten log is read again safely', (t) => {
  const w = world(t);
  mkdirSync(w.sessions, { recursive: true });
  writeCrewLog(w, [completed(2, RUN.planner, CHILD.planner, 4)], { projection: { [RUN.planner]: { agent: 'cairn-planner', task: 'PRIVATE-TASK-TEXT', credits: 4 } } });
  collect(w);
  assert.equal(crewRows(w)[0].agent, 'planner');
  // The same log rewritten with another run added: only the new run is a new row.
  writeCrewLog(w, [completed(2, RUN.planner, CHILD.planner, 4), spawned(5, RUN.qa, 'cairn-qa'), completed(6, RUN.qa, CHILD.qa, 2)]);
  assert.equal(collect(w).added, 1);
});

test('a log in another shape degrades with a note and never throws; no crew folder is no note', (t) => {
  const w = world(t);
  mkdirSync(w.sessions, { recursive: true });
  const none = collect(w);
  assert.equal(none.sources.kiroCrew.exists, false);
  assert.deepEqual(none.notes, []);

  writeCrewLog(w, [
    '{"type":"subagent/completed","time":1,"data":{"agent_id":"x"}}', // no child_sid, no credits
    '{"type":"subagent/completed" this is not json',
    completed(2, RUN.planner, CHILD.planner, 'many'), // credits not a number
    spawned(3, RUN.developer, 'cairn-developer'), completed(4, RUN.developer, CHILD.developer, 6),
  ]);
  // A second log that cannot be read (a folder where log.jsonl should be).
  mkdirSync(join(w.crew, 'crew-log', 'sessions', 'sess_broken-00000000', 'log.jsonl'), { recursive: true });
  const result = collect(w);
  assert.equal(result.added, 1);
  assert.equal(result.sources.kiroCrew.skippedEvents, 3);
  assert.equal(result.sources.kiroCrew.unreadable, 1);
  assert.ok(result.notes.some((note) => /3 Kiro Crew log event\(s\) skipped/.test(note)), result.notes.join('\n'));
  assert.ok(result.notes.some((note) => /1 Kiro Crew log\(s\) could not be read/.test(note)), result.notes.join('\n'));
});

test('the crew log is read for ids, agent names, credits and times only', (t) => {
  const w = world(t);
  mkdirSync(w.sessions, { recursive: true });
  writeCrewLog(w, [spawned(1, RUN.planner, 'cairn-planner'), completed(2, RUN.planner, CHILD.planner, 1), failed(3, RUN.qa, CHILD.qa, 2)]);
  collect(w);
  const text = JSON.stringify([readLedger(w.ledger), readKiroCrew({ home: w.crew })]);
  assert.ok(!text.includes('PRIVATE'), 'no task text or failure reason reaches a row or the reader');
});

test('the crew home is CAIRN_KIRO_CREW, else the crew folder beside the Kiro sessions folder', () => {
  assert.equal(kiroCrewHome(join('a', 'sessions'), {}), join('a', 'crew'));
  assert.equal(kiroCrewHome(join('a', 'sessions'), { CAIRN_KIRO_CREW: join('b', 'home') }), join('b', 'home'));
  assert.equal(kiroCrewHome(null, {}), null);
});

test('Usage names a specialist whose folder is gone, folds it under its coordinator and gives the hand-off its cost', (t) => {
  const w = world(t);
  // The coordinator is on disk and handed one run to a specialist whose session was deleted, after its rows
  // had been collected by an earlier Cairn (rows without agent or parent).
  const line = (id, payload) => JSON.stringify({ id, timestamp: AT, payload });
  writeSession(w, PARENT, 2, {
    agentMode: 'cairn-coordinator',
    events: [
      line('u', { type: 'user', content: 'PRIVATE-USER-TEXT', _meta: { kiro: { userMessageTag: 'p' } } }),
      line('t', { type: 'turn_start', turnId: 't', userMessageTag: 'p' }),
      line('c1', { type: 'tool_call', toolCallId: 'c1', toolName: 'mcp_kirocrew_core_spawn_run', args: { agent: 'cairn-developer', task: 'PRIVATE-TASK-TEXT' }, turnId: 't' }),
      line('c1r', { type: 'tool_result', toolCallId: 'c1', content: `Spawned 1 subagent(s). Results will arrive as completion events:\n  ${RUN.developer} (cairn-developer): PRIVATE-LABEL`, success: true, turnId: 't' }),
    ],
  });
  writeCrewLog(w, [spawned(1, RUN.developer, 'cairn-developer'), completed(2, RUN.developer, CHILD.developer, 7)]);
  mkdirSync(join(w.ledger, '..'), { recursive: true });
  writeFileSync(w.ledger, `${JSON.stringify({ tool: 'kiro', session_id: CHILD.developer, ts: AT, model: 'model-x', input_tokens: 0, output_tokens: 0, cached: 0, cost_native: 7, unit: 'credit' })}\n`);
  collect(w);
  const ledger = readLedger(w.ledger);
  assert.equal(credits(ledger.filter((row) => row.session_id === CHILD.developer)), 7, 'the old rows already hold the run: nothing added');

  const { sessions } = readKiroSessions({ root: w.sessions });
  const crew = readKiroCrew({ home: w.crew });
  const added = crewSessions(sessions, crew.runs);
  assert.deepEqual(added.map((session) => [session.id, session.agent, session.parentSession, session.subagent]), [[CHILD.developer, 'developer', PARENT, true]]);
  const summary = summarizeSessions([...sessions, ...added], new Date('2026-12-03T00:00:00Z'), 90);
  const { data } = usageView({ ledger: { rows: ledger, invalid: 0, exists: true, path: w.ledger }, days: 30, now: new Date('2026-12-03T00:00:00Z'), summary });
  assert.deepEqual(data.sessions.map((session) => session.session), [PARENT], 'the specialist is not a session of its own');
  const [coordinator] = data.sessions;
  assert.equal(coordinator.agent, 'coordinator');
  assert.equal(coordinator.cost.credit, 9);
  assert.equal(coordinator.dispatches, 1);
  assert.equal(coordinator.calls[0].agent, 'developer');
  assert.deepEqual(coordinator.calls[0].cost, { credit: 7 }, 'the hand-off carries the cost of its run');
  const developer = data.byAgent.find((agent) => agent.key === 'developer');
  assert.equal(developer.cost.credit, 7);
  assert.ok(!JSON.stringify(summary).includes('PRIVATE'));
});

test('a recovered run folds under its coordinator from its own row, with no transcript summary', (t) => {
  const w = world(t);
  mkdirSync(w.sessions, { recursive: true });
  writeCrewLog(w, [spawned(1, RUN.planner, 'cairn-planner'), completed(2, RUN.planner, CHILD.planner, 12)]);
  collect(w);
  const { data } = usageView({ ledger: { rows: readLedger(w.ledger), invalid: 0, exists: true, path: w.ledger }, days: 30, now: new Date('2026-12-03T00:00:00Z'), summary: null });
  assert.deepEqual(data.sessions.map((session) => [session.session, session.cost.credit]), [[PARENT, 12]]);
});

test('the hub collect job recovers the run and writes the specialist into the session summary with its agent and parent', async (t) => {
  const w = world(t);
  mkdirSync(w.sessions, { recursive: true });
  const home = join(w.root, 'home');
  mkdirSync(home, { recursive: true });
  writeCrewLog(w, [spawned(1, RUN.qa, 'cairn-qa'), completed(2, RUN.qa, CHILD.qa, 5)]);
  const worker = new Worker(fileURLToPath(new URL('../core/hub/job-worker.mjs', import.meta.url)), {
    workerData: { kind: 'collect', args: {}, context: { home, roots: { copilot: join(w.root, 'none'), kiro: w.sessions }, ledgerPath: w.ledger, now: '2026-12-03T00:00:00.000Z' } },
  });
  const result = await new Promise((resolve, reject) => {
    worker.on('message', (message) => { if (message.type === 'result') resolve(message.result); else if (message.type === 'error') reject(new Error(message.message)); });
    worker.on('error', reject);
  });
  assert.equal(result.added, 1);
  const { sessions } = JSON.parse(readFileSync(join(home, 'hub', 'sessions.json'), 'utf8'));
  const entry = sessions[`kiro:${CHILD.qa}`];
  assert.deepEqual([entry.agent, entry.parent, entry.subagent], ['qa', PARENT, true]);
});