// View model for the Team screen: /api/agents (docs/hub/API.md).
// Screens never read raw API fields; when the agents contract moves, only this file changes.
// Pure functions only (no DOM), so test/hub-ui-brain-team.test.mjs can run them under Node.
import { TOOLS, toolOrder, toolSeries, USAGE_SOURCE } from './model-tools.mjs';

/** The core team in the order people meet it: the coordinator first, then the specialists it dispatches. */
export const ROLE_ORDER = ['coordinator', 'planner', 'developer', 'qa', 'committer', 'docs-keeper', 'brain-keeper', 'coach'];

/** Plain one-liners for the core roles (the API description is the precise one and shows in the detail). */
export const ROLE_INFO = {
  coordinator: { label: 'Coordinator', line: 'Talks with you, splits the work and hands each part to the right specialist.' },
  planner: { label: 'Planner', line: 'Turns a request into a small, testable plan. Never edits files.' },
  developer: { label: 'Developer', line: 'Writes the change and the tests that prove it.' },
  qa: { label: 'QA', line: 'Reviews and tests the change independently.' },
  committer: { label: 'Committer', line: 'Commits only the files that were approved.' },
  'docs-keeper': { label: 'Docs keeper', line: 'Updates only the documentation a change affected.' },
  'brain-keeper': { label: 'Brain keeper', line: 'Finds what the brain already knows and saves what is worth keeping.' },
  coach: { label: 'Coach', line: 'Suggests improvements to the team from evidence. You decide.' },
};

/** Tier: how much reasoning a role needs. The tool chooses the model; the tier is the role's request. */
export const TIER_INFO = {
  light: { label: 'Light', level: 1, hint: 'Light: mechanical work, a fast model is enough.' },
  standard: { label: 'Standard', level: 2, hint: 'Standard: everyday work, a capable general model.' },
  deep: { label: 'Deep', level: 3, hint: 'Deep: planning and judgement, the strongest reasoning model.' },
};

/** Tool grants in plain words. */
export const TOOL_INFO = {
  read: 'Read files', search: 'Search', edit: 'Edit files', run: 'Run commands', cairn: 'Cairn tools', dispatch: 'Hand work to others',
  'edit-brain': 'Edit brain notes', 'edit-docs': 'Edit docs only', web: 'Browse the web',
};

// Tool names come from the one tool registry (lib/model-tools.mjs).
export const HARNESS_LABEL = Object.fromEntries(Object.values(TOOLS).map((t) => [t.id, t.name]));
export const harnessLabel = (h) => (TOOLS[h] ? TOOLS[h].name : String(h || '').replace(/^./, (c) => c.toUpperCase()));

// The packs that make up the shipped Cairn team (the former `team` pack): their agents are the
// "core roles" of the Team screen; agents of any other pack are listed as pack agents.
const TEAM_PACKS = ['core', 'dev', 'creative'];
const isTeamPack = (pack) => TEAM_PACKS.includes(pack);

/** Economic presets and tier/model defaults when the API has not sent a `models` block yet (never thrown). */
export const DEFAULT_MODELS = Object.freeze({ tierOverrides: {}, modelMappings: {}, agentModels: {}, available: {}, presets: {}, activePreset: null, tierSet: null, packTierSets: [], packPresets: [], packCatalogs: {}, packSources: [], tools: ['copilot', 'kiro', 'claude-code'], tiers: ['light', 'standard', 'deep'], quotaSuggestion: null });

/**
 * The config the adapters render from: the user's mappings layered on the chosen pack tier set, and
 * their offered lists on the packs' catalogues. Mirrors core/config/pack-models.mjs withPackModels.
 */
export function layeredModels(models) {
  const m = models || {};
  const set = m.tierSet ? (m.packTierSets || []).find((item) => item.id === m.tierSet) : null;
  const modelMappings = {};
  for (const [tool, byTier] of Object.entries((set && set.mappings) || {})) modelMappings[tool] = { ...byTier };
  for (const [tool, byTier] of Object.entries(m.modelMappings || {})) modelMappings[tool] = { ...(modelMappings[tool] || {}), ...byTier };
  return { ...m, modelMappings, available: { ...(m.packCatalogs || {}), ...(m.available || {}) } };
}

// Copilot writes one .agent.md per agent, Kiro one agent JSON per role and Claude Code one agent file
// per role in the Cairn plugin (adapters/copilot, adapters/kiro, adapters/claude-code), so every role has a model slot in every tool. Kept as a helper so a future tool
// with a narrower scope only changes this table.
export const TOOL_SCOPE = { copilot: 'all', kiro: 'all', 'claude-code': 'all' };
export const toolAppliesTo = (tool, agentName) => (TOOL_SCOPE[tool] ?? 'all') === 'all' || agentName === 'coordinator';

