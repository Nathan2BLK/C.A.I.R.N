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
  const { seen } = o.steps.find((s) => s.id === 'open');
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
  const steps = GUIDE_STEPS.map((s, i) => ({ ...s, index: i, status: status[s.id], current: i === index, ...(s.id === 'session' ? { seen } : {}) }));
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
export function guideSummary(m, backup = null) {
  const rows = m.steps.filter((s) => SUMMARY[s.id]).map((s) => {
    const row = SUMMARY[s.id];
    const text = (row[s.status] || row.todo)(m);
    return { id: s.id, kind: s.status === 'done' ? 'ok' : s.status === 'skipped' ? 'pending' : 'needs', text, to: row.where.slice(0, 2), where: row.where[2] };
  });
  // With a brain connected, its backup is said too: a brain on one computer only is one disk away from gone.
  const at = rows.findIndex((r) => r.id === 'brain');
  if (backup && backup.stage !== 'unknown' && at >= 0 && rows[at].kind === 'ok') {
    rows.splice(at + 1, 0, { id: 'backup', kind: backup.stage === 'done' ? 'ok' : backup.stage === 'attention' ? 'needs' : 'pending',
      text: backup.stage === 'done' ? `Your brain is backed up to ${backup.repo || 'its repository'}` : backup.stage === 'remote' ? 'Your brain is on this computer only: no backup yet' : `Brain backup: ${backup.text}`,
      to: ['welcome', 'brain'], where: backup.stage === 'done' ? 'See it' : 'Back it up' });
  }
  return rows;
}
/* ---------- Step 4: a first brain made here, and its backup ---------- */

const BRAIN_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const NEW_BRAIN_NAME = 'my-brain';

