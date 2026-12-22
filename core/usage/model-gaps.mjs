import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseJson } from '../fs/json.mjs';
import { rowTime } from './ledger.mjs';

// Kiro usage without a model name. Two records leave it out: a specialist run recovered from the Kiro Crew
// log (the log names the agent and the credits, not the model) and a session whose session.json has no
// modelId. The credits are exact; only the name is missing. An agent runs on the model its file names, so
// the row takes the model of the nearest run of the same agent that did record one, else the model the
// installed agent file names today. The ledger is never changed: this is a reading, and the Usage screen says
// how much of it was deduced. Without either, the row stays `unknown`.
export const UNKNOWN_MODEL = 'unknown';
const AGENT = /^[a-z0-9][a-z0-9-]*$/i;
const plain = (agent) => (agent ? String(agent).replace(/^cairn-/, '') : null);

/** The model Kiro's own agent file names (`<kiro>/agents/cairn-<agent>.json`), or null. */
export function kiroAgentModel(kiroRoot, agent) {
  if (!kiroRoot || !AGENT.test(agent ?? '')) return null;
  for (const name of [`cairn-${agent}`, agent]) {
    try {
      const model = parseJson(readFileSync(join(dirname(kiroRoot), 'agents', `${name}.json`), 'utf8')).model;
      if (typeof model === 'string' && model.trim()) return model.trim();
    } catch {
      // no such agent file, or one that is not JSON: try the next name
    }
  }
  return null;
}

const missing = (row) => row.tool === 'kiro' && row.model === UNKNOWN_MODEL;
// Side work of Kiro Crew (a title) sits under the coordinator's session but is not the coordinator's run.
const sideWork = (row) => String(row.call_id ?? '').startsWith('crew-bg:');

/**
 * fillModels(rows, { summary, modelOf }) -> { rows, gaps }. `rows` are the same objects, except the ones a
 * model was deduced for (copies). `modelOf(agent)`: the model the agent's file names, or null.
 * gaps: null when every row names its model, else { deduced: { rows, cost }, unknown: { rows, cost } }, cost by unit.
 */
export function fillModels(rows, { summary = null, modelOf = () => null } = {}) {
  if (!rows.some(missing)) return { rows, gaps: null };
  const agentOf = (row) => plain(row.agent ?? summary?.sessions?.[`${row.tool}:${row.session_id}`]?.agent);
  const runs = new Map();
  for (const row of rows) {
    if (row.tool !== 'kiro' || missing(row) || sideWork(row)) continue;
    const agent = agentOf(row);
    if (agent) runs.set(agent, [...(runs.get(agent) ?? []), row]);
  }
  const settings = new Map();
  const setting = (agent) => {
    if (!settings.has(agent)) settings.set(agent, modelOf(agent));
    return settings.get(agent);
  };
  const nearest = (agent, time) => {
    let best = null;
    for (const row of runs.get(agent) ?? []) if (!best || Math.abs(rowTime(row) - time) < Math.abs(rowTime(best) - time)) best = row;
    return best?.model ?? null;
  };
  const gaps = { deduced: { rows: 0, cost: {} }, unknown: { rows: 0, cost: {} } };
  const filled = rows.map((row) => {
    if (!missing(row)) return row;
    const agent = sideWork(row) ? null : agentOf(row);
    const model = agent ? nearest(agent, rowTime(row)) ?? setting(agent) : null;
    const side = model ? gaps.deduced : gaps.unknown;
    side.rows += 1;
    side.cost[row.unit] = (side.cost[row.unit] ?? 0) + (Number(row.cost_native) || 0);
    return model ? { ...row, model } : row;
  });
  return { rows: filled, gaps };
}