/** The ordered model list of a mapping value (a string is one model). Mirrors core/config/models.mjs modelCandidates. */
export const modelCandidates = (value) => (value === undefined || value === null ? [] : Array.isArray(value) ? [...value] : [value]);

/** "a, b" or "a > b" -> ['a', 'b'] (order kept, blanks and repeats dropped); the first is the choice, the rest fallbacks. */
export function parseModelList(text) {
  const out = [];
  for (const part of String(text || '').split(/[,>\n]/)) {
    const id = part.trim();
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}
export const formatModelList = (value) => modelCandidates(value).join(', ');

/** One model per line, an optional short cost note after the first space: "claude-sonnet-5.5 1.3x". */
export function parseAvailable(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [id, ...rest] = trimmed.split(/\s+/);
    if (out.some((item) => item.id === id)) continue;
    const cost = rest.join(' ');
    out.push(cost ? { id, cost } : { id });
  }
  return out;
}
export const availableList = (tool, models) => {
  const list = models && models.available && models.available[tool];
  return Array.isArray(list) ? list.map((item) => (typeof item === 'string' ? { id: item, cost: null } : { id: item.id, cost: item.cost ?? null })) : null;
};
export const formatAvailable = (list) => (list || []).map(({ id, cost }) => (cost ? `${id} ${cost}` : id)).join('\n');

/** In a preset or tierOverrides, `*` is every agent not named. Mirrors core/config/models.mjs ALL_AGENTS. */
export const ALL_AGENTS = '*';

/** The tier an agent effectively uses: its own override, else the `*` override, else the pack default. Mirrors core/config/models.mjs effectiveTier. */
export function effectiveTier(agentName, defaultTier, models) {
  const overrides = (models && models.tierOverrides) || {};
  return (Object.prototype.hasOwnProperty.call(overrides, agentName) ? overrides[agentName] : null) ?? overrides[ALL_AGENTS] ?? defaultTier ?? null;
}

/** The tier an agent would get without its own override (the `*` override, else the pack default): picking it again clears the agent's override. */
export function baseTier(defaultTier, models) {
  return ((models && models.tierOverrides) || {})[ALL_AGENTS] ?? defaultTier ?? null;
}

const BUILTIN_PRESET_TITLES = {
  balanced: 'Balanced: every agent on the tier its pack gives it',
  economy: 'Economy: lighter tiers, only coordination stays standard',
  'max-quality': 'Max quality: the deep tier for almost everyone',
};

/**
 * The preset picker, grouped: [{ label, options: [{ id, title, deletable }] }]. Built-in first, then
 * one group per pack that ships presets, then the user's own. A saved preset with a built-in name
 * stays under "Built-in" (it replaces that one).
 */
export function presetGroups(models) {
  const m = models || {};
  const names = Object.keys(m.presets || {});
  const packTitles = new Map((m.packPresets || []).map((item) => [item.id, item]));
  const builtin = names.filter((name) => name in BUILTIN_PRESET_TITLES)
    .map((id) => ({ id, title: BUILTIN_PRESET_TITLES[id], deletable: false }));
  const byPack = new Map();
  for (const id of names.filter((name) => name.includes(':'))) {
    const info = packTitles.get(id) || { pack: id.split(':')[0], title: id };
    if (!byPack.has(info.pack)) byPack.set(info.pack, []);
    byPack.get(info.pack).push({ id, title: info.title || id, deletable: false });
  }
  const saved = names.filter((name) => !(name in BUILTIN_PRESET_TITLES) && !name.includes(':'))
    .map((id) => ({ id, title: id, deletable: true }));
  return [
    { label: 'Built-in', options: builtin },
    ...[...byPack.entries()].map(([pack, options]) => ({ label: `From the ${pack} pack`, options })),
    ...(saved.length ? [{ label: 'Saved by you', options: saved }] : []),
  ].filter((group) => group.options.length > 0);
}

/**
 * Why a pack's lineups or presets may be missing, one plain sentence per external pack that ships
 * none on the Team screen: turned off, cannot load, or no models.json yet. Empty when all is well.
 */
export function packSourceNotes(models) {
  const out = [];
  for (const source of (models && models.packSources) || []) {
    if (!source.enabled) out.push({ pack: source.pack, text: `The ${source.pack} pack is added but turned off: its lineups and presets show here once you turn it on (Setup, Packs).` });
    else if (!source.loads) out.push({ pack: source.pack, text: `The ${source.pack} pack cannot load: Setup, Packs says why.` });
    else if (!source.ships) out.push({ pack: source.pack, text: `The ${source.pack} pack ships no models.json yet: add one (catalogs, tierSets, presets) to offer its lineups and presets here.` });
  }
  return out;
}

