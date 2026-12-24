// An agent that repairs the same thing again and again: seen from what the session shows, never guessed by a model.
// Pure (no DOM, no Node), shared by the hub server and the screens, like proof.mjs, which reads the commands.
//
// The rule: in the current turn, a check Cairn recognises (tests, build, lint, types) has just failed again, after
// at least REPAIRS rounds of changes, and no better than when those rounds began. Two rounds is where most of what
// repairing can win has been won (docs/workspace/CONTEXT.md, "When repairs do not work").
//
// A wrong alarm teaches people to ignore the right one, so every doubt stays silent:
//   a run whose end Cairn cannot read does not count; a pass starts again from zero;
//   runs without a file changed between them are one round (the same failure looked at twice);
//   fewer failures than before, or more tests passing, is progress.
// It says that the repairs did not work. It cannot say why, and nothing is stopped by itself.
import { sessionChecks } from './proof.mjs';

/** Rounds of changes that did not fix the check before Cairn says something. */
export const REPAIRS = 2;
// Read again at every redraw of a running session: only the latest entries, so a long one stays light.
const LOOK_BACK = 400;
const KINDS = new Set(['test', 'build', 'lint', 'types']);
const CHANGES = new Set(['edit', 'delete', 'move']);

/** Whether `last` is better than `first`, by the counts both runs printed. Unknown counts show no progress. */
const better = (first, last) => Boolean(first && last) && (last.failed < first.failed || last.passed > first.passed);

/**
 * The check the agent keeps failing to repair, or null.
 * @param {object} state a folded session, or a row of the list that carries `rounds`
 * @returns {{ command: string, kind: string, runs: number, repairs: number, counts: { passed, failed }|null, callId: string }|null}
 *   runs: failed runs with changes between them; repairs: the rounds of changes (runs - 1); counts: the last run's
 */
export function repairRounds(state) {
  if (!Array.isArray(state?.items)) return state?.rounds ?? null;
  const items = state.items.slice(-LOOK_BACK);
  const at = new Map();
  const changes = [];
  items.forEach((item, index) => {
    if (item.kind !== 'tool') return;
    at.set(item.id, index);
    if (CHANGES.has(item.toolKind) && item.status === 'completed') changes.push(index);
  });
  if (changes.length < REPAIRS) return null;
  const changedBetween = (from, to) => changes.some((index) => index > from && index < to);

  const byRun = new Map();
  for (const check of sessionChecks({ ...state, items })) {
    if (!KINDS.has(check.kind) || check.result === 'unknown') continue;
    if (!byRun.has(check.key)) byRun.set(check.key, []);
    byRun.get(check.key).push(check);
  }
  let worst = null;
  for (const runs of byRun.values()) {
    const last = runs.at(-1);
    if (last.result !== 'failed' || last.turn !== state.turn) continue;
    const failed = [last]; // newest first, one per round of changes
    for (let i = runs.length - 2; i >= 0 && runs[i].result === 'failed'; i -= 1) {
      if (changedBetween(at.get(runs[i].callId), at.get(failed.at(-1).callId))) failed.push(runs[i]);
    }
    const repairs = failed.length - 1;
    if (repairs < REPAIRS || better(failed[REPAIRS].counts, last.counts)) continue;
    if (!worst || repairs > worst.repairs) worst = { command: last.command, kind: last.kind, runs: failed.length, repairs, counts: last.counts, callId: last.callId };
  }
  return worst;
}

/** The counts of the last run in words, or an empty string when it printed none. */
export const countsWords = (rounds) => (rounds?.counts ? `${rounds.counts.failed} failed, ${rounds.counts.passed} passed` : '');

const OPEN = new Set(['working', 'needs-you', 'ready']);

/** The open sessions (rows of GET /api/workspace) whose agent keeps failing to repair something, longest first. */
export const stuckSessions = (sessions) => (Array.isArray(sessions) ? sessions : [])
  .filter((s) => s?.rounds && !s.to && OPEN.has(s.status)).sort((a, b) => b.rounds.repairs - a.rounds.repairs);
