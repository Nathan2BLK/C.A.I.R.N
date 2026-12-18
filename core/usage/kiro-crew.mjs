import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseJson } from '../fs/json.mjs';

// Kiro Crew (the dashboard that runs the coordinator) deletes a specialist's Kiro session folder when the
// run ends, so a specialist that starts and ends between two collects never reaches ~/.kiro/sessions
// as far as Cairn can read it. Kiro Crew's own log keeps what each run cost:
//
//   <crew home>/crew-log/sessions/<sess_id>-<8 hex>/log.jsonl, one JSON event per line:
//     session               header: { id, agent }               the coordinator session (the parent)
//     subagent/spawned      { agent_id, agent }                  the specialist agent of a run
//     subagent/completed    { agent_id, credits, ms, child_sid } a run that ended
//     subagent/failed       { agent_id, credits, ms, child_sid } a run that failed (reason is not read)
//     background/completed  { kind, model, credits }             work Kiro Crew does on the side (a title)
//   projections/subagents.json  state.by_id[<agent_id>].agent    the agent, when the spawn event is cut
//
// `child_sid` is the id of the specialist's Kiro session, the id its ledger rows carry. Nothing here reads
// a task, a prompt or a message: only ids, agent names, credits and times. The format is not documented,
// so every field is checked, and what cannot be read is counted and reported, never thrown.
export const CREW_SOURCE = 'kiro-crew-log';
const EVENT = /"type"\s*:\s*"(session|subagent\/(?:spawned|completed|failed)|background\/completed)"/;
const SESSION_DIRECTORY = /^(sess_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-[0-9a-f]{8}$/;
// Below this a gap between the crew's credits and the ledger's is float noise, not usage.
const TOLERANCE = 0.005;

const finite = (value) => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Number(value) : null);
const text = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

/**
 * Where Kiro Crew's home is: `CAIRN_KIRO_CREW`, else the `crew` folder beside the Kiro sessions folder
 * (`~/.kiro/sessions` -> `~/.kiro/crew`), so a test or a demo that moves the sessions root moves this too.
 */
export function kiroCrewHome(kiroRoot, env = process.env) {
  if (env.CAIRN_KIRO_CREW) return env.CAIRN_KIRO_CREW;
  return kiroRoot ? join(dirname(kiroRoot), 'crew') : null;
}

const crewLogRoot = (home) => join(home, 'crew-log', 'sessions');

function agentsFromProjection(directory) {
  try {
    const byId = parseJson(readFileSync(join(directory, 'projections', 'subagents.json'), 'utf8'))?.state?.by_id;
    const agents = new Map();
    for (const [id, entry] of Object.entries(byId && typeof byId === 'object' ? byId : {})) {
      const agent = text(entry?.agent);
      if (agent) agents.set(id, agent);
    }
    return agents;
  } catch {
    return new Map();
  }
}

function readSessionLog(directory, directoryName) {
  const fromName = SESSION_DIRECTORY.exec(directoryName)?.[1] ?? null;
  const out = { parent: fromName, parentAgent: null, spawned: new Map(), runs: [], background: [], skipped: 0 };
  for (const line of readFileSync(join(directory, 'log.jsonl'), 'utf8').split(/\r?\n/)) {
    const match = EVENT.exec(line);
    if (!match) continue;
    let event;
    try {
      event = parseJson(line);
    } catch {
      out.skipped += 1;
      continue;
    }
    const data = event?.data && typeof event.data === 'object' ? event.data : {};
    const time = finite(event?.time);
    if (match[1] === 'session') {
      out.parent = text(event.id) ?? out.parent;
      out.parentAgent = text(event.agent);
    } else if (match[1] === 'subagent/spawned') {
      if (text(data.agent_id) && text(data.agent)) out.spawned.set(data.agent_id, data.agent.trim());
    } else if (match[1] === 'background/completed') {
      const credits = finite(data.credits);
      if (credits === null || time === null || finite(event.seq) === null) out.skipped += 1;
      else if (credits > 0) out.background.push({ seq: event.seq, time, credits, model: text(data.model) ?? 'unknown' });
    } else {
      const credits = finite(data.credits);
      const child = text(data.child_sid);
      if (!text(data.agent_id) || !child || credits === null || time === null) out.skipped += 1;
      else out.runs.push({ runId: data.agent_id, child, credits, time, ms: finite(data.ms), outcome: match[1] === 'subagent/failed' ? 'failed' : 'completed' });
    }
  }
  return out;
}

