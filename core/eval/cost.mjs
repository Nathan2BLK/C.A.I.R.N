// Spend control for an experiment. Every tool counts in its own unit (dollars, credits, premium requests,
// tokens), and units are NEVER added together or converted: a cap is written in the tool's own unit, and a
// tool that cannot report its cost while a session runs gets a session count as its enforceable cap instead.
// One tool (Copilot) leaves its exact cost in its own session folder: the runner reads it after each session, so a cap in AIU
// works between sessions, with --max-sessions as the hard limit (usage-read.mjs).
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

// Tools whose exact cost is read from their own (isolated) session folder after each session, and the unit it is in.
// 1 AIU = 1e9 nano_aiu (docs/usage/SOURCES.md). A cap is written in AIU, the spend is kept in nano_aiu, and the two never mix with another unit.
const AFTER_SESSION = Object.freeze({ copilot: Object.freeze({ capUnit: 'aiu', spendUnit: 'nano_aiu', perCapUnit: 1e9 }) });

/** { capUnit, spendUnit, perCapUnit } for a tool whose cost is read after each session, or null. */
export const afterSessionCost = (tool) => AFTER_SESSION[tool?.id] ?? null;

/** A cost for people: nano_aiu is shown as AIU (value / 1e9); every other unit as it is. */
export function showCost(value, unit, digits = 4) {
  if (!Number.isFinite(value)) return 'unreported';
  return unit === 'nano_aiu' ? `${(value / 1e9).toFixed(digits)} aiu` : `${Number(value).toFixed(digits)} ${unit}`;
}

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
    const after = afterSessionCost(tool);
    if (!liveCost(tool) && after && parsedCap.unit === after.capUnit) {
      // Checked between sessions only (one session can overshoot), so the session count stays the hard limit.
      if (sessions === null) throw new Error(`A cap in aiu is checked between sessions, after ${tool.name}'s cost has been read from its isolated profile: it needs --max-sessions N as the hard limit (one session can overshoot the cap).`);
      notes.push(`The ${parsedCap.value} aiu cap is checked between sessions from the cost read in the isolated profile's session-state (unit ${after.spendUnit}); one session can overshoot it, and a session whose cost cannot be read ends the run. --max-sessions ${sessions} is the hard limit.`);
    } else {
      if (!liveCost(tool)) throw new Error(`${tool.name} cannot report its cost while a session runs (its unit is ${tool.unit}), so a cap in ${parsedCap.unit} cannot be enforced. Use --max-sessions N: it stops between sessions. The cost is still reported afterwards from the usage events and the ledger.${after ? ` (A cap in ${after.capUnit}, for example --cap 5${after.capUnit}, works for ${tool.name} together with --max-sessions: its cost is read after each session.)` : ''}`);
      if (parsedCap.unit !== tool.unit) throw new Error(`${tool.name} counts in ${tool.unit}; write the cap in that unit (for example --cap 5usd), not ${parsedCap.unit}.`);
    }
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
export function capReached({ spend, cap, maxSessions, tool = null }) {
  if (maxSessions !== null && spend.sessions >= maxSessions) return `max-sessions: ${spend.sessions} of ${maxSessions} session(s) started`;
  if (cap) {
    const after = tool ? afterSessionCost(tool) : null;
    const converted = after && cap.unit === after.capUnit;
    const spent = converted ? spend.total(after.spendUnit) / after.perCapUnit : spend.total(cap.unit);
    if (spent >= cap.value) return `cap: ${spent.toFixed(4)} of ${cap.value} ${cap.unit} spent`;
  }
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
    // The unit a tool is read in afterwards (nano_aiu) comes first; its own unit follows. Never both in one mean.
    const units = [afterSessionCost(tool)?.spendUnit, tool.unit].filter(Boolean);
    const costs = (data.sessions ?? []).map((session) => session.cost);
    const unit = units.find((candidate) => costs.some((cost) => cost && Number.isFinite(cost.value) && cost.unit === candidate));
    const values = unit ? costs.filter((cost) => cost && Number.isFinite(cost.value) && cost.unit === unit) : [];
    if (values.length) return { unit, mean: values.reduce((sum, cost) => sum + cost.value, 0) / values.length, sessions: values.length, file: name };
  }
  return null;
}
