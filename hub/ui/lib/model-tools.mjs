// Your AI tools: which ones are really on this laptop and which one Cairn leads with, in plain words.
// Pure functions, no DOM (test/hub-tools-model.test.mjs). Facts come from doctor (GET /api/install
// doctor.tools[], present = the tool itself was found, see core/tools/presence.mjs) and, on Home, from
// GET /api/overview `tools` (present, lead, configured, names) and `usage.week.tools`.

// No tool comes first by default (Nate, 2026-12-15): a tool is put forward only when usage says so
// (the one present tool, or strictly the most sessions this week). Otherwise tools sit side by side
// in a neutral order, by name. Ids mirror core/tools/presence.mjs TOOL_IDS (the hub imports nothing from core/).

/* ---------- The one tool registry: name, unit and colour of every tool, on every screen ---------- */

/**
 * TOOLS[id] -> { id, name, short, surface, record, unit, unitWord, series }
 * - name: the one name shown everywhere ("GitHub Copilot", "VS Code"). short: where room is tight.
 * - surface: where you open it, for help text only.
 * - record: the usage record its sessions land in. VS Code spends AIU in GitHub Copilot's record.
 * - unit / unitWord: the native unit and its one word (core/usage: Copilot nano_aiu shown as AIU, and its
 *   quota "credit" is the same AIU; Kiro credits; Claude Code tokens). Units are never added together.
 * - series: a FIXED colour slot (--series-n) per tool id, so a tool has the same colour in every scenario.
 *   It says nothing about rank.
 */
export const TOOLS = Object.freeze({
  'claude-code': Object.freeze({ id: 'claude-code', name: 'Claude Code', short: 'Claude Code', surface: 'Terminal and the Code tab of the Claude desktop app', record: 'claude-code', unit: 'token', unitWord: 'tokens', series: 1 }),
  copilot: Object.freeze({ id: 'copilot', name: 'GitHub Copilot', short: 'Copilot', surface: 'Copilot app and Copilot CLI', record: 'copilot', unit: 'nano_aiu', unitWord: 'AIU', series: 2 }),
  kiro: Object.freeze({ id: 'kiro', name: 'Kiro', short: 'Kiro', surface: 'Kiro', record: 'kiro', unit: 'credit', unitWord: 'Kiro credits', series: 3 }),
  vscode: Object.freeze({ id: 'vscode', name: 'VS Code', short: 'VS Code', surface: 'VS Code chat, with GitHub Copilot', record: 'copilot', unit: 'nano_aiu', unitWord: 'AIU', series: 4 }),
  // Cairn reads no usage of Codex yet: no unit, so no screen shows a number it does not have.
  codex: Object.freeze({ id: 'codex', name: 'Codex', short: 'Codex', surface: 'Codex CLI', record: 'codex', unit: null, unitWord: '', series: 5 }),
});

/** toolIdentity(id) -> the registry entry, or a plain stand-in for an unknown id (series 4, its id as name). */
export function toolIdentity(id) {
  const key = String(id || '').toLowerCase();
  return TOOLS[key] || { id: key, name: id ? String(id) : 'Unknown tool', short: id ? String(id) : 'Unknown tool', surface: '', record: key, unit: null, unitWord: '', series: 4 };
}
export const toolName = (id) => toolIdentity(id).name;
export const toolSeries = (id) => toolIdentity(id).series;

/** The word for a native unit ("AIU", "Kiro credits", "tokens"); the quota's "credit" for Copilot is AIU. */
const UNIT_WORD = { nano_aiu: 'AIU', credit: 'Kiro credits', token: 'tokens' };
export function unitWord(unit, source = null) {
  if (source === 'copilot' && (unit === 'credit' || unit === 'nano_aiu')) return 'AIU';
  return UNIT_WORD[unit] || (unit ? String(unit) : '');
}

/**
 * recordIdentity(source, present) -> { source, id, name, series, unit, unitWord } for a usage record.
 * The Copilot record is named after the tool that is really here: "GitHub Copilot" when the Copilot app
 * or CLI is found, else "VS Code" (which spends the same AIU). Never "X (Y)", never both glued together.
 */
export function recordIdentity(source, present = null) {
  const ids = Array.isArray(present) ? present : null;
  const owner = source === 'copilot' && ids && !ids.includes('copilot') && ids.includes('vscode') ? 'vscode' : source;
  const t = toolIdentity(owner);
  return { source, id: t.id, name: t.name, series: t.series, unit: TOOLS[source] ? TOOLS[source].unit : t.unit, unitWord: TOOLS[source] ? TOOLS[source].unitWord : t.unitWord };
}

