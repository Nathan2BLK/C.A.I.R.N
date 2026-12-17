// `cairn usage agents`: why each recent session lands under an agent, the default chat or "dropped",
// read with the same readers the hub uses. Prints counts and agent names only: never message text,
// prompts, tool arguments, file paths or session titles. Made to be pasted in a bug report.
import { readClaudeSessions } from '../transcripts/claude-code.mjs';
import { readCopilotSessions, isZeroUsage } from '../transcripts/copilot.mjs';
import { readKiroCliSessions, readKiroSessions } from '../transcripts/kiro.mjs';
import { shortName } from '../transcripts/copilot.mjs';

export const AGENTS_REPORT_SCHEMA = 'cairn.usage-agents/1';

const bump = (map, key, by = 1) => { map[key] = (map[key] ?? 0) + by; };
const sorted = (map) => Object.fromEntries(Object.entries(map).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));

const traceWord = (entry) => {
  const type = entry.type.replace(/^subagent\./, '').replace(/^session\./, '');
  const flags = [entry.agentId && 'agentId', entry.openTasks && 'task open', entry.delegated && 'delegated', entry.beforeFirstMessage === false && 'after a message'].filter(Boolean);
  return `${type}${entry.name ? ` ${entry.name}` : ''}${flags.length ? ` [${flags.join(', ')}]` : ''}`;
};

// Why sessions land where they do, as shapes counted over sessions: event types, agent names, flags,
// Copilot's field names and tag names. A tag name is shown only when 3 or more sessions have it, so a
// tag someone typed in one message never appears; the same holds for the names in a session folder.
function explainView(sessions) {
  const groups = {};
  for (const session of sessions) {
    if (isZeroUsage(session)) continue;
    const group = session.agent ? shortName(session.agent) : session.droppedAgent ? '(default: agent dropped)' : '(default chat)';
    const view = groups[group] ??= { sessions: 0, traces: {}, startKeys: {}, startValues: {}, tags: {}, eventTypes: {}, agentFields: {}, folder: {}, traceMessages: {}, modes: {}, instructionFields: {}, instructionAgents: {} };
    view.sessions += 1;
    // Default-chat groups show the whole kept trace (12 events): the event that lost the agent is often late.
    const trace = session.agentTrace?.length ? session.agentTrace.slice(0, session.agent ? 6 : 12).map(traceWord).join(' > ') : '(no agent event)';
    bump(view.traces, trace);
    const typed = session.turns.filter((turn) => turn.origin === 'user');
    const size = view.traceMessages[trace] ??= { typed: 0, underAgent: 0, nanoAiu: 0 };
    size.typed += typed.length;
    size.underAgent += typed.filter((turn) => turn.agent).length;
    size.nanoAiu += session.shutdown?.totalNanoAiu ?? 0;
    for (const value of session.modeValues ?? []) bump(view.modes, value);
    for (const field of session.instructionFields ?? []) bump(view.instructionFields, field);
    for (const name of session.instructionAgents ?? []) bump(view.instructionAgents, name);
    const shape = session.startShape;
    bump(view.startKeys, shape ? [...shape.keys, ...(shape.contextKeys ?? []).map((key) => `context.${key}`)].join(',') || '(empty)' : '(no session.start)');
    for (const [key, value] of Object.entries(shape?.values ?? {})) bump(view.startValues, `${key}=${value}`);
    for (const tag of session.injectedTags ?? []) bump(view.tags, tag);
    for (const type of session.eventTypes ?? []) bump(view.eventTypes, type);
    for (const field of session.agentFields ?? []) bump(view.agentFields, field);
    for (const name of session.folderShape ?? []) bump(view.folder, name);
  }
  for (const view of Object.values(groups)) {
    view.traces = Object.fromEntries(Object.entries(sorted(view.traces)).slice(0, 8));
    view.startKeys = Object.fromEntries(Object.entries(sorted(view.startKeys)).slice(0, 4));
    view.startValues = sorted(view.startValues);
    view.traceMessages = Object.fromEntries(Object.keys(view.traces).map((trace) => [trace, view.traceMessages[trace]]));
    view.modes = Object.fromEntries(Object.entries(sorted(view.modes)).slice(0, 30));
    view.instructionFields = sorted(view.instructionFields);
    view.instructionAgents = sorted(view.instructionAgents);
    view.eventTypes = Object.fromEntries(Object.entries(sorted(view.eventTypes)).slice(0, 60));
    view.agentFields = Object.fromEntries(Object.entries(sorted(view.agentFields)).slice(0, 40));
    view.folder = Object.fromEntries(Object.entries(sorted(view.folder)).filter(([, count]) => count >= 3).slice(0, 60));
    view.tags = sorted(Object.fromEntries(Object.entries(view.tags).filter(([, count]) => count >= 3)));
  }
  return groups;
}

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
    if (session.harness === 'kiro' && session.agent) bump(view.evidence, session.cli ? 'cli session file' : 'agentMode');
    for (const dispatch of session.dispatches) bump(view.dispatchesTo, dispatch.agent ? shortName(dispatch.agent) : '(unknown)');
  }
  view.byAgent = sorted(view.byAgent);
  view.evidence = sorted(view.evidence);
  view.dropped = sorted(view.dropped);
  view.dispatchesTo = sorted(view.dispatchesTo);
  return view;
}

