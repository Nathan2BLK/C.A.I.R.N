// Your AI tools: which ones are really on this laptop and which one Cairn leads with, in plain words.
// Pure functions, no DOM (test/hub-tools-model.test.mjs). Facts come from doctor (GET /api/install
// doctor.tools[], present = the tool itself was found, see core/tools/presence.mjs) and, on Home, from
// GET /api/overview `tools` (present, lead, configured, names) and `usage.week.tools`.

// No tool comes first by default (Nate, 2026-12-15): a tool is put forward only when usage says so
// (the one present tool, or strictly the most sessions this week). Otherwise tools sit side by side
// in a neutral order, by name. Mirror of core/tools/presence.mjs (the hub imports nothing from core/).
const NEUTRAL_NAME = { 'claude-code': 'Claude Code', copilot: 'GitHub Copilot', kiro: 'Kiro', vscode: 'VS Code' };

const DEFAULT_NAME = { copilot: 'GitHub Copilot app', vscode: 'VS Code', kiro: 'Kiro', 'claude-code': 'Claude Code' };
// Which usage record a tool's sessions land in. VS Code spends Copilot credits, in Copilot's own record.
export const USAGE_SOURCE = { copilot: 'copilot', vscode: 'copilot', kiro: 'kiro', 'claude-code': 'claude-code' };
// What each usage record is counted in, in words (units are never added together).
// Claude Code: tokens it processed fresh (input + cache writes + output), read from its transcripts.
export const SOURCE_UNIT = { copilot: 'nano_aiu', kiro: 'credit', 'claude-code': 'token' };

