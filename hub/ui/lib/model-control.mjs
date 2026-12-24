// View models of the Control screen: what runs now, what the agents may do, which models they ask for, and
// the lines that say what needs the person. Pure functions over the same data the other screens read.
import { plural } from './format.mjs';
import { isActive, nowLine, trustedUntil } from './model-ws-projects.mjs';
import { LEVELS, levelLabel, minutesLeft, sessionName, stateMeta, toolName } from './model-workspace.mjs';
import { TIER_INFO, effectiveModel, harnessLabel, presetGroups } from './model-team.mjs';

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
  // The ready-made choices of tiers ("Economy: lighter tiers…" -> name and what it does), the one in use first known by `preset`.
  const presets = presetGroups(models).flatMap((group) => group.options).slice(0, 6).map(({ id, title }) => {
    const cut = String(title).indexOf(': ');
    return { id, label: cut === -1 ? title : title.slice(0, cut), hint: cut === -1 ? null : title.slice(cut + 2).replace(/^./, (c) => c.toUpperCase()) };
  });
  return { set, agents: agents.length, tiers, own: Object.keys(models.agentModels || {}).length, presets, preset: models.activePreset || null };
}

const IN_A_TURN = new Set(['working', 'starting', 'needs-you']);
/** The sessions a "stop everything" reaches: the ones in a turn now (working, starting, or asking something). */
export const haltTargets = (workspace) => ((workspace && workspace.sessions) || []).filter((s) => isActive(s) && IN_A_TURN.has(s.status));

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

const HOME_WORDS = {
  now: ['An agent stopped to ask you something. You can answer from Control without opening the session.', 'Answer'],
  rights: ['Until its time runs out, that session does everything without asking. You can stop it from Control.', 'See it'],
};
/**
 * The lines Home does not already know (it has its own for improvements, setup and checks), as Home alerts:
 * sessions waiting for an answer, sessions acting alone, and what the panels raise.
 * @returns {Array<{ id, level, title, message, action: { href, label } }>}
 */
export function signalAlerts(signals = []) {
  return signals.filter((s) => s.from !== 'improve' && s.from !== 'spend').map((s) => {
    const [message, label] = HOME_WORDS[s.from] || ['', 'Open'];
    // `hero`: the words of Home's main button, which stands alone ("Answer 1 session").
    const hero = s.from === 'now' ? `Answer ${s.text.split(' wait')[0]}` : s.from === 'rights' ? 'See it on Control' : null;
    return { id: `signal-${s.from}`, level: s.tone === 'error' ? 'error' : s.tone === 'warn' ? 'warn' : 'attention', title: s.text, message, action: { href: HOME_WORDS[s.from] ? '#/control' : s.href, label, ...(hero ? { hero } : {}) } };
  });
}

/** The go-to keys as the hint shows them after "g": [{ key, label }], rail order, only the screens that show now. */
export const goKeys = (routes = [], shown = () => true) => routes.filter((r) => r.key && shown(r)).map((r) => ({ key: r.key, label: r.short || r.label, group: r.group }));

const TONE_RANK = { error: 0, attention: 1, warn: 2 };
/** The lines of Needs you, the most pressing first: what failed, what waits for the person, what to watch. Equals keep their order. */
export const bySeverity = (signals = []) => signals.map((s, i) => [s, i])
  .sort((a, b) => (TONE_RANK[a[0].tone] ?? 3) - (TONE_RANK[b[0].tone] ?? 3) || a[1] - b[1]).map(([s]) => s);

/** Control's own tiles, in page order, as the line of parts names them. */
export const OWN_PARTS = Object.freeze([
  Object.freeze({ id: 'now', title: 'Now', icon: 'pulse' }), Object.freeze({ id: 'rights', title: 'Rights', icon: 'shield' }),
  Object.freeze({ id: 'models', title: 'Models', icon: 'spark' }), Object.freeze({ id: 'spend', title: 'Spend', icon: 'usage' }),
]);

/**
 * The parts of Control on one line, in page order: each with the most pressing mark of what it raised, how many
 * lines it raised and the first one in words. `panels`: the shown panels ({ id, title, icon?, Page? }).
 */
export function glanceModel(signals = [], panels = []) {
  const parts = [...OWN_PARTS.map((p) => ({ ...p, page: false })), ...panels.map((p) => ({ id: p.id, title: p.title, icon: p.icon || null, page: !!p.Page }))];
  return parts.map((part) => {
    const raised = bySeverity(signals.filter((s) => s.from === part.id));
    return { ...part, tone: raised.length ? raised[0].tone : null, count: raised.length, why: raised.length ? raised[0].text : null };
  });
}
