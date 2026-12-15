import { loadBrains } from './brains.mjs';
import { brainState, cardTerms, readCard } from './cards.mjs';
import { contentTerms, stem } from './text.mjs';

// Personal first (decision D67): the owner's vault, then brains the owner holds, then shared ones.
const KIND_ORDER = ['own', 'team', 'pod', 'provider'];
// A kind Cairn does not define (written by a pack or by hand) sorts after the known ones.
const kindRank = (kind) => { const i = KIND_ORDER.indexOf(kind); return i === -1 ? KIND_ORDER.length : i; };
export const OWN_BRAIN = 'own';
export const DEFAULT_MAX_BRAINS = 3;

/** The effective card of a registered brain: its own card when readable, else the registry's copy. */
function effectiveCard(brain, state) {
  if (state.reachable) {
    const own = readCard(brain.path);
    if (own.card) return { card: own.card, source: 'brain', problems: own.problems };
  }
  return { card: brain.card ?? null, source: brain.card ? 'registry' : 'none', problems: [] };
}

/**
 * Every brain Cairn knows from this vault, own vault first, with what routing needs: card, access policy,
 * whether it can be read now. Reads one small JSON file per reachable brain and no note.
 */
export function knownBrains(vault) {
  const ownCard = readCard(vault);
  const brains = [{
    id: OWN_BRAIN,
    kind: 'own',
    own: true,
    path: vault,
    access: 'write',
    location: 'local',
    policy: 'auto',
    state: { state: 'ok', reachable: true },
    card: ownCard.card,
    cardSource: ownCard.card ? 'brain' : 'none',
    cardProblems: ownCard.problems,
  }];
  for (const brain of loadBrains(vault).brains) {
    const state = brainState(brain);
    const { card, source, problems } = effectiveCard(brain, state);
    brains.push({
      ...brain,
      own: false,
      location: brain.location ?? (brain.url ? 'remote' : 'local'),
      policy: brain.policy ?? 'auto',
      state,
      card,
      cardSource: source,
      cardProblems: problems,
    });
  }
  return brains.sort((a, b) => (kindRank(a.kind) - kindRank(b.kind)) || (a.own ? -1 : b.own ? 1 : a.id.localeCompare(b.id)));
}

function privacyCeiling(brain) {
  return brain.privacyCeiling ?? brain.card?.privacyCeiling ?? 'orange';
}

/**
 * Decide which brains to open for a question, without a model and without opening a brain:
 *   1. policy      `explicit` brains are opened only when named; `confirm` brains are proposed, not opened;
 *                  for a model-facing caller (`surface: 'mcp'`), a brain whose privacy ceiling is red is
 *                  treated as `explicit` (fail closed);
 *   2. vocabulary  a brain is selected when the question shares words with its card (vocabulary counts 3,
 *                  topics 2, scope 1), best match first;
 *   3. personal first: ties go to the owner's vault, then own brains, then shared ones; when no card
 *                  matches, only the owner's vault is opened.
 * `named` (ids the caller asked for) skips rules 2 and 3 and satisfies `confirm` and `explicit`.
 * Named and `required` brains (ids an automation declares) must all be readable, or `ok` is false and
 * nothing should be read: an answer without a brain the caller counted on would be silently wrong.
 * Every brain left out is listed with the reason: nothing is skipped silently.
 */
export function routeQuestion(vault, question, {
  named = [], required = [], max = DEFAULT_MAX_BRAINS, surface = 'cli',
} = {}) {
  const brains = knownBrains(vault);
  const byId = new Map(brains.map((brain) => [brain.id, brain]));
  const wanted = [...new Set([...named, ...required])];
  const unknown = wanted.filter((id) => !byId.has(id));
  const questionStems = new Set(contentTerms(question ?? '').map(stem));
  const selected = [];
  const confirm = [];
  const skipped = [];
  const unreachable = [];
  const note = (brain) => ({ id: brain.id, kind: brain.kind });
  for (const brain of brains) {
    const asked = wanted.includes(brain.id);
    const terms = cardTerms(brain.card);
    const matched = [...questionStems].filter((root) => terms.has(root));
    const score = matched.reduce((sum, root) => sum + terms.get(root), 0);
    const policy = !brain.own && surface === 'mcp' && privacyCeiling(brain) === 'red' ? 'explicit' : brain.policy;
    if (!asked && wanted.length && named.length) {
      skipped.push({ ...note(brain), reason: 'not among the brains asked for' });
      continue;
    }
    if (!asked && policy === 'explicit') {
      skipped.push({ ...note(brain), reason: policy === brain.policy ? 'opened only when named (policy explicit)' : 'may hold privacy-red notes: opened only when named' });
      continue;
    }
    if (!asked && !score) {
      // The owner's vault is the fallback when nothing matches; decided after the loop.
      skipped.push({ ...note(brain), reason: brain.card ? 'no word of the question is in its card' : 'has no card: it can only be opened by name', fallback: brain.own });
      continue;
    }
    if (!brain.state.reachable) {
      unreachable.push({ ...note(brain), state: brain.state.state, reason: brain.state.reason, fix: brain.state.fix, required: wanted.includes(brain.id) });
      continue;
    }
    if (!asked && policy === 'confirm') {
      confirm.push({ ...note(brain), score, matched: matched.length, reason: 'matches the question; its policy asks for your confirmation first' });
      continue;
    }
    selected.push({ ...note(brain), score, why: asked ? 'named' : `matched ${matched.length} word(s) of its card` });
  }
  selected.sort((a, b) => (b.why === 'named') - (a.why === 'named') || b.score - a.score
    || kindRank(a.kind) - kindRank(b.kind) || a.id.localeCompare(b.id));
  if (!selected.length && !named.length) {
    const own = skipped.findIndex((entry) => entry.fallback);
    if (own >= 0) {
      skipped.splice(own, 1);
      selected.push({ id: OWN_BRAIN, kind: 'own', score: 0, why: 'no card matched: personal brain first' });
    }
  }
  const limit = Math.max(1, max);
  const kept = [];
  for (const entry of selected) {
    if (kept.length < limit || entry.why === 'named') kept.push(entry);
    else skipped.push({ id: entry.id, kind: entry.kind, reason: `matched, but ${limit} better brain(s) were opened first (--max)` });
  }
  for (const entry of skipped) delete entry.fallback;
  const missingRequired = [
    ...unknown.map((id) => ({ id, state: 'unregistered', reason: 'is not a registered brain', fix: 'register it with `cairn brain add`' })),
    ...unreachable.filter((entry) => entry.required).map(({ id, state, reason, fix }) => ({ id, state, reason, fix })),
  ];
  return {
    ok: missingRequired.length === 0,
    selected: kept,
    confirm,
    unreachable,
    skipped,
    unknown,
    missingRequired,
    brains: Object.fromEntries(brains.map((brain) => [brain.id, brain])),
  };
}

/** One line per problem that should stop an automation: which required brain is missing and what to do. */
export function describeMissing(route) {
  return route.missingRequired.map(({ id, reason, fix }) =>
    `Required brain ${id} ${reason === 'is not a registered brain' ? reason : `cannot be read: ${reason}`}. To fix: ${fix}.`);
}