/** "A", "A and B", "A, B and C". */
export function listPhrase(items) {
  const list = (items || []).filter(Boolean);
  if (list.length <= 1) return list[0] || '';
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/** The ids by name (a neutral order), the lead first when there is one. */
export function leadSort(ids, lead = null) {
  const sorted = [...ids].sort((a, b) => (NEUTRAL_NAME[a] || a).localeCompare(NEUTRAL_NAME[b] || b));
  return lead && sorted.includes(lead) ? [lead, ...sorted.filter((id) => id !== lead)] : sorted;
}

/** leadOf(presentIds, sessionsByRecord) -> the tool usage puts forward, or null (mirror of core leadTool). */
export function leadOf(present, sessions = {}) {
  if (!present.length) return null;
  if (present.length === 1) return present[0];
  const records = [...new Set(present.map((id) => USAGE_SOURCE[id] || id))];
  const pick = (r) => (r === 'copilot' ? (present.includes('copilot') ? 'copilot' : 'vscode') : r);
  if (records.length === 1) return pick(records[0]);
  const counts = records.map((r) => ({ r, n: Number(sessions[r]) || 0 })).sort((a, b) => b.n - a.n);
  if (counts[0].n === 0 || counts[0].n === counts[1].n) return null;
  return pick(counts[0].r);
}

/**
 * toolsFacts(doctor) -> { known, present[], absent[], leftover[], configured[], lead, names{} }
 * From a doctor report. `known` false (no report yet) means nothing can be said: callers show every
 * tool rather than hide one. `leftover` = absent tools that still have Cairn files from an earlier install.
 */
export function toolsFacts(doctor) {
  const tools = (doctor && Array.isArray(doctor.tools)) ? doctor.tools : null;
  if (!tools) return { known: false, present: [], absent: [], leftover: [], configured: [], lead: null, names: { ...DEFAULT_NAME } };
  const isPresent = (t) => !!(t.present ?? t.detected);
  const present = leadSort(tools.filter(isPresent).map((t) => t.id));
  const lead = doctor.leadTool === undefined ? leadOf(present) : (present.includes(doctor.leadTool) ? doctor.leadTool : null);
  return {
    known: true,
    present: leadSort(present, lead),
    absent: tools.filter((t) => !isPresent(t)).map((t) => t.id),
    leftover: tools.filter((t) => !isPresent(t) && t.configured).map((t) => t.id),
    configured: tools.filter((t) => isPresent(t) && t.configured).map((t) => t.id),
    lead,
    names: { ...DEFAULT_NAME, ...Object.fromEntries(tools.map((t) => [t.id, t.name])) },
  };
}

/** The names of some tool ids: "Claude Code and VS Code". */
export const toolNames = (ids, names = DEFAULT_NAME) => listPhrase((ids || []).map((id) => names[id] || DEFAULT_NAME[id] || id));

/**
 * Plain words for "the tools that write session files": the present tools that have a usage reader.
 * Falls back to "your AI tools" when nothing is known, never to a tool the person does not have.
 */
export function usageToolsPhrase(facts) {
  if (!facts || !facts.known || !facts.present.length) return 'your AI tools';
  const sources = [...new Set(facts.present.map((id) => USAGE_SOURCE[id]))];
  const named = sources.map((s) => (s === 'copilot' ? (facts.present.includes('copilot') ? 'Copilot' : 'VS Code') : facts.names[s] || DEFAULT_NAME[s]));
  return listPhrase(named);
}

/**
 * creditSources(facts, weekTools) -> [{ source, name, lead, unit, total, exact, sessions, measured, empty }]
 * One entry per usage record of a PRESENT tool (VS Code and the Copilot app share one), lead first,
 * plus any record that has usage although its tool was not found (it still happened: shown, not hidden).
 * `measured` false: Cairn cannot read this tool's usage yet. `empty`: readable, nothing this week.
 */
export function creditSources(facts, weekTools = {}) {
  const ids = facts && facts.known ? facts.present : Object.keys(weekTools).map((s) => (s === 'claude-code' ? 'claude-code' : s));
  const order = [];
  for (const id of ids) { const s = USAGE_SOURCE[id] || id; if (!order.includes(s)) order.push(s); }
  for (const s of Object.keys(weekTools || {})) if (!order.includes(s) && (weekTools[s].sessions || 0) > 0) order.push(s);
  const lead = facts && facts.lead ? USAGE_SOURCE[facts.lead] : null;
  return order.map((source) => {
    const w = (weekTools || {})[source] || null;
    const unit = (w && w.unit) || SOURCE_UNIT[source] || null;
    const u = w && unit && w.units ? w.units[unit] : null;
    const name = source === 'copilot' && facts && facts.known
      ? (facts.present.includes('copilot') && facts.present.includes('vscode') ? 'Copilot and VS Code' : facts.present.includes('copilot') ? 'Copilot' : 'VS Code')
      : (facts && facts.names && facts.names[source]) || DEFAULT_NAME[source] || source;
    return {
      source, name, lead: source === lead, unit,
      total: u ? u.total : 0, exact: u ? !!u.exact : true,
      sessions: w ? w.sessions || 0 : 0,
      measured: !!w || SOURCE_UNIT[source] !== null,
      empty: !w || !(w.sessions > 0),
      others: w && w.units ? Object.entries(w.units).filter(([k]) => k !== unit).map(([k, v]) => ({ unit: k, total: v.total, exact: !!v.exact })) : [],
    };
  }).sort((a, b) => (b.lead - a.lead));
}

/** Setup headline numbers: ready out of present; a word about the tools that are not there. */
export function toolsSummary(tools, facts) {
  const shown = facts && facts.known ? tools.filter((t) => facts.present.includes(t.id)) : tools;
  const hidden = facts && facts.known ? tools.filter((t) => !facts.present.includes(t.id)) : [];
  return { shown, hidden, ready: shown.filter((t) => t.state === 'ready').length };
}

/**
 * usageToolTiles(byTool, facts) -> the Usage "By tool" tiles: every present tool's usage record, lead
 * first, with the ones that recorded nothing in the range kept (and said so), plus any record whose
 * tool was not found but still has rows. Tile: { key, label, lead, values[], sessions, rows, note }.
 */
export function usageToolTiles(byTool = [], facts = null) {
  const rows = new Map(byTool.map((t) => [t.key, t]));
  if (!facts || !facts.known) return byTool.map((t) => ({ ...t, lead: false, note: null }));
  const lead = facts.lead ? USAGE_SOURCE[facts.lead] : null;
  const order = [];
  for (const id of facts.present) { const s = USAGE_SOURCE[id] || id; if (!order.includes(s)) order.push(s); }
  for (const key of rows.keys()) if (!order.includes(key)) order.push(key);
  const nameOf = (s) => (s === 'copilot'
    ? (facts.present.includes('copilot') && facts.present.includes('vscode') ? 'Copilot and VS Code' : facts.present.includes('vscode') && !facts.present.includes('copilot') ? 'VS Code (Copilot)' : 'Copilot')
    : facts.names[s] || DEFAULT_NAME[s] || s);
  return order.map((key) => {
    const t = rows.get(key);
    const readable = SOURCE_UNIT[key] !== null;
    return {
      key, label: nameOf(key), lead: key === lead,
      values: t ? t.values : [], sessions: t ? t.sessions : 0, rows: t ? t.rows : 0,
      note: t ? null : readable ? 'No session in this range' : `Cairn does not read ${nameOf(key)} usage yet`,
    };
  }).sort((a, b) => b.lead - a.lead);
}
