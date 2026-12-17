// Spend control for an experiment. Every tool counts in its own unit (dollars, credits, premium requests,
// tokens), and units are NEVER added together or converted: a cap is written in the tool's own unit, and a
// tool that cannot report its cost while a session runs gets a session count as its enforceable cap instead.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseJson } from '../fs/json.mjs';
import { resultsDir } from '../transcripts/run.mjs';

const ALIASES = Object.freeze({
  usd: 'usd-estimate', 'usd-estimate': 'usd-estimate', dollar: 'usd-estimate', dollars: 'usd-estimate',
  credit: 'credits', credits: 'credits',
  'premium-request': 'premium-requests', 'premium-requests': 'premium-requests', premium: 'premium-requests',
  token: 'tokens', tokens: 'tokens', aiu: 'aiu',
});

/** `5usd`, `5 usd`, `12.5credits` -> { value: 5, unit: 'usd-estimate' }. Throws on anything else. */
export function parseCap(text) {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([a-z][a-z-]*)\s*$/i.exec(String(text ?? ''));
  if (!match) throw new Error(`--cap needs a number and the tool's unit together, for example --cap 5usd (got "${text ?? ''}").`);
  const unit = ALIASES[match[2].toLowerCase()];
  if (!unit) throw new Error(`Unknown cap unit "${match[2]}": use usd, credits, premium-requests, tokens or aiu.`);
  const value = Number(match[1]);
  if (!(value > 0)) throw new Error('--cap must be greater than 0.');
  return { value, unit };
}

/** True when the tool reports its cost live, in a unit a cap can be written in (today: dollars). */
export const liveCost = (tool) => Boolean(tool.supports?.cost) && tool.unit === 'usd-estimate';

/**
 * The caps of a real run (a dry run needs none). Returns what will be enforced and says what is not.
 * @returns {{ cap: {value, unit}|null, maxSessions: number|null, notes: string[] }}
 */
export function resolveCaps({ tool, cap, maxSessions }) {
  const notes = [];
  let parsedCap = null;
  let sessions = null;
  if (maxSessions !== undefined && maxSessions !== null) {
    if (!/^\d+$/.test(String(maxSessions)) || Number(maxSessions) < 1) throw new Error(`--max-sessions must be a whole number of 1 or more (got "${maxSessions}").`);
    sessions = Number(maxSessions);
  }
  if (cap !== undefined && cap !== null) {
    parsedCap = parseCap(cap);
    if (!liveCost(tool)) {
      throw new Error(`${tool.name} cannot report its cost while a session runs (its unit is ${tool.unit}), so a cap in ${parsedCap.unit} cannot be enforced. Use --max-sessions N: it stops between sessions. The cost is still reported afterwards from the usage events and the ledger.`);
    }
    if (parsedCap.unit !== tool.unit) throw new Error(`${tool.name} counts in ${tool.unit}; write the cap in that unit (for example --cap 5usd), not ${parsedCap.unit}.`);
  }
  if (!parsedCap && sessions === null) {
    throw new Error(liveCost(tool)
      ? `A real run needs a spend cap: --cap <value>usd (${tool.name} counts in ${tool.unit}), or --max-sessions N.`
      : `${tool.name} cannot report its cost while a session runs (its unit is ${tool.unit}). A real run needs --max-sessions N as its cap; the cost is reported afterwards from the usage events and the ledger.`);
  }
  if (!liveCost(tool)) notes.push(`${tool.name} does not report cost live: the cap is ${sessions} session(s); the cost (${tool.unit}) is reported afterwards where the tool or the ledger has it.`);
  return { cap: parsedCap, maxSessions: sessions, notes };
}

/** The cost of one session in the tool's own unit; null when the tool did not report one (never a guess). */
export function costOf(tool, usage) {
  if (liveCost(tool) && Number.isFinite(usage?.costUsd)) return { unit: tool.unit, value: usage.costUsd, source: 'tool-reported' };
  return { unit: tool.unit, value: null, source: 'unreported' };
}

/** Running spend per unit. */
export class Spend {
  constructor() { this.byUnit = {}; this.sessions = 0; }

  add(cost) {
    this.sessions += 1;
    if (Number.isFinite(cost?.value)) this.byUnit[cost.unit] = (this.byUnit[cost.unit] ?? 0) + cost.value;
  }

  total(unit) { return this.byUnit[unit] ?? 0; }
}

/** Why the run must stop before starting another session, or null. */
export function capReached({ spend, cap, maxSessions }) {
  if (maxSessions !== null && spend.sessions >= maxSessions) return `max-sessions: ${spend.sessions} of ${maxSessions} session(s) started`;
  if (cap && spend.total(cap.unit) >= cap.value) return `cap: ${spend.total(cap.unit).toFixed(4)} of ${cap.value} ${cap.unit} spent`;
  return null;
}

/**
 * The mean cost per session of the newest earlier experiment with this tool that has numbers, per unit, or null
 * ("cost: unknown until a pilot has run").
 */
export function previousMean({ home, tool }) {
  const directory = resultsDir(home);
  if (!existsSync(directory)) return null;
  const files = readdirSync(directory).filter((name) => name.startsWith('experiment-') && name.endsWith('.json')).sort().reverse();
  for (const name of files) {
    let data;
    try { data = parseJson(readFileSync(join(directory, name), 'utf8')); } catch { continue; }
    if (data?.schema !== 'cairn.experiment/1' || data.tool?.id !== tool.id) continue;
    const values = (data.sessions ?? []).map((session) => session.cost).filter((cost) => cost && Number.isFinite(cost.value) && cost.unit === tool.unit);
    if (values.length) return { unit: tool.unit, mean: values.reduce((sum, cost) => sum + cost.value, 0) / values.length, sessions: values.length, file: name };
  }
  return null;
}
