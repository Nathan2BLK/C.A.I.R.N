// Cost by agent, shared by the hub server (GET /api/usage `byAgent`, over every session of the window)
// and the Usage screen (fallback over the listed sessions for an older server). Pure, no DOM.
//
// A session's cost first goes to the agent it ran as; each hand-off whose cost the tool recorded moves
// that share to the agent called (never more than what is left), so a coordinator that dispatches
// others is not charged for their work. Hand-offs are counted per agent called.
//
// A session without an agent is one of three things, never merged:
// - '(default)': its log was read and no agent was picked (the tool's own default chat);
// - '(dropped)': an agent was picked at start but the tool dropped it before the first message, so the
//   session ran as the default chat (Copilot: github/copilot-cli#5124, untrusted folder);
// - '(unknown)': no session summary for it, so the agent is not known: its session folder was removed from
//   this computer, or the Cairn that last collected did not read that tool's sessions (the Usage screen says
//   so and asks to update Cairn and run Collect: model-usage.mjs, unknownAgentLabel).

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// What one hand-off cost, in the session's own unit, when the tool recorded it: Copilot writes the exact
// nano-AIU of each sub-agent run; Claude Code reports the sub-agent's total tokens. Kiro runs a sub-agent in a
// session of its own: when the hand-off could be linked to it, c.cost holds that session's cost by unit
// (hub/usage.mjs). null: not recorded (the cost stays with the caller).
function callCost(c, unit) {
  if (c.cost && num(c.cost[unit]) !== null) return c.cost[unit];
  if (unit === 'nano_aiu' && num(c.aiuNano) !== null) return num(c.aiuNano);
  if (unit === 'token' && num(c.tokens) !== null) return num(c.tokens);
  return null;
}

/** The bucket key of a session: its agent, '(dropped)', '(default)' or '(unknown)'. */
export function agentKey(s) {
  if (s.agent) return s.agent;
  if (s.transcript === false) return '(unknown)';
  return s.droppedAgent ? '(dropped)' : '(default)';
}

/**
 * agentCostRows(sessions) -> [{ key, rows, sessions, dispatches, called, cost: {unit: value}, harnesses: {harness: sessions},
 * dropped: {agent: sessions} }]. `sessions`: { agent, droppedAgent?, transcript (false = no log), harness, rows,
 * dispatches, cost: {unit: value}, calls: [{ agent, aiuNano, tokens }] }.
 */
export function agentCostRows(sessions = []) {
  const map = new Map();
  const entry = (key) => {
    if (!map.has(key)) map.set(key, { key, rows: 0, sessions: new Set(), dispatches: 0, called: 0, cost: {}, harnesses: {}, dropped: {} });
    return map.get(key);
  };
  sessions.forEach((s, index) => {
    const main = entry(agentKey(s));
    if (!main.sessions.has(index) && s.harness) main.harnesses[s.harness] = (main.harnesses[s.harness] || 0) + 1;
    main.sessions.add(index); main.rows += s.rows || 0; main.dispatches += s.dispatches || 0;
    if (main.key === '(dropped)') main.dropped[s.droppedAgent] = (main.dropped[s.droppedAgent] || 0) + 1;
    const left = {};
    for (const [u, v] of Object.entries(s.cost || {})) left[u] = num(v) || 0;
    for (const c of s.calls || []) {
      if (!c.agent || c.agent === s.agent) continue;
      const sub = entry(c.agent);
      sub.sessions.add(index); sub.called += 1;
      for (const u of Object.keys(left)) {
        const cost = callCost(c, u);
        if (cost === null || cost <= 0) continue;
        const moved = Math.min(cost, left[u]);
        left[u] -= moved;
        sub.cost[u] = (sub.cost[u] || 0) + moved;
      }
    }
    for (const [u, v] of Object.entries(left)) main.cost[u] = (main.cost[u] || 0) + v;
  });
  return [...map.values()].map((e) => ({ ...e, sessions: e.sessions.size }));
}
