// The guided setup (#/welcome): the first-run path as one step per screen, each done in place.
// Pure parts, tested in node: the steps, their state from the same facts as Home's and Setup's checklist
// (lib/model.mjs onboarding), when it opens by itself, and what the last step sums up. The screen is
// screens/welcome.mjs. Where the person is, is the `guide` key of the hub settings ({ state, step }), so it
// follows their Cairn profile, not one browser.
import { onboarding } from './model.mjs';
import { listPhrase } from './model-tools.mjs';
import { GUIDE_STEPS, GUIDE_IDS, GUIDE_STATES, normalizeGuide } from './guide-steps.mjs';

export { GUIDE_STEPS, GUIDE_IDS, GUIDE_STATES, normalizeGuide };

/**
 * The guide opens by itself once: on a real first run (Cairn is in no tool yet), while it was never opened,
 * and never over a settings file that could not be read (its state could not be kept). Somebody who already
 * installed Cairn, by the terminal or with an older version, is never taken there.
 */
export function shouldOpenGuide(s, overview, { invalidSettings = false, route = 'home' } = {}) {
  if (!s || s.loaded === false || invalidSettings || s.guide) return false;
  if (route !== 'home') return false;
  const h = overview && overview.health;
  return !!h && h.installed === false;
}

/** The line that brings somebody back while the guide is started and they are on another screen. */
export function guideResume(s, route) {
  const g = s && s.guide;
  if (!g || g.state !== 'started' || route === 'welcome') return null;
  const i = Math.max(0, GUIDE_IDS.indexOf(g.step));
  return { step: g.step, label: `Guided setup: step ${i + 1} of ${GUIDE_STEPS.length}, ${GUIDE_STEPS[i].nav.toLowerCase()}` };
}

/**
 * guideModel(facts, ticks, guide, asked) -> { steps[], index, step, first, last, label, doneCount, total, noTool, tools[] }
 * `facts` from onboardingFacts(), `ticks` what only the person can say (the journey store), `guide` the saved
 * state, `asked` the step in the address (#/welcome/<id>). A step is done from what Cairn sees on the laptop,
 * never from having been looked at; the two reading steps count as done once passed.
 */
export function guideModel(facts = {}, ticks = {}, guide = null, asked = null) {
  const o = onboarding(facts, ticks);
  const of = (id) => o.steps.find((s) => s.id === id).status;
  const g = normalizeGuide(guide);
  const at = GUIDE_IDS.includes(asked) ? asked : g ? g.step : GUIDE_IDS[0];
  const index = GUIDE_IDS.indexOf(at);
  const both = of('collect') === 'done' && of('replay') === 'done';
  const status = {
    welcome: index > 0 || (g && g.state === 'done') ? 'done' : 'todo',
    tools: of('check'),
    install: of('install'),
    brain: of('brain'),
    session: of('open'),
    measure: both ? 'done' : ticks.measureSkip ? 'skipped' : 'todo',
    done: g && g.state === 'done' ? 'done' : 'todo',
  };
  const steps = GUIDE_STEPS.map((s, i) => ({ ...s, index: i, status: status[s.id], current: i === index }));
  const work = steps.filter((s) => !s.info);
  return {
    steps, index, step: steps[index], first: index === 0, last: index === steps.length - 1,
    label: `Step ${index + 1} of ${steps.length}`,
    doneCount: work.filter((s) => s.status !== 'todo').length, total: work.length,
    noTool: o.noTool, tools: facts.tools || [], toolNames: listPhrase((facts.tools || []).map((t) => t.name)),
    parts: { collect: of('collect') === 'done', replay: of('replay') === 'done' },
  };
}

/** What the forward button says: a step that is not done can always be passed, and says so. */
export function nextLabel(step) {
  if (!step) return 'Continue';
  if (step.id === 'welcome') return 'Start';
  if (step.id === 'done') return 'Open Home';
  return step.status === 'todo' ? (step.optional ? 'Skip for now' : 'Continue without it') : 'Continue';
}

const SUMMARY = {
  tools: { done: (m) => `${m.toolNames} found on this laptop`, todo: () => 'No AI tool found yet', where: ['setup', 'tools', 'Setup › Your tools'] },
  install: { done: (m) => `The team is installed${m.toolNames ? ` in ${m.toolNames}` : ''}`, todo: () => 'The team is not installed in your tools yet', where: ['setup', 'tools', 'Setup › Your tools'] },
  brain: { done: () => 'Your brain is connected', skipped: () => 'No brain for now: the agents work without one', todo: () => 'No brain connected', where: ['setup', 'brain', 'Setup › Brain'] },
  session: { done: () => 'You started a session with the coordinator', todo: () => 'No session with the coordinator yet', where: ['workspace', null, 'Workspace'] },
  measure: { done: () => 'Usage is counted and the behaviour checks ran', skipped: () => 'Usage and checks left for later', todo: () => 'Usage or the behaviour checks have not run yet', where: ['usage', null, 'Usage and Quality'] },
};

/** The last step: one line per working step, with where it lives afterwards. -> [{ id, kind, text, to: [route, id], where }] */
export function guideSummary(m) {
  return m.steps.filter((s) => SUMMARY[s.id]).map((s) => {
    const row = SUMMARY[s.id];
    const text = (row[s.status] || row.todo)(m);
    return { id: s.id, kind: s.status === 'done' ? 'ok' : s.status === 'skipped' ? 'pending' : 'needs', text, to: row.where.slice(0, 2), where: row.where[2] };
  });
}