/** { model, source: 'agent' | 'tier' | null, candidates, skipped }. Mirrors core/config/models.mjs resolveModel. */
export function resolveModel(tool, agentName, tier, models) {
  const own = (agentName && models && models.agentModels && models.agentModels[agentName] && models.agentModels[agentName][tool]) || null;
  if (own) return { model: own, source: 'agent', candidates: [own], skipped: [] };
  const candidates = tier ? modelCandidates(models && models.modelMappings && models.modelMappings[tool] && models.modelMappings[tool][tier]) : [];
  const offered = availableList(tool, models);
  if (!offered) return { model: candidates[0] ?? null, source: candidates.length ? 'tier' : null, candidates, skipped: [] };
  const ids = new Set(offered.map(({ id }) => id));
  const index = candidates.findIndex((c) => ids.has(c));
  return { model: index === -1 ? null : candidates[index], source: index === -1 ? null : 'tier', candidates, skipped: index === -1 ? candidates : candidates.slice(0, index) };
}

/** The model id a tool would use for a tier, or null (inherit that tool's own default). Mirrors core/config/models.mjs effectiveModel. */
export function effectiveModel(tool, tier, models) {
  if (!tier) return null;
  return resolveModel(tool, null, tier, models).model;
}

export const roleLabel = (name) => (ROLE_INFO[name] ? ROLE_INFO[name].label : String(name || '').split('-').map((w, i) => (i === 0 ? w.replace(/^./, (c) => c.toUpperCase()) : w)).join(' '));
export const wordCount = (s) => String(s || '').split(/\s+/).filter(Boolean).length;

/** First sentence of a description, for one-line rows. */
export function firstSentence(s = '') {
  const t = String(s).trim();
  const m = /^(.+?[.!?])(\s|$)/.exec(t);
  return m ? m[1] : t;
}

/**
 * usageModel(usage, harness) -> { measured, sessions, dispatches, loads, byHarness[] }
 * usage is { copilot: {dispatches, selected, loads, sessions}, kiro: {...} } from the audit's unused check.
 * An empty object means the audit did not measure it; harness 'all' adds counts across tools (counts, not credits).
 */
export function usageModel(usage = {}, harness = 'all') {
  const entries = Object.entries(usage || {}).filter(([, v]) => v && typeof v === 'object');
  const byHarness = entries.map(([h, v]) => ({ harness: h, label: harnessLabel(h), sessions: v.sessions || 0, dispatches: v.dispatches || 0, selected: v.selected || 0, loads: v.loads || 0 }));
  const pick = harness === 'all' ? byHarness : byHarness.filter((x) => x.harness === harness);
  const sum = (k) => pick.reduce((a, x) => a + x[k], 0);
  return { measured: pick.length > 0, sessions: sum('sessions'), dispatches: sum('dispatches'), selected: sum('selected'), loads: sum('loads'), byHarness };
}

/**
 * teamModel(env, { harness }) -> {
 *   lead, agents[] (lead first, then core roles in ROLE_ORDER, then pack agents), coreCount, packAgentCount,
 *   skills[], harnesses[], measured, noAudit, auditGenerated, packs[], notes[], dispatchBars[], unused{agents, skills}, empty }
 */
