// Team › Create view model: pure helpers between the form and POST /api/actions/author-* (tested under Node).

/** The words to give the AI: the coach takes over with the `create` skill and the same checks. */
export function aiPrompt(text, kind) {
  const what = String(text || '').trim();
  const word = String(kind || '').replace('-', ' ');
  const kindWords = kind === 'brain' ? 'a new brain from a brain template' : kind ? `${/^[aeiou]/.test(word) ? 'an' : 'a'} ${word}` : 'an agent, skill, mode, rule, brain template or pack, or a new brain,';
  return `Ask the coach to create ${kindWords} for my Cairn team with the create skill and Cairn's checks${what ? `: ${what}` : '.'}`;
}

/** A field's value as the form shows it: lists one item per line. */
export function shownValue(field, value) {
  if (field.type === 'list') return Array.isArray(value) ? value.join('\n') : (value ?? '');
  if (field.type === 'choices') return Array.isArray(value) ? value : [];
  if (field.type === 'boolean') return value === true;
  return value === false || value === undefined || value === null ? '' : String(value);
}

/** The draft sent to Cairn: empty values left out, lists split by line. */
export function draftToSend(kind, values, fields) {
  const draft = {};
  for (const field of fields) {
    const value = values[field.id];
    if (field.type === 'boolean') { if (value === true) draft[field.id] = true; continue; }
    if (field.type === 'choices') { if (Array.isArray(value) && value.length) draft[field.id] = value; continue; }
    if (field.type === 'list') {
      const lines = String(value ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
      if (lines.length) draft[field.id] = lines;
      continue;
    }
    if (typeof value === 'string' && value.trim()) draft[field.id] = value.trim();
  }
  return draft;
}

/** Findings by field, errors first: the first one shows under the field. */
export function findingsByField(findings = []) {
  const map = new Map();
  for (const finding of findings) {
    if (!finding.field) continue;
    if (!map.has(finding.field)) map.set(finding.field, finding);
  }
  return map;
}

const COACH_ASK = /^Ask the coach to (?:create|review|draft)[\s\S]*?Cairn's checks(?::\s*|\.\s*)/;

/** What the person wrote, without the words Cairn adds for the coach: how the page shows their message. */
export function coachAsk(text) {
  const own = String(text || '').replace(COACH_ASK, '').trim();
  return own || String(text || '').trim();
}

/** The words that ask the coach to look again at something the person already made. */
export function improvePrompt(item, wish = '') {
  const kind = String(item?.kind || 'creation').replace('-', ' ');
  const what = String(wish || '').trim();
  const where = item?.kind !== 'pack' && item?.target?.kind === 'pack' ? ` of my pack "${item.target.pack}"` : '';
  return `Ask the coach to review and improve my ${kind} "${item?.name}"${where} with the create skill and Cairn's checks${what ? `: ${what}` : '.'}`;
}

// The person's own words, in English and in French. Matched on the sentence without its accents.
const KIND_SIGNS = [
  ['brain-template', /\b(brain template|template (for|of) (a |my )?brain|shape of (a|my) brain|(modele|template)s? de brains?)\b/i, 'it describes the shape of a brain'],
  ['brain', /\b((a|my|new|another|un|mon|nouveau) (\w+ ){0,2}brain|brain (for|about|pour|sur))\b/i, 'it is a new place for notes'],
  ['pack', /\b(pack|bundle|share (it|them) with|publish|for my team to install|partager|publier)\b/i, 'it is about keeping or sharing several creations together'],
  ['rule', /\b(always|never|must|every time|in every|at all times|do not ever|forbid|toujours|jamais|a chaque fois|interdi\w*)\b/i, 'it must hold in every session'],
  ['mode', /\b(mode|route|first .+ then .+ then|who works|in which order|triage|d'abord .+ (puis|ensuite)|dans quel ordre)\b/i, 'it is about the route a kind of request takes'],
  ['agent', /\b(someone who|somebody who|an? (expert|specialist|reviewer|analyst|agent|assistant)|who reviews|who checks|with its own|quelqu'un qui|une? (expert|specialiste|relecteur|analyste|agent|assistant)e?|qui (relit|verifie|controle))\b/i, 'it sounds like a specialist with its own focus'],
  ['skill', /\b(checklist|steps?|procedure|routine|how to|before each|after each|when i|every (week|month|release)|format|template|etapes?|avant chaque|apres chaque|chaque (semaine|mois|release)|quand je|modele)\b/i, 'it sounds like steps you repeat'],
];

/**
 * A first guess of the kind from the person's own sentence: a hint for the form, never a decision. The coach
 * asks and decides in the chat. Null when the sentence is too short to tell.
 * @returns {{ kind: string, why: string } | null}
 */
export function suggestKind(text, kinds = []) {
  const said = String(text || '').trim();
  if (said.split(/\s+/).length < 3) return null;
  const plain = said.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/’/g, "'");
  const known = new Set(kinds.map((k) => k.id));
  for (const [kind, sign, why] of KIND_SIGNS) {
    if (sign.test(plain) && (!known.size || known.has(kind))) return { kind, why };
  }
  return null;
}

const SMALL_WORDS = new Set(['a', 'an', 'the', 'my', 'our', 'your', 'i', 'we', 'me', 'who', 'that', 'which', 'to', 'for', 'of', 'in', 'on', 'and', 'or', 'before', 'after', 'each', 'every', 'when', 'it', 'is', 'someone', 'somebody', 'need', 'want', 'would', 'like', 'please', 'can', 'you', 'make', 'create', 'with', 'so', 'always', 'never']);

/** A name to start from: the first three telling words of the sentence, lowercase, joined by "-". */
export function suggestName(text) {
  const words = String(text || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').match(/[a-z][a-z0-9]*/g) || [];
  return words.filter((w) => !SMALL_WORDS.has(w) && w.length > 1).slice(0, 3).join('-');
}

/** The form's first values from one sentence: a name to edit and the sentence as the description. */
export function starterDraft(text, kindInfo) {
  const said = String(text || '').trim();
  if (!said) return {};
  const ids = new Set((kindInfo?.fields || []).map((f) => f.id));
  const draft = {};
  const name = suggestName(said);
  if (kindInfo?.id === 'rule') { if (ids.has('text')) draft.text = said; else if (ids.has('name')) draft.name = said; return draft; }
  if (name && ids.has('name')) draft.name = name;
  if (name && !ids.has('name') && ids.has('id')) draft.id = name;
  if (ids.has('description')) draft.description = said;
  return draft;
}

/** Sentences that show what one can ask for; a click puts one in the box. */
export const CREATE_EXAMPLES = [
  'Someone who reviews my SQL before I run it',
  'A checklist I follow before each release',
  'Always answer in French in this repository',
  'A weekly report of what changed in my notes',
  'A brain for my side project, with its decisions and contacts',
];
