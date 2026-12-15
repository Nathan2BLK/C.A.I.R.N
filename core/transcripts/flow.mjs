// The work trace of one session: who you talked to, which agents it handed work to (and which agent
// handed work to which, for nested hand-offs), when each run started and returned, how it ended and
// what kind of work each agent did. Built from a normalized session (copilot.mjs, claude-code.mjs,
// kiro.mjs) through the CALL_ID / OWNER tags. Names, times, outcomes and counts only: no message text,
// no tool arguments. Pure (tested in test/hub-work.test.mjs).
import { CALL_ID, OWNER, shortName } from './copilot.mjs';

export const FLOW_SCHEMA = 'cairn.work-flow/1';
export const MAX_FLOW_TURNS = 200;

// What kind of work a tool call is. One small fixed set, so the hub can draw it and explain it.
export const TOOL_KINDS = ['read', 'edit', 'run', 'web', 'brain', 'mcp', 'skill', 'ask', 'other'];
const KIND_OF = {
  view: 'read', glob: 'read', grep: 'read', read: 'read', fs_read: 'read', list_directory: 'read',
  edit: 'edit', create: 'edit', apply_patch: 'edit', fs_write: 'edit', str_replace: 'edit',
  bash: 'run', powershell: 'run', read_bash: 'run', stop_bash: 'run', write_bash: 'run', execute_bash: 'run', shell: 'run',
  web_fetch: 'web', web_search: 'web', fetch: 'web',
  ask_user: 'ask',
  skill: 'skill',
};

/** The kind of one canonical tool name (task calls are hand-offs, not counted here: null). */
export function toolKind(name) {
  const value = String(name ?? '');
  if (value === 'task') return null;
  if (KIND_OF[value]) return KIND_OF[value];
  if (/(^|-)brain_/.test(value)) return 'brain';
  if (value.includes('-')) return 'mcp';
  return 'other';
}

const add = (kinds, kind) => { if (kind) kinds[kind] = (kinds[kind] ?? 0) + 1; };
const later = (a, b) => (!a ? b : !b ? a : (a > b ? a : b));

/**
 * @param {object} session a normalized session
 * @returns {{lead: string|null, ended: string|null, turns: Array<{ts, origin, kinds}>, runs: Array<{n, agent, parent, turn, start, end,
 *   ok, sub, model, tokens, toolCalls, durationMs, kinds}>, mainKinds: object, unowned: number}}
 *   `parent` is the `n` of the run that handed this one out, null when the main agent did; `unowned`
 *   counts sub-agent calls whose run is not known (Claude Code 1.x side chains).
 */
export function sessionFlow(session) {
  const turns = (session.turns ?? []).filter((turn) => !turn.duplicate);
  const runs = (session.dispatches ?? []).map((dispatch, index) => ({
    n: index + 1,
    agent: dispatch.agent ? shortName(dispatch.agent) : null,
    parent: null,
    turn: Number.isInteger(dispatch.userIndex) ? dispatch.userIndex : null,
    start: dispatch.ts ?? null,
    end: dispatch.doneTs ?? null,
    ok: dispatch.ok ?? null,
    sub: Boolean(dispatch.sub),
    model: dispatch.model ?? null,
    tokens: dispatch.tokens ?? null,
    toolCalls: dispatch.toolCalls ?? null,
    durationMs: dispatch.durationMs ?? null,
    kinds: {},
  }));
  const runOfCall = new Map();
  (session.dispatches ?? []).forEach((dispatch, index) => { if (dispatch[CALL_ID]) runOfCall.set(dispatch[CALL_ID], runs[index]); });
  const ownerOfCall = new Map();
  const mainKinds = {};
  let unowned = 0;
  let ended = null;
  const turnRows = turns.slice(0, MAX_FLOW_TURNS).map((turn) => ({ ts: turn.ts ?? null, origin: turn.origin ?? 'user', kinds: {} }));
  const rowOf = new Map(turns.slice(0, MAX_FLOW_TURNS).map((turn, index) => [turn, turnRows[index]]));
  for (const turn of turns) {
    ended = later(ended, turn.ts ?? null);
    for (const tool of turn.tools ?? []) {
      ended = later(later(ended, tool.ts ?? null), tool.doneTs ?? null);
      const owner = tool[OWNER] ?? null;
      if (tool[CALL_ID]) ownerOfCall.set(tool[CALL_ID], owner);
      const kind = toolKind(tool.name);
      if (owner && runOfCall.has(owner)) add(runOfCall.get(owner).kinds, kind);
      else if (tool.sub) { if (kind) unowned += 1; }
      else {
        add(mainKinds, kind);
        const row = rowOf.get(turn);
        if (row) add(row.kinds, kind);
      }
    }
  }
  (session.dispatches ?? []).forEach((dispatch, index) => {
    const owner = dispatch[CALL_ID] ? ownerOfCall.get(dispatch[CALL_ID]) : null;
    const parent = owner ? runOfCall.get(owner) : null;
    if (parent && parent !== runs[index]) runs[index].parent = parent.n;
  });
  for (const run of runs) ended = later(ended, run.end);
  const lead = session.agent ? shortName(session.agent) : (turns.find((turn) => turn.agent)?.agent ?? null);
  return { lead: lead ? shortName(lead) : null, ended, turns: turnRows, turnsOmitted: Math.max(0, turns.length - turnRows.length), runs, mainKinds, unowned };
}