export function teamModel(env, { harness = 'all', present = null } = {}) {
  const d = (env && env.data) || {};
  const rawNotes = ((env && env.notes) || []).map(String).filter((n) => !/^Sample data/i.test(n));
  const noAudit = !d.auditGenerated || rawNotes.some((n) => /^usage counts unavailable/i.test(n));
  const rank = (a) => {
    if (a.userInvocable && a.name === 'coordinator') return -1;
    const i = ROLE_ORDER.indexOf(a.name);
    return isTeamPack(a.pack) && i !== -1 ? i : 100;
  };
  const models = { ...DEFAULT_MODELS, ...(d.models || {}) };
  // Only the tools found on this laptop get a model column (VS Code uses GitHub Copilot's files), in the neutral order.
  if (Array.isArray(present) && present.length) {
    const kept = models.tools.filter((tool) => present.some((id) => USAGE_SOURCE[id] === tool));
    models.tools = toolOrder(kept.length ? kept : models.tools);
  } else models.tools = toolOrder(models.tools);
  const rendered = layeredModels(models);
  const agents = (d.agents || []).map((a) => {
    const usage = usageModel(a.usage, harness);
    const agentTier = effectiveTier(a.name, a.tier, models);
    return {
      name: a.name,
      label: roleLabel(a.name),
      pack: a.pack || null,
      core: isTeamPack(a.pack),
      line: (isTeamPack(a.pack) && ROLE_INFO[a.name] ? ROLE_INFO[a.name].line : firstSentence(a.description)),
      description: a.description || '',
      tier: TIER_INFO[a.tier] ? a.tier : null,
      tierInfo: TIER_INFO[a.tier] || null,
      defaultTier: a.tier ?? null,
      effectiveTier: TIER_INFO[agentTier] ? agentTier : null,
      effectiveTierInfo: TIER_INFO[agentTier] || null,
      overridden: !!(models.tierOverrides && Object.prototype.hasOwnProperty.call(models.tierOverrides, a.name)),
      baseTier: baseTier(a.tier, models),
      toolModels: toolOrder(models.tools).map((tool) => {
        const resolved = resolveModel(tool, a.name, agentTier, rendered);
        return { tool, label: harnessLabel(tool), model: resolved.model, source: resolved.source, skipped: resolved.skipped, own: (models.agentModels && models.agentModels[a.name] && models.agentModels[a.name][tool]) || null, applies: toolAppliesTo(tool, a.name) };
      }),
      tools: (a.tools || []).map((t) => ({ id: t, label: TOOL_INFO[t] || t })),
      userInvocable: !!a.userInvocable,
      contract: a.contract || '',
      words: wordCount(a.contract),
      usage,
      unused: usage.measured && usage.sessions === 0 && usage.dispatches === 0,
    };
  }).sort((a, b) => rank(a) - rank(b) || String(a.pack).localeCompare(String(b.pack)) || a.name.localeCompare(b.name));

  // Turned off in Packs: not on the team, but the screen says so and where to turn them back on.
  const turnedOff = (d.turnedOff || []).map(({ name, pack }) => ({ name, label: roleLabel(name), pack }));
  const skills = (d.skills || []).map((s) => {
    const usage = usageModel(s.usage, harness);
    return {
      name: s.name,
      command: `/${s.name}`,
      pack: s.pack || null,
      installed: s.installed !== false,
      description: s.description || '',
      line: firstSentence(s.description),
      usage,
      unused: usage.measured && usage.loads === 0 && usage.sessions === 0,
    };
  }).sort((a, b) => (b.installed - a.installed) || (b.usage.loads - a.usage.loads) || a.name.localeCompare(b.name));

  // Neutral order: by use (sessions and loads, counts not credits), then by name. No tool is first by rule.
  const useByTool = {};
  for (const x of [...(d.agents || []), ...(d.skills || [])]) {
    for (const [h, v] of Object.entries(x.usage || {})) useByTool[h] = (useByTool[h] || 0) + (Number(v && v.sessions) || 0) + (Number(v && v.loads) || 0);
  }
  const harnesses = toolOrder(Object.keys(useByTool), useByTool);
  const lead = agents.find((a) => a.name === 'coordinator') || agents.find((a) => a.userInvocable) || null;
  const others = agents.filter((a) => a !== lead);
  return {
    turnedOff,
    lead,
    agents,
    specialists: others.filter((a) => a.core),
    packAgents: others.filter((a) => !a.core),
    skills,
    harnesses,
    measured: !noAudit && agents.some((a) => a.usage.measured),
    noAudit,
    auditGenerated: d.auditGenerated || null,
    packs: d.packs || [],
    notes: rawNotes.filter((n) => !/^usage counts unavailable: no audit yet/i.test(n)),
    dispatchBars: others.filter((a) => a.usage.dispatches > 0).sort((a, b) => b.usage.dispatches - a.usage.dispatches).map((a) => ({ name: a.name, label: a.label, value: a.usage.dispatches })),
    unused: { agents: agents.filter((a) => a.unused).map((a) => a.name), skills: skills.filter((s) => s.unused && s.installed).map((s) => s.name) },
    empty: agents.length === 0 && skills.length === 0,
    models,
  };
}

/* ---------- The tools the team is installed in (only tools found on this laptop) ---------- */

// How to start the coordinator in each tool. Never a fixed tool list in copy: callers pass the tools found.
const OPEN_COORDINATOR = {
  'claude-code': { how: 'Run /agents and pick', id: 'cairn:coordinator' },
  copilot: { how: 'Pick in the agent picker', id: 'coordinator' },
  vscode: { how: 'Pick in the chat agent picker', id: 'coordinator' },
  kiro: { how: 'Pick in the agent selector', id: 'cairn-coordinator' },
};

/**
 * teamTools(facts) -> [{ id, name, how, agentId }] the tools the team is installed in, by name
 * (no tool first). `facts` = lib/model-tools.mjs toolsFacts(). Unknown facts: [] (say nothing rather than guess).
 */
export function teamTools(facts) {
  if (!facts || !facts.known) return [];
  const ids = facts.configured && facts.configured.length ? facts.configured : facts.present;
  return ids.map((id) => ({ id, name: HARNESS_LABEL[id] || (facts.names && facts.names[id]) || id, series: toolSeries(id), how: (OPEN_COORDINATOR[id] || {}).how || 'Pick', agentId: (OPEN_COORDINATOR[id] || {}).id || 'coordinator' }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
