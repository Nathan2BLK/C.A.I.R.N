// View model for the Team screen: /api/agents (docs/hub/API.md).
// Screens never read raw API fields; when the agents contract moves, only this file changes.
// Pure functions only (no DOM), so test/hub-ui-brain-team.test.mjs can run them under Node.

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

export const HARNESS_LABEL = { copilot: 'Copilot', kiro: 'Kiro', vscode: 'VS Code' };
export const harnessLabel = (h) => HARNESS_LABEL[h] || String(h || '').replace(/^./, (c) => c.toUpperCase());

// The packs that make up the shipped Cairn team (the former `team` pack): their agents are the
// "core roles" of the Team screen; agents of any other pack are listed as pack agents.
const TEAM_PACKS = ['core', 'dev', 'creative'];
const isTeamPack = (pack) => TEAM_PACKS.includes(pack);

/** Economic presets and tier/model defaults when the API has not sent a `models` block yet (never thrown). */
export const DEFAULT_MODELS = Object.freeze({ tierOverrides: {}, modelMappings: {}, presets: {}, activePreset: null, tools: ['copilot', 'kiro'], tiers: ['light', 'standard', 'deep'], quotaSuggestion: null });

// Which agents a tool's rendered `model` key actually reaches (adapters/copilot, adapters/kiro):
// Copilot writes one .agent.md per agent, so every role has a model slot; Kiro writes a separate
// chat agent only for the coordinator (specialists are steering files the coordinator applies, with
// no model field of their own), so a Kiro model mapping only ever affects the coordinator's file.
export const TOOL_SCOPE = { copilot: 'all', kiro: 'coordinator' };
export const toolAppliesTo = (tool, agentName) => (TOOL_SCOPE[tool] ?? 'all') === 'all' || agentName === 'coordinator';

/** The tier an agent effectively uses: the user's override (/api/agents `models.tierOverrides`), else the pack default. Mirrors core/config/models.mjs effectiveTier. */
export function effectiveTier(agentName, defaultTier, models) {
  return (models && models.tierOverrides && models.tierOverrides[agentName]) ?? defaultTier ?? null;
}

/** The model id a tool would use for a tier, or null (inherit that tool's own default). Mirrors core/config/models.mjs effectiveModel. */
export function effectiveModel(tool, tier, models) {
  if (!tier) return null;
  return (models && models.modelMappings && models.modelMappings[tool] && models.modelMappings[tool][tier]) ?? null;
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
export function teamModel(env, { harness = 'all' } = {}) {
  const d = (env && env.data) || {};
  const rawNotes = ((env && env.notes) || []).map(String).filter((n) => !/^Sample data/i.test(n));
  const noAudit = !d.auditGenerated || rawNotes.some((n) => /^usage counts unavailable/i.test(n));
  const rank = (a) => {
    if (a.userInvocable && a.name === 'coordinator') return -1;
    const i = ROLE_ORDER.indexOf(a.name);
    return isTeamPack(a.pack) && i !== -1 ? i : 100;
  };
  const models = { ...DEFAULT_MODELS, ...(d.models || {}) };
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
      overridden: !!(models.tierOverrides && models.tierOverrides[a.name]),
      toolModels: models.tools.map((tool) => ({ tool, label: harnessLabel(tool), model: effectiveModel(tool, agentTier, models), applies: toolAppliesTo(tool, a.name) })),
      tools: (a.tools || []).map((t) => ({ id: t, label: TOOL_INFO[t] || t })),
      userInvocable: !!a.userInvocable,
      contract: a.contract || '',
      words: wordCount(a.contract),
      usage,
      unused: usage.measured && usage.sessions === 0 && usage.dispatches === 0,
    };
  }).sort((a, b) => rank(a) - rank(b) || String(a.pack).localeCompare(String(b.pack)) || a.name.localeCompare(b.name));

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

  const harnesses = [...new Set([...(d.agents || []), ...(d.skills || [])].flatMap((x) => Object.keys(x.usage || {})))].sort((a, b) => (a === 'copilot' ? -1 : b === 'copilot' ? 1 : a.localeCompare(b)));
  const lead = agents.find((a) => a.name === 'coordinator') || agents.find((a) => a.userInvocable) || null;
  const others = agents.filter((a) => a !== lead);
  return {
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
