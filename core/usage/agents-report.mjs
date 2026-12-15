// `cairn usage agents`: why each recent session lands under an agent, the default chat or "dropped",
// read with the same readers the hub uses. Prints counts and agent names only: never message text,
// prompts, tool arguments, file paths or session titles. Made to be pasted in a bug report.
import { readClaudeSessions } from '../transcripts/claude-code.mjs';
import { readCopilotSessions, isZeroUsage } from '../transcripts/copilot.mjs';
import { readKiroSessions } from '../transcripts/kiro.mjs';
import { shortName } from '../transcripts/copilot.mjs';

export const AGENTS_REPORT_SCHEMA = 'cairn.usage-agents/1';

const bump = (map, key, by = 1) => { map[key] = (map[key] ?? 0) + by; };
const sorted = (map) => Object.fromEntries(Object.entries(map).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));

function harnessView(sessions, report) {
  const view = {
    read: sessions.length,
    root: report?.exists ? 'found' : 'missing',
    byAgent: {},
    // How the agent was found, per session (a session can count in several).
    evidence: {},
    dropped: {},
    switched: 0,
    zeroUsage: 0,
    duplicateFiles: report?.duplicateFiles ?? 0,
    dispatchesTo: {},
  };
  for (const session of sessions) {
    bump(view.byAgent, session.agent ? shortName(session.agent) : session.droppedAgent ? '(default: agent dropped)' : '(default chat)');
    if (session.droppedAgent) bump(view.dropped, shortName(session.droppedAgent));
    const turnAgents = new Set(session.turns.map((turn) => turn.agent ?? null));
    if (turnAgents.size > 1) view.switched += 1;
    if (isZeroUsage(session)) view.zeroUsage += 1;
    for (const [kind, count] of Object.entries(session.agentEvidence ?? {})) if (count > 0) bump(view.evidence, kind);
    if (session.harness === 'claude-code' && session.agent) bump(view.evidence, 'agent-setting');
    if (session.harness === 'kiro' && session.agent) bump(view.evidence, 'agentMode');
    for (const dispatch of session.dispatches) bump(view.dispatchesTo, dispatch.agent ? shortName(dispatch.agent) : '(unknown)');
  }
  view.byAgent = sorted(view.byAgent);
  view.evidence = sorted(view.evidence);
  view.dropped = sorted(view.dropped);
  view.dispatchesTo = sorted(view.dispatchesTo);
  return view;
}

/** agentsReport({ roots, since, now }) -> { schema, generated, since, harnesses: { copilot, 'claude-code', kiro }, hints[] } */
export function agentsReport({ roots, since, now = new Date() }) {
  const copilot = roots.copilot ? readCopilotSessions({ root: roots.copilot, since }) : null;
  const claude = roots.claudeCode ? readClaudeSessions({ root: roots.claudeCode, since }) : null;
  const kiro = roots.kiro ? readKiroSessions({ root: roots.kiro, since }) : null;
  const harnesses = {};
  if (copilot) harnesses.copilot = harnessView(copilot.sessions, copilot.report);
  if (claude) harnesses['claude-code'] = harnessView(claude.sessions, claude.report);
  if (kiro) harnesses.kiro = harnessView(kiro.sessions, kiro.report);
  const hints = [];
  const cp = harnesses.copilot;
  if (cp && Object.keys(cp.dropped).length > 0) {
    hints.push(`Copilot dropped the agent picked at start in ${Object.values(cp.dropped).reduce((a, b) => a + b, 0)} session(s): they ran as the default chat. Trust the project folder in Copilot, or pick the agent again with /agent after the session starts (github/copilot-cli#5124).`);
  }
  if (cp && (cp.evidence.delegated ?? 0) > 0 && (cp.evidence.selected ?? 0) === 0) {
    hints.push('Copilot logged agents only while delegating: an agent picked in the VS Code Chat panel is not applied there (microsoft/vscode#343405). The Agent view applies it.');
  }
  const cc = harnesses['claude-code'];
  if (cc && cc.read > 0 && !(cc.evidence['agent-setting'] > 0)) {
    hints.push('No Claude Code session ran as the coordinator: start Claude Code with `claude --agent cairn:coordinator`, or set "agent": "cairn:coordinator" in ~/.claude/settings.json.');
  }
  return { schema: AGENTS_REPORT_SCHEMA, generated: now.toISOString(), since: since ? since.toISOString() : null, harnesses, hints };
}

export function formatAgentsReport(report) {
  const lines = [`Agents in recent sessions${report.since ? ` (since ${report.since.slice(0, 10)})` : ''}`];
  for (const [harness, view] of Object.entries(report.harnesses)) {
    lines.push('', `${harness}: ${view.read} session(s) read${view.root === 'missing' ? ' (no session folder found)' : ''}`);
    for (const [agent, count] of Object.entries(view.byAgent)) lines.push(`  ${String(count).padStart(5)}  ${agent}`);
    if (Object.keys(view.evidence).length) lines.push(`  found by: ${Object.entries(view.evidence).map(([k, v]) => `${k} ${v}`).join(', ')}`);
    if (view.switched) lines.push(`  sessions that switched agent: ${view.switched}`);
    if (view.zeroUsage) lines.push(`  sessions with no model call: ${view.zeroUsage}`);
    if (view.duplicateFiles) lines.push(`  session files found twice (counted once): ${view.duplicateFiles}`);
    if (Object.keys(view.dispatchesTo).length) lines.push(`  hand-offs to: ${Object.entries(view.dispatchesTo).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  }
  if (report.hints.length) lines.push('', ...report.hints.map((hint) => `- ${hint}`));
  return `${lines.join('\n')}\n`;
}