/** agentsReport({ roots, since, now }) -> { schema, generated, since, harnesses: { copilot, 'claude-code', kiro }, hints[] } */
export function agentsReport({ roots, since, now = new Date(), explain = false }) {
  const copilot = roots.copilot ? readCopilotSessions({ root: roots.copilot, since }) : null;
  const claude = roots.claudeCode ? readClaudeSessions({ root: roots.claudeCode, since }) : null;
  const kiro = roots.kiro ? readKiroSessions({ root: roots.kiro, since }) : null;
  const harnesses = {};
  if (copilot) harnesses.copilot = harnessView(copilot.sessions, copilot.report);
  if (copilot && explain) harnesses.copilot.explain = explainView(copilot.sessions);
  if (claude) harnesses['claude-code'] = harnessView(claude.sessions, claude.report);
  // Kiro CLI sessions have usage rows but no transcript: only the agent their file names is read.
  const kiroCli = roots.kiro ? readKiroCliSessions({ root: roots.kiro, since }) : null;
  if (kiro) harnesses.kiro = harnessView([...kiro.sessions, ...(kiroCli?.sessions ?? [])], kiro.report);
  if (kiro && kiroCli) {
    harnesses.kiro.cli = { read: kiroCli.read, withAgent: kiroCli.withAgent };
    if (explain) {
      const fields = {};
      for (const session of kiroCli.sessions) for (const field of session.cliShape ?? []) bump(fields, field);
      harnesses.kiro.cli.fields = Object.fromEntries(Object.entries(sorted(fields)).slice(0, 80));
    }
  }
  const hints = [];
  const cp = harnesses.copilot;
  if (cp && Object.keys(cp.dropped).length > 0) {
    hints.push(`Copilot dropped the agent picked at start in ${Object.values(cp.dropped).reduce((a, b) => a + b, 0)} session(s): they ran as the default chat. Trust the project folder in Copilot, or pick the agent again with /agent after the session starts (github/copilot-cli#5124).`);
  }
  if (cp && (cp.evidence.removedMidSession ?? 0) > 0) {
    hints.push(`Copilot removed the agent in the middle of ${cp.evidence.removedMidSession} session(s), often right after a resumed session: the messages typed after that ran as the default chat. After reopening a session, check the agent shown by Copilot and pick it again if it is gone.`);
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
    if (view.cli?.read) lines.push(`  Kiro CLI sessions: ${view.cli.read}, agent named in ${view.cli.withAgent}`);
    if (view.cli?.fields && Object.keys(view.cli.fields).length) lines.push(`  Kiro CLI session file fields: ${Object.entries(view.cli.fields).map(([k, v]) => `${k} ${v}`).join(', ')}`);
    for (const [group, explained] of Object.entries(view.explain ?? {})) {
      lines.push('', `  ${group}: ${explained.sessions} session(s) with model calls`);
      lines.push('    agent events (sessions, then the messages you typed in them, how many ran under an agent, AIU at shutdown):');
      for (const [trace, count] of Object.entries(explained.traces)) {
        const size = explained.traceMessages?.[trace];
        lines.push(`      ${String(count).padStart(4)}  ${trace}${size ? `  (typed ${size.typed}, under an agent ${size.underAgent}, ${Math.round(size.nanoAiu / 1e7) / 100} AIU)` : ''}`);
      }
      lines.push('    session.start fields:');
      for (const [keys, count] of Object.entries(explained.startKeys)) lines.push(`      ${String(count).padStart(4)}  ${keys}`);
      if (Object.keys(explained.startValues).length) lines.push(`    session.start values: ${Object.entries(explained.startValues).map(([k, v]) => `${k} ${v}`).join(', ')}`);
      const listed = (title, map) => { if (Object.keys(map ?? {}).length) lines.push(`    ${title}: ${Object.entries(map).map(([k, v]) => `${k} ${v}`).join(', ')}`); };
      listed('event types (sessions that have them)', explained.eventTypes);
      listed('fields naming an agent or a mode', explained.agentFields);
      listed('session folder', explained.folder);
      listed('mode values', explained.modes);
      listed('fields of the session instructions', explained.instructionFields);
      listed('Cairn agent files found in the session instructions', explained.instructionAgents);
      if (Object.keys(explained.tags).length) lines.push(`    tags before the first messages: ${Object.entries(explained.tags).map(([k, v]) => `${k} ${v}`).join(', ')}`);
    }
  }
  if (report.hints.length) lines.push('', ...report.hints.map((hint) => `- ${hint}`));
  return `${lines.join('\n')}\n`;
}
