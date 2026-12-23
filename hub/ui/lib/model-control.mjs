// View models of the Control screen: what runs now, what the agents may do, which models they ask for, and
// the lines that say what needs the person. Pure functions over the same data the other screens read.
import { plural } from './format.mjs';
import { isActive, nowLine, trustedUntil } from './model-ws-projects.mjs';
import { LEVELS, levelLabel, minutesLeft, sessionName, stateMeta, toolName } from './model-workspace.mjs';
import { TIER_INFO, effectiveModel, harnessLabel } from './model-team.mjs';

const RANK = { 'needs-you': 0, working: 1, starting: 1, ready: 2 };
const at = (s) => String(s.updatedAt || s.startedAt || '');

/**
 * What runs now: the sessions whose tool still runs, what needs an answer first.
 * @returns {{ active, needs, working, rows: Array<{ id, name, tool, agent, status, word, tone, line, level }>, more, limit }}
 */
export function nowModel(workspace, { max = 4 } = {}) {
  const sessions = ((workspace && workspace.sessions) || []).filter(isActive)
    .sort((a, b) => (RANK[a.status] ?? 3) - (RANK[b.status] ?? 3) || at(b).localeCompare(at(a)));
  const rows = sessions.slice(0, max).map((s) => {
    const meta = stateMeta(s.status);
    return { id: s.id, name: sessionName(s), tool: toolName(s.tool), agent: s.agentName || 'coordinator', status: s.status, word: meta.word, tone: meta.tone, line: nowLine(s), level: levelLabel(s.mode) };
  });
  return {
    active: sessions.length,
    needs: sessions.filter((s) => s.status === 'needs-you').length,
    working: sessions.filter((s) => s.status === 'working' || s.status === 'starting').length,
    rows, more: Math.max(0, sessions.length - rows.length),
    limit: (workspace && workspace.limits && workspace.limits.live) || null,
  };
}

/**
 * What the agents may do: the running sessions by level of autonomy, and the ones that act alone for a while.
 * @returns {{ levels: Array<{ value, label, hint, count }>, trusted: Array<{ id, name, minutes }>, total }}
 */
export function rightsModel(workspace, now = new Date()) {
  const sessions = ((workspace && workspace.sessions) || []).filter(isActive);
  const offered = (workspace && workspace.levels) || [];
  const levels = LEVELS.filter((l) => offered.includes(l.value) || sessions.some((s) => (s.mode || 'ask') === l.value))
    .map((l) => ({ ...l, count: sessions.filter((s) => (s.mode || 'ask') === l.value).length }));
  const trusted = sessions.filter((s) => trustedUntil(s, now)).map((s) => ({ id: s.id, name: sessionName(s), minutes: minutesLeft(s.trustUntil, now) }));
  return { levels, trusted, total: sessions.length };
}

/**
 * Which model each kind of work asks for: one row per tier, with how many agents ask for it and the model
 * each tool then uses (null = the tool's own default).
 * @returns {{ set, agents, tiers: Array<{ id, label, hint, agents, models: Array<{ tool, label, model }> }>, own }}
 */
export function modelsModel(agentsData) {
  const agents = (agentsData && agentsData.agents) || [];
  const models = (agentsData && agentsData.models) || {};
  const tools = models.tools || [];
  const sets = models.packTierSets || [];
  const set = models.tierSet ? ((sets.find((x) => x.id === models.tierSet) || {}).title || models.tierSet) : null;
  const tiers = Object.entries(TIER_INFO).map(([id, info]) => ({
    id, label: info.label, hint: info.hint,
    agents: agents.filter((a) => ((models.tierOverrides || {})[a.name] || a.tier) === id).length,
    models: tools.map((tool) => ({ tool, label: harnessLabel(tool), model: effectiveModel(tool, id, models) })),
  }));
  return { set, agents: agents.length, tiers, own: Object.keys(models.agentModels || {}).length };
}

/**
 * The lines of what needs the person, from what Cairn already knows: sessions waiting for an answer, sessions
 * acting alone, improvements to review, a tool close to its limit. Panels add theirs (panels/index.mjs).
 * @returns {Array<{ from, tone, text, href }>}
 */
export function ownSignals({ workspace = null, pending = 0, meters = [] } = {}, now = new Date()) {
  const out = [];
  const n = nowModel(workspace);
  if (n.needs) out.push({ from: 'now', tone: 'attention', text: `${plural(n.needs, 'session')} ${n.needs === 1 ? 'waits' : 'wait'} for your answer`, href: '#/workspace' });
  const trusted = rightsModel(workspace, now).trusted;
  if (trusted.length) out.push({ from: 'rights', tone: 'warn', text: `${plural(trusted.length, 'session')} ${trusted.length === 1 ? 'acts' : 'act'} without asking you`, href: '#/workspace' });
  if (pending) out.push({ from: 'improve', tone: 'attention', text: `${plural(pending, 'improvement')} ${pending === 1 ? 'waits' : 'wait'} for your review`, href: '#/improvements' });
  for (const m of meters) {
    if (m.tone !== 'error' && m.tone !== 'warn') continue;
    // Over the limit now, or on the way to it: the forecast is the news when today's share is still low.
    const ahead = typeof m.projPct === 'number' && typeof m.pct === 'number' && m.projPct > m.pct;
    out.push({ from: 'spend', tone: m.tone, text: ahead ? `${m.name} is on the way to ${Math.round(m.projPct * 100)}% of its limit` : `${m.name} is at ${m.figure} of its limit`, href: '#/usage' });
  }
  return out;
}