/** A typed name as a folder name Cairn accepts: "My Brain" -> "my-brain". */
export function brainNameFrom(text) {
  return String(text || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

/** The templates a first brain can start from: usable ones, the personal one first. */
export function brainStarts(env, { own = false } = {}) {
  // Templates from packs (the person's own, made in Team › Create) are listed when Create shows.
  const list = ((env && env.data && env.data.templates) || []).filter((t) => t.usable !== false && (own || !t.pack));
  const order = ['life', 'base', 'work', 'product'];
  const rank = (t) => (order.includes(t.id) ? order.indexOf(t.id) : order.length);
  return list.slice().sort((a, b) => rank(a) - rank(b)).map((t) => ({
    id: t.id, title: t.title || t.id, description: t.description || '', personal: t.id === 'life', pack: t.pack || null, shipped: !t.pack,
    folders: (t.zones || []).map((z) => z.title || z.folder),
  }));
}

/** The config-vault request that makes a new brain: { params } or { error } in plain words. */
export function brainCreateRequest({ template, name, owner } = {}) {
  if (!template) return { error: 'Choose what the brain starts from first.' };
  const n = String(name || '').trim() || NEW_BRAIN_NAME;
  if (!BRAIN_NAME.test(n)) return { error: `“${n}” cannot be a folder name here: use lowercase letters, digits and dashes${brainNameFrom(n) ? `, for example ${brainNameFrom(n)}` : ''}.` };
  const o = String(owner || '').trim().slice(0, 80);
  return { params: { template, name: n, ...(o ? { owner: o } : {}) } };
}

/** The brain-remote request that has the GitHub CLI make a private repository for the main brain: { params } or { error }. */
export function backupCreateRequest(name) {
  const n = brainNameFrom(name) || NEW_BRAIN_NAME;
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(n)) return { error: 'Give the repository a name with lowercase letters, digits and dashes.' };
  return { params: { id: 'own', create: true, name: n } };
}

/** What the GitHub step offers, from GET /api/github: 'create' (signed in), 'signin', 'install' or 'unknown'. */
export function githubOffer(env) {
  const gh = env && env.data && env.data.gh;
  if (!gh) return { mode: 'unknown', login: null, hint: null };
  if (gh.signedIn) return { mode: 'create', login: gh.login, hint: null };
  return { mode: gh.installed ? 'signin' : 'install', login: null, hint: gh.hint || null };
}

/** The brain-remote request for the main brain: { params } or { error }. */
export function backupRequest(repo) {
  const r = String(repo || '').trim();
  if (!r) return { error: 'Type the repository you just made: owner/name, as GitHub shows it.' };
  if (/^https?:\/\/[^/@\s]+@/i.test(r)) return { error: 'Remove the user name or token from the address: git signs in with your credential manager, and Cairn never keeps a password.' };
  if (!/^(https:\/\/|[A-Za-z0-9_.-]+@)[^\s]+$/.test(r) && !/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(r)) return { error: `${r} does not look like a repository. Give owner/name (GitHub) or its https address.` };
  return { params: { id: 'own', repo: r } };
}

const repoWord = (url) => {
  const m = /^(?:https?:\/\/|ssh:\/\/)?(?:[^@/\s]+@)?([A-Za-z0-9.-]+)[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(String(url || '').trim());
  return m ? (/(^|\.)github\.com$/i.test(m[1]) ? `${m[2]}/${m[3]}` : `${m[1]}/${m[2]}/${m[3]}`) : (url || null);
};

/**
 * Where the main brain's backup stands, from GET /api/brain/brains: which of the three steps (make the
 * repository, tell Cairn where it is, send the first backup) is done, and the one to do now.
 * stage: 'unknown' (no brain read yet), 'remote' (no remote yet), 'push' (remote set, notes not all sent),
 * 'done' (everything is on the remote), 'attention' (the remote is ahead or diverged: the Backup tab).
 */
export function guideBackup(env) {
  const own = ((env && env.data && env.data.brains) || []).find((b) => b.own) || null;
  const git = own && own.git;
  if (!own || own.reachable === false) return { stage: 'unknown', repo: null, steps: [], text: null };
  const summary = git ? git.summary : 'not-repo';
  const repo = git && git.remote ? repoWord(git.remote) : null;
  const stage = !git || summary === 'not-repo' || summary === 'no-remote' ? 'remote'
    : summary === 'clean' ? 'done'
      : summary === 'behind' || summary === 'diverged' ? 'attention' : 'push';
  const waiting = git ? (git.changeCount || 0) : 0;
  const never = summary === 'no-upstream' || (git && !git.upstream);
  const text = stage === 'done' ? `Backed up to ${repo || 'its repository'}.`
    : stage === 'push' ? (never ? `Tied to ${repo || 'its repository'}, nothing sent yet.` : `${waiting ? `${waiting} ${waiting === 1 ? 'file' : 'files'} not backed up yet` : 'Commits not pushed yet'} (${repo || 'its repository'}).`)
      : stage === 'attention' ? `${repo || 'The repository'} has changes this computer does not have.`
        : 'On this computer only.';
  const state = (index) => (stage === 'done' || stage === 'attention' ? 'done' : stage === 'push' ? (index < 2 ? 'done' : 'current') : index === 0 ? 'current' : index === 1 ? 'current' : 'todo');
  return {
    stage, repo, never, waiting, text, path: own.path || null, name: own.name || null,
    steps: ['Make a private, empty repository on GitHub', 'Tell Cairn where it is', stage === 'done' ? 'Send the backup' : never || stage === 'remote' ? 'Send the first backup' : 'Send what changed'].map((title, index) => ({ index, title, state: state(index) })),
  };
}

/**
 * "None of these fits?": where a person makes their own brain template from step 4 (Team › Create), from the
 * one they were looking at or with the coach. Only shipped templates can be a starting point.
 */
export function ownTemplateLinks(chosen) {
  const from = chosen && chosen.shipped ? chosen.id : 'base';
  return {
    form: { route: 'team', query: { view: 'create', kind: 'brain-template', from }, label: chosen && chosen.shipped ? `Change “${chosen.title}” into my own` : 'Make my own with the form' },
    coach: { route: 'team', query: { view: 'create' }, label: 'Make it with the coach' },
  };
}
