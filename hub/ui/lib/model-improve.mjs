// What the Improve screen can act on now. The coach drafts a proposal only when asked, so the screen lists
// what Cairn found that nothing drafted yet, and writes the request that asks for it. Pure: audit and
// proposals in (GET /api/audit, GET /api/proposals), view data out.
import { SCENARIO_CATALOG, checkTitle } from './scenarios.mjs';
import { plural } from './format.mjs';

/** One request stays small: the coach reads each finding, and a long list costs credits and focus. */
export const DRAFT_LIMIT = 5;

const findingsOf = (audit) => (Array.isArray(audit?.findings) ? audit.findings : []);
const scenarioOf = (f) => f.evidence?.scenario || f.subject;

/** Failing behaviour checks, weakest first, each with what already happened to a draft for it. */
function failingChecks(audit, proposals) {
  return findingsOf(audit).filter((f) => f.check === 'replay' && f.rule === 'scenario-failing').map((f) => {
    const e = f.evidence || {};
    const id = scenarioOf(f);
    // Waiting wins over decided; among decided ones, the newest tells the story.
    const drafts = proposals.filter((p) => p.evidence?.findingId === f.id)
      .sort((a, b) => (b.status === 'proposed') - (a.status === 'proposed') || String(b.created).localeCompare(String(a.created)));
    const draft = drafts[0] || null;
    const sessions = Array.isArray(e.sessions) ? e.sessions.length + (e.sessionsOmitted || 0) : null;
    return {
      findingId: f.id,
      title: checkTitle(id, e.title),
      proves: SCENARIO_CATALOG[id]?.proves || '',
      pass: e.pass || 0,
      total: (e.pass || 0) + (e.fail || 0),
      rate: typeof e.passRate === 'number' ? e.passRate : null,
      sessions,
      state: !draft ? 'new' : draft.status === 'proposed' ? 'waiting' : draft.status,
      proposalId: draft?.id || null,
    };
  }).sort((a, b) => (a.rate ?? 1) - (b.rate ?? 1));
}

/** Findings a drafted change cannot fix, each with the place that can. */
function elsewhere(audit) {
  const all = findingsOf(audit);
  const count = (test) => all.filter(test).length;
  const unused = count((f) => f.check === 'unused');
  const over = count((f) => f.check === 'budgets' && f.rule === 'over-budget' && f.severity === 'warn');
  const drift = count((f) => f.check === 'drift');
  const twice = count((f) => f.check === 'duplicates');
  return [
    drift ? { id: 'drift', icon: 'setup', text: `${plural(drift, 'installed file')} changed since the install`, label: 'Repair in Setup', to: ['setup'] } : null,
    over ? { id: 'budgets', icon: 'quality', text: `${plural(over, 'file')} over the size limit`, label: 'See in Quality', to: ['quality'] } : null,
    unused ? { id: 'unused', icon: 'pack', text: `${plural(unused, 'agent or skill', 'agents and skills')} not used lately`, label: 'Switch off in Packs', to: ['packs'] } : null,
    twice ? { id: 'duplicates', icon: 'quality', text: `${plural(twice, 'piece')} of repeated text`, label: 'See in Quality', to: ['quality'] } : null,
  ].filter(Boolean);
}

export function improveModel(audit, proposals = []) {
  if (!audit) return null;
  const checks = failingChecks(audit, proposals);
  const notRun = findingsOf(audit).some((f) => f.check === 'replay' && (f.rule === 'replay-not-run' || f.rule === 'replay-unreadable'));
  return {
    generated: audit.generated,
    days: audit.days,
    checks,
    draftable: checks.filter((c) => c.state === 'new'),
    checksNotRun: notRun,
    elsewhere: elsewhere(audit),
  };
}

/**
 * For an accepted proposal drafted from a behaviour check: what the newest audit says about the same check.
 * Null when there is nothing honest to say (not a check, or no audit since the decision).
 */
export function sinceAccepted(proposal, audit) {
  const f = proposal?.evidence;
  if (!audit || f?.check !== 'replay' || proposal.status !== 'accepted' || !(Date.parse(audit.generated) > Date.parse(proposal.decided))) return null;
  const then = f.evidence?.passRate;
  if (typeof then !== 'number') return null;
  const all = findingsOf(audit);
  if (all.some((x) => x.check === 'replay' && x.rule !== 'scenario-failing')) return null;
  const now = all.find((x) => x.id === f.findingId);
  if (!now) return { then, now: null };
  return typeof now.evidence?.passRate === 'number' ? { then, now: now.evidence.passRate } : null;
}

/**
 * The words that ask the coach for drafts. They start like the Create requests, so the chat shows the
 * person's own words (model-author.mjs coachAsk), and name `cairn propose new`, which only records.
 */
export function draftPrompt(checks, wish = '') {
  const lines = checks.slice(0, DRAFT_LIMIT)
    .map((c) => `- ${c.findingId} "${c.title}": followed ${c.pass} of ${c.total} times. Expected: ${c.proves || c.title}`);
  return `Ask the coach to draft improvements from my Cairn audit with Cairn's checks: ${String(wish || '').trim() || 'Draft the smallest fix for each.'}
${lines.join('\n')}
For each finding: draft one short rule, or a skill when it is a procedure, and record it with \`cairn propose new --from-audit <finding-id> --kind <instruction-add|skill-add> --file <draft.md>\`. Do not accept anything: I decide on the Improvements screen.`;
}
