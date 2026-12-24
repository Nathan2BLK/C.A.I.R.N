// View model of the Cost panel on Control: the open conversations by how full they are, what each one costs in
// its tool's own unit, what goes with every message, and the one line that says a conversation needs a decision.
import { contextAdvice, contextView, CONTEXT_PARTS } from './context-model.mjs';
import { sessionName, toolName } from './model-workspace.mjs';

const OPEN = new Set(['starting', 'working', 'needs-you', 'ready', 'asleep']);
/** A conversation a person can still write in without reopening an ended one. */
const isOpen = (s) => OPEN.has(s.status) && !s.to && (s.live !== false || s.status === 'asleep');
const ADDED = new Set(['memory', 'agents', 'skills', 'mcp']);
const LABEL = new Map(CONTEXT_PARTS.map((part) => [part.id, part]));

/**
 * @returns {{ rows: Array<{ id, name, tool, percent, used, room, left, costUsd, lastUsd, tone, advice, why }>,
 *   fullest, costUsd, load: { tool, name, tokens, parts }|null, more }}
 *   costUsd: the open Claude Code sessions together (the only tool that gives an amount); null when none does.
 *   load: what one session of a tool that gives its parts sends with every message, before a word is written.
 */
export function costModel(workspace, { now = Date.now(), max = 12 } = {}) {
  const open = ((workspace && workspace.sessions) || []).filter(isOpen);
  const rows = open.map((s) => {
    const view = contextView(s, { now });
    const advice = contextAdvice(s, { now, toolName: toolName(s.tool) }).find((a) => a.where === 'message' && a.id !== 'rounds') ?? null; // failing repairs are not about cost: Proof of done says them
    return {
      id: s.id, name: sessionName(s), toolId: s.tool, tool: toolName(s.tool), percent: view.percent, used: view.used, room: view.room, left: view.left, exact: view.exact, why: view.why,
      costUsd: Number.isFinite(s.usage?.costUsd) ? s.usage.costUsd : null, lastUsd: view.cost?.last ?? null,
      tone: view.percent === null ? null : view.percent >= 92 ? 'error' : view.percent >= 80 ? 'warn' : null, advice, view,
    };
  }).sort((a, b) => (b.percent ?? -1) - (a.percent ?? -1) || a.name.localeCompare(b.name));
  const priced = rows.filter((r) => r.costUsd !== null);
  const told = rows.find((r) => r.view.partsFrom === 'tool');
  const parts = told ? told.view.parts.filter((part) => part.fixed).map(({ id, tokens }) => ({ id, label: LABEL.get(id).label, hint: LABEL.get(id).hint, tokens, yours: ADDED.has(id) })) : [];
  return {
    rows: rows.slice(0, max).map(({ view, ...row }) => row), more: Math.max(0, rows.length - max), open: rows.length,
    fullest: rows.find((r) => r.percent !== null) ? { name: rows[0].name, percent: rows[0].percent, id: rows[0].id, tone: rows[0].tone } : null,
    costUsd: priced.length ? priced.reduce((sum, r) => sum + r.costUsd, 0) : null, priced: priced.length,
    load: parts.length ? { tool: told.tool, session: told.name, tokens: parts.reduce((sum, part) => sum + part.tokens, 0), parts } : null,
  };
}

/** The line for "Needs you": only a conversation about to be summarised by its tool. An expired cache is said where the next message is written. */
export function costSignal(workspace, { now = Date.now() } = {}) {
  const near = costModel(workspace, { now, max: Infinity }).rows.filter((r) => r.advice?.id === 'full');
  if (!near.length) return null;
  const [first] = near;
  return near.length === 1
    ? { tone: first.tone === 'error' ? 'warn' : 'attention', text: `"${first.name}" is ${Math.round(first.percent)}% full: start fresh before ${first.tool} cuts it short`, href: `#/workspace/${encodeURIComponent(first.id)}` }
    : { tone: 'attention', text: `${near.length} conversations are nearly full: start fresh before their tools cut them short`, href: '#/control/cost' };
}