/**
 * toolOrder(ids, usage) -> the ids in a neutral order: by usage (higher first) when usage is known for
 * them, ties and unknown by name. No tool is ever first because of who it is.
 * usage: { id: number } (sessions, hand-offs...) or null.
 */
export function toolOrder(ids, usage = null) {
  const n = (id) => (usage && Number.isFinite(Number(usage[id])) ? Number(usage[id]) : 0);
  return [...new Set(ids || [])].sort((a, b) => (n(b) - n(a)) || toolName(a).localeCompare(toolName(b)));
}

/** joinTools(ids) -> "Claude Code and VS Code", in the neutral name order. */
export const joinTools = (ids) => listPhrase(toolOrder(ids).map(toolName));

const NEUTRAL_NAME = Object.fromEntries(Object.values(TOOLS).map((t) => [t.id, t.name]));
const DEFAULT_NAME = NEUTRAL_NAME;
// Which usage record a tool's sessions land in. VS Code spends Copilot credits, in Copilot's own record.
export const USAGE_SOURCE = Object.fromEntries(Object.values(TOOLS).map((t) => [t.id, t.record]));
// What each usage record is counted in (units are never added together).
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
  if (!tools) return { known: false, present: [], absent: [], leftover: [], configured: [], ignored: [], lead: null, names: { ...DEFAULT_NAME } };
  const isPresent = (t) => !!(t.present ?? t.detected);
  const present = leadSort(tools.filter(isPresent).map((t) => t.id));
  const lead = doctor.leadTool === undefined ? leadOf(present) : (present.includes(doctor.leadTool) ? doctor.leadTool : null);
  return {
    known: true,
    present: leadSort(present, lead),
    absent: tools.filter((t) => !isPresent(t)).map((t) => t.id),
    leftover: tools.filter((t) => !isPresent(t) && t.configured && !t.ignored).map((t) => t.id),
    // tools the person asked Cairn to leave alone (config ignoredTools): never shown, even with usage
    ignored: tools.filter((t) => t.ignored).map((t) => t.id),
    configured: tools.filter((t) => isPresent(t) && t.configured).map((t) => t.id),
    lead,
    names: { ...Object.fromEntries(tools.map((t) => [t.id, t.name])), ...DEFAULT_NAME }, // the registry name wins: one name everywhere
  };
}

/** The names of some tool ids: "Claude Code and VS Code". */
export const toolNames = (ids, names = DEFAULT_NAME) => listPhrase(toolOrder(ids).map((id) => DEFAULT_NAME[id] || names[id] || id));

/**
 * Plain words for "the tools that write session files": the present tools that have a usage reader.
 * Falls back to "your AI tools" when nothing is known, never to a tool the person does not have.
 */
export function usageToolsPhrase(facts) {
  if (!facts || !facts.known || !facts.present.length) return 'your AI tools';
  const sources = [...new Set(facts.present.map((id) => USAGE_SOURCE[id]))];
  return listPhrase(sources.map((s) => recordIdentity(s, facts.present).name).sort((a, b) => a.localeCompare(b)));
}

/** A usage record every tool of which is ignored (VS Code and the Copilot app share one record). */
function ignoredSource(facts, source) {
  const ignored = (facts && facts.ignored) || [];
  if (!ignored.length) return false;
  const ids = Object.keys(USAGE_SOURCE).filter((id) => USAGE_SOURCE[id] === source);
  return ids.length > 0 && ids.every((id) => ignored.includes(id));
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
  for (const s of Object.keys(weekTools || {})) if (!order.includes(s) && (weekTools[s].sessions || 0) > 0 && !ignoredSource(facts, s)) order.push(s);
  const lead = facts && facts.lead ? USAGE_SOURCE[facts.lead] : null;
  return order.map((source) => {
    const w = (weekTools || {})[source] || null;
    const unit = (w && w.unit) || SOURCE_UNIT[source] || null;
    const u = w && unit && w.units ? w.units[unit] : null;
    const ident = recordIdentity(source, facts && facts.known ? facts.present : null);
    return {
      source, name: ident.name, series: ident.series, lead: source === lead, unit,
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
  for (const key of rows.keys()) if (!order.includes(key) && !ignoredSource(facts, key)) order.push(key);
  const nameOf = (s) => recordIdentity(s, facts.present).name;
  return order.map((key) => {
    const t = rows.get(key);
    const readable = SOURCE_UNIT[key] !== null;
    return {
      key, label: nameOf(key), series: recordIdentity(key, facts.present).series, lead: key === lead,
      values: t ? t.values : [], sessions: t ? t.sessions : 0, rows: t ? t.rows : 0,
      note: t ? null : readable ? 'No session in this range' : `Cairn does not read ${nameOf(key)} usage yet`,
    };
  }).sort((a, b) => b.lead - a.lead);
}