/**
 * Reads the Kiro Crew log under `home`. Never throws: a missing folder is `exists: false`, a log that
 * cannot be read or an event without the fields above is counted in the report.
 * Returns { runs: [{ runId, child, parent, parentAgent, agent, credits, time, ms, outcome }],
 *   background: [{ parent, seq, time, credits, model }], report }.
 */
export function readKiroCrew({ home } = {}) {
  const root = home ? crewLogRoot(home) : null;
  const report = { path: root, exists: Boolean(root) && existsSync(root), sessions: 0, runs: 0, background: 0, skippedEvents: 0, unreadable: 0, noParent: 0 };
  const runs = [];
  const background = [];
  if (!report.exists) return { runs, background, report };
  let names = [];
  try {
    names = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name.startsWith('sess_')).map((entry) => entry.name).sort();
  } catch {
    report.unreadable += 1;
  }
  for (const name of names) {
    const directory = join(root, name);
    let log;
    try {
      log = readSessionLog(directory, name);
    } catch {
      report.unreadable += 1;
      continue;
    }
    report.sessions += 1;
    report.skippedEvents += log.skipped;
    const projected = log.runs.some(({ runId }) => !log.spawned.has(runId)) ? agentsFromProjection(directory) : new Map();
    for (const run of log.runs) {
      if (!log.parent) report.noParent += 1;
      runs.push({ ...run, parent: log.parent, parentAgent: log.parentAgent, agent: log.spawned.get(run.runId) ?? projected.get(run.runId) ?? null });
    }
    for (const item of log.background) if (log.parent) background.push({ ...item, parent: log.parent });
  }
  report.runs = runs.length;
  report.background = background.length;
  return { runs, background, report };
}

// The ids of the session folders Kiro still holds: <root>/<workspace>/<session>/. Null when the folder
// cannot be listed: then no run is taken from the crew log, since its session might still be on disk.
function liveSessionIds(root) {
  const ids = new Set();
  if (!root || !existsSync(root)) return ids;
  try {
    for (const workspace of readdirSync(root, { withFileTypes: true })) {
      if (!workspace.isDirectory()) continue;
      for (const entry of readdirSync(join(root, workspace.name), { withFileTypes: true })) if (entry.isDirectory()) ids.add(entry.name);
    }
  } catch {
    return null;
  }
  return ids;
}

const agentName = (value) => (value ? String(value).replace(/^cairn-/, '') : null);

/**
 * Ledger rows for the Kiro Crew runs the session files no longer show, without counting any credit twice.
 *
 * A run's credits are in the ledger when its Kiro session was collected while it still existed. So a run
 * adds only what the ledger lacks for its session id: Kiro Crew's credits minus the credits the ledger
 * (and this collect's own rows) already hold for that id, when positive. A session folder that still
 * exists is left to messages.jsonl: it is read there, and a run is taken from the crew log only once its
 * folder is gone. The row is keyed by the run (`call_id`), so reading the log again adds nothing.
 * Background credits (a title Kiro Crew asks for) are in no session folder: one row per event, keyed by
 * its sequence number, under the coordinator session.
 * Rows carry `parent_session_id` and `agent`, so Usage folds them under their coordinator by name.
 * Returns { rows, notes, report }.
 */
