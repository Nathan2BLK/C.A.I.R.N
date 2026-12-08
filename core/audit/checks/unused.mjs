import { shortName } from '../../transcripts/copilot.mjs';
import { finding, notRun, ran } from '../finding.mjs';

function bump(map, name, field, session) {
  if (!name) return;
  const entry = map.get(name) ?? { dispatches: 0, selected: 0, loads: 0, sessions: new Set() };
  entry[field] += 1;
  entry.sessions.add(session);
  map.set(name, entry);
}

// Per-name counts from normalized sessions (Copilot or Kiro): dispatches (task tool), selections
// (selected custom agent, how the coordinator is used) and skill loads. Names and counts only.
export function usageCounts(sessions) {
  const agents = new Map();
  const skills = new Map();
  for (const session of sessions) {
    for (const dispatch of session.dispatches) bump(agents, shortName(dispatch.agent), 'dispatches', session.id);
    const selected = new Set([...(session.selectedAgents ?? []), session.agent, ...session.turns.map(({ agent }) => agent)]
      .filter(Boolean).map(shortName));
    for (const name of selected) bump(agents, name, 'selected', session.id);
    for (const load of session.skills) bump(skills, shortName(load.skill), 'loads', session.id);
  }
  const plain = (map) => Object.fromEntries([...map.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([name, { sessions, ...counts }]) => [name, { ...counts, sessions: sessions.size }]));
  return { agents: plain(agents), skills: plain(skills) };
}

const LABELS = { copilot: 'Copilot', kiro: 'Kiro' };

// Copilot subjects stay "<kind>:<pack>/<name>" so saved finding ids remain stable;
// other harnesses append "@<harness>" so each harness has its own finding id.
export function auditUnused({ items, transcripts, days, harness = 'copilot' }) {
  const { sessions, report } = transcripts;
  const label = LABELS[harness] ?? harness;
  if (!report.exists) return notRun('unused', `no ${label} transcripts at ${report.root}`, { harness });
  if (report.read === 0) return notRun('unused', `no ${label} session was written in the last ${days} day(s) under ${report.root}`, { harness });
  const usage = usageCounts(sessions);
  // Only names Cairn ships or the user installed are reported; any other transcript value is just counted.
  const known = (kind, counts) => {
    const names = new Set(items.filter((item) => item.kind === kind).map(({ name }) => name));
    const entries = Object.entries(counts);
    return { counts: Object.fromEntries(entries.filter(([name]) => names.has(name))), unrecognized: entries.filter(([name]) => !names.has(name)).length };
  };
  const agentUsage = known('agent', usage.agents);
  const skillUsage = known('skill', usage.skills);
  const findings = [];
  for (const item of items.filter(({ installed }) => installed)) {
    const counts = (item.kind === 'agent' ? usage.agents : usage.skills)[item.name];
    if (counts) continue;
    const how = item.kind === 'agent' ? 'dispatched or selected' : 'loaded';
    findings.push(finding('unused', `${item.kind}-unused`, 'info', `${item.kind}:${item.pack}/${item.name}${harness === 'copilot' ? '' : `@${harness}`}`,
      `${item.kind === 'agent' ? 'Agent' : 'Skill'} "${item.name}" (pack ${item.pack}) was never ${how} in ${report.read} ${label} session(s) over ${days} day(s).`,
      { kind: item.kind, name: item.name, pack: item.pack, harness, sessionsScanned: report.read, days }));
  }
  const installed = items.filter(({ installed: on }) => on);
  return { harness, ...ran('unused', findings, {
    sessions: {
      read: report.read,
      skippedBeforeSince: report.skippedBeforeSince,
      missingEvents: report.missingEvents,
      unreadable: report.unreadable.length,
      malformedLines: report.malformedLines,
    },
    agents: { installed: installed.filter(({ kind }) => kind === 'agent').length, unused: findings.filter(({ rule }) => rule === 'agent-unused').length },
    skills: { installed: installed.filter(({ kind }) => kind === 'skill').length, unused: findings.filter(({ rule }) => rule === 'skill-unused').length },
    usage: { agents: agentUsage.counts, skills: skillUsage.counts },
    unrecognized: { agents: agentUsage.unrecognized, skills: skillUsage.unrecognized },
  }) };
}