export function crewUsageRows({ home, kiroRoot, ledgerRows = [], incoming = [], since = new Date(0) }) {
  const crew = readKiroCrew({ home });
  const notes = [];
  const rows = [];
  const report = { ...crew.report, rows: 0, credits: 0, stillOnDisk: 0, alreadyCounted: 0, backgroundRows: 0, backgroundCredits: 0 };
  if (!crew.report.exists) return { rows, notes, report };
  const have = new Map();
  for (const row of [...ledgerRows, ...incoming]) {
    if (row.tool === 'kiro' && row.unit === 'credit') have.set(row.session_id, (have.get(row.session_id) ?? 0) + (Number(row.cost_native) || 0));
  }
  const live = liveSessionIds(kiroRoot);
  if (live === null) {
    notes.push('the Kiro sessions folder could not be listed; Kiro Crew runs are not collected this time (a run still on disk would be counted twice)');
    return { rows, notes, report };
  }
  const from = since.getTime();
  const seen = new Set();
  for (const run of crew.runs) {
    if (seen.has(run.child)) continue;
    seen.add(run.child);
    if (live.has(run.child)) {
      report.stillOnDisk += 1;
      continue;
    }
    const missing = run.credits - (have.get(run.child) ?? 0);
    if (missing <= TOLERANCE) {
      report.alreadyCounted += 1;
      continue;
    }
    if (run.time < from) continue;
    rows.push({
      tool: 'kiro',
      session_id: run.child,
      ts: new Date(run.time).toISOString(),
      model: 'unknown',
      input_tokens: 0,
      output_tokens: 0,
      cached: 0,
      cost_native: Math.round(missing * 1e6) / 1e6,
      unit: 'credit',
      call_id: `crew-run:${run.runId}`,
      source: CREW_SOURCE,
      ...(run.agent ? { agent: agentName(run.agent) } : {}),
      ...(run.parent ? { parent_session_id: run.parent } : {}),
    });
    report.rows += 1;
    report.credits += missing;
  }
  for (const item of crew.background) {
    if (item.time < from) continue;
    rows.push({
      tool: 'kiro',
      session_id: item.parent,
      ts: new Date(item.time).toISOString(),
      model: item.model,
      input_tokens: 0,
      output_tokens: 0,
      cached: 0,
      cost_native: item.credits,
      unit: 'credit',
      call_id: `crew-bg:${item.seq}`,
      source: CREW_SOURCE,
    });
    report.backgroundRows += 1;
    report.backgroundCredits += item.credits;
  }
  report.credits = Math.round(report.credits * 100) / 100;
  report.backgroundCredits = Math.round(report.backgroundCredits * 100) / 100;
  if (report.skippedEvents > 0) notes.push(`${report.skippedEvents} Kiro Crew log event(s) skipped: no run id, session id, credits or time (the log format may have changed)`);
  if (report.unreadable > 0) notes.push(`${report.unreadable} Kiro Crew log(s) could not be read; their specialist runs are not collected`);
  if (report.noParent > 0) notes.push(`${report.noParent} Kiro Crew run(s) have no coordinator session id: collected, but not folded under a coordinator`);
  return { rows, notes, report };
}

/**
 * Names the Kiro sessions a Kiro Crew run explains, for the Usage summary (agent name and parent, nothing
 * else). `sessions` are the Kiro transcript sessions already read; they are changed in place:
 *  - a hand-off whose result named a run id gets `child`, the session of that run, so the hand-off carries its cost;
 *  - a specialist session read from disk without an agent or a parent gets them.
 * Returns the sessions to add: one per run whose session folder is gone (the ledger still holds its credits).
 */
export function crewSessions(sessions, runs) {
  const byRun = new Map(runs.map((run) => [run.runId, run]));
  const byChild = new Map(runs.map((run) => [run.child, run]));
  const known = new Set();
  for (const session of sessions) {
    if (session.harness !== 'kiro') continue;
    known.add(session.id);
    for (const dispatch of session.dispatches ?? []) {
      const run = dispatch.runId ? byRun.get(dispatch.runId) : undefined;
      if (run && !dispatch.child) dispatch.child = run.child;
    }
    const run = byChild.get(session.id);
    if (!run) continue;
    session.agent ??= agentName(run.agent);
    if (run.parent && run.parent !== session.id && !session.parentSession) session.parentSession = run.parent;
    if (session.parentSession) session.subagent = true;
  }
  const added = [];
  for (const run of byChild.values()) {
    if (known.has(run.child)) continue;
    const agent = agentName(run.agent);
    added.push({
      id: run.child,
      harness: 'kiro',
      started: new Date(run.time - (run.ms ?? 0)).toISOString(),
      agent,
      selectedAgents: agent ? [agent] : [],
      malformed: 0,
      turns: [],
      dispatches: [],
      skills: [],
      unattributedTools: 0,
      toolsWithoutResult: 0,
      ...(run.parent ? { parentSession: run.parent, subagent: true } : {}),
    });
  }
  return added;
}
