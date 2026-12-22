// Feedback: what a person writes to the Cairn project, cleaned on their own computer before anything leaves it.
// Cairn sends nothing. It prepares the text, shows exactly what will be sent, and opens GitHub's own issue
// form in the browser with that text filled in; the person reads it there and presses the button themselves.
// Pure functions, no imports: the hub server validates the saved word list with the same code
// (core/hub/settings.mjs), and test/hub-feedback.test.mjs checks the rules.

export const FEEDBACK_REPO = 'Nathan2BLK/C.A.I.R.N';
export const MAX_TERMS = 50;
export const MIN_TERM = 2;
export const MAX_TERM = 60;
export const MAX_FIELD = 4000;
export const MAX_TITLE = 120;
/** Windows opens addresses of up to 2,083 characters; past this the text is copied instead and the blank form opens. */
export const URL_LIMIT = 2000;

// The three ways in. All use the issue forms of .github/ISSUE_TEMPLATE; `fields` are the ids of the form's boxes.
export const FEEDBACK_KINDS = Object.freeze([
  Object.freeze({
    id: 'bug', label: 'Something is broken', icon: 'alert', template: 'bug_report.yml', titlePrefix: '',
    pitch: 'A screen, a command or an agent does not do what it should.',
    titleHint: 'In a few words: what went wrong',
    fields: Object.freeze([
      Object.freeze({ id: 'what', label: 'What happened', hint: 'What you did, what you expected and what you got instead.', required: true }),
      Object.freeze({ id: 'steps', label: 'How to make it happen again', hint: 'The smallest sequence of clicks or commands that shows it.', required: true }),
    ]),
  }),
  Object.freeze({
    id: 'idea', label: 'I have an idea', icon: 'spark', template: 'feature_request.yml', titlePrefix: '',
    pitch: 'Something Cairn could do, or do in a better way.',
    titleHint: 'In a few words: what you would like',
    fields: Object.freeze([
      Object.freeze({ id: 'need', label: 'What you are trying to do', hint: 'The situation, and what gets in the way today. An example helps more than a solution.', required: true }),
      Object.freeze({ id: 'idea', label: 'What you would like', hint: 'How it could work from your side: a screen, a setting, a command.', required: false }),
    ]),
  }),
  Object.freeze({
    id: 'limit', label: 'A limit is in my way', icon: 'route', template: 'feature_request.yml', titlePrefix: 'Limit: ',
    pitch: 'Cairn is too rigid for something you need: not enough flexibility, a rule that does not fit.',
    titleHint: 'In a few words: what you cannot do',
    fields: Object.freeze([
      Object.freeze({ id: 'need', label: 'What you cannot do', hint: 'What you wanted to do, and where Cairn stopped you or got in the way.', required: true }),
      Object.freeze({ id: 'idea', label: 'What would give you room', hint: 'A choice, a switch or a freer rule that would solve it.', required: false }),
    ]),
  }),
]);

export const feedbackKind = (id) => FEEDBACK_KINDS.find((kind) => kind.id === id) || FEEDBACK_KINDS[0];

// ---- The person's own list of words to keep out (employer, client, project, product names) ----

/** Clean a list of words: trimmed, one line each, 2 to 60 characters, no repeats (case aside), at most 50. */
export function normalizeTerms(list) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    if (typeof raw !== 'string') continue;
    const term = raw.replace(/\s+/g, ' ').trim();
    if (term.length < MIN_TERM || term.length > MAX_TERM) continue;
    const key = term.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(term);
    if (out.length >= MAX_TERMS) break;
  }
  return out;
}

/** Why a word cannot be added, or null. Used by the add box and by the server. */
export function termProblem(raw, current = []) {
  const term = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (term.length < MIN_TERM) return `Use at least ${MIN_TERM} characters.`;
  if (term.length > MAX_TERM) return `Use at most ${MAX_TERM} characters.`;
  if (current.some((item) => item.toLocaleLowerCase() === term.toLocaleLowerCase())) return 'Already in the list.';
  if (current.length >= MAX_TERMS) return `The list holds at most ${MAX_TERMS} words.`;
  return null;
}

// ---- Cleaning ----

const ACCENTS = { a: 'aàáâãäå', c: 'cç', e: 'eèéêë', i: 'iìíîï', n: 'nñ', o: 'oòóôõö', u: 'uùúûü', y: 'yýÿ' };
const escapeChar = (ch) => ch.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');

/** The pattern for one word: any case, accents optional, "Acme Cloud" also finds acme-cloud, acme_cloud and AcmeCloud. */
export function termPattern(term) {
  const words = term.normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[\s_.-]+/).filter(Boolean);
  if (!words.length) return null;
  const body = words.map((word) => [...word].map((ch) => {
    const set = ACCENTS[ch.toLowerCase()];
    return set ? `[${set}${set.toUpperCase()}]` : escapeChar(ch);
  }).join('')).join('[\\s_.-]*');
  // A short word (two or three letters) only counts on its own, so "AB" does not cut "table"; a longer one
  // counts inside bigger words too ("AcmeCorp"): taking out too much is the safe side here.
  const short = words.join('').length <= 3;
  const edge = short ? '(?<![\\p{L}\\p{N}])' : '';
  const tail = short ? '(?![\\p{L}\\p{N}])' : '';
  return new RegExp(`${edge}${body}${tail}`, 'giu');
}

// Only links to Cairn's own repository stay: any other address, another GitHub repository included, can name an employer.
const CAIRN_LINK = /^https:\/\/github\.com\/Nathan2BLK\/C\.A\.I\.R\.N(?:[/?#]|$)/i;

// A path: folders may hold spaces ("Jane Doe", "OneDrive - Acme"), so a segment runs to the next separator. The
// last one stops at a space, unless it goes on to a file extension or a " - Name" tail.
const PATH_REST = String.raw`(?:[^\\/\r\n"\x60<>|*?:]{1,80}[\\/])*(?:[^\\/\r\n"\x60<>|*?:,;@]{1,60}\.[A-Za-z0-9]{1,6}\b|[^\s"\x60<>|]*(?: - [^\s"\x60<>|]+)*)`;

// Built-in rules, in order. Each says what it took out so the screen can name it. Whole paths and links go first,
// so that no later rule cuts one in half and leaves the rest readable.
const RULES = [
  { id: 'path', label: 'a file path', replace: '[path removed]', pattern: [
    new RegExp(String.raw`(?:file:\/{2,3})?\b[A-Za-z]:[\\/]${PATH_REST}`, 'gi'),
    new RegExp(String.raw`(?<![\w\\])\\\\[A-Za-z0-9._$-]{1,63}\\${PATH_REST}`, 'g'),
    new RegExp(String.raw`(?:file:\/\/|(?<![\w.:/-]))\/(?:home|Users|root|mnt|srv|opt|var|etc|tmp|media|Volumes|workspace|workspaces)\/${PATH_REST}`, 'g'),
    new RegExp(String.raw`(?<![\w.:/-])~[\\/]${PATH_REST}`, 'g'),
  ] },
  { id: 'link', label: 'a link', replace: '[link removed]', pattern: [
    /\b[a-z][a-z0-9+.-]{1,12}:\/\/[^\s<>"')\]]+/gi,
    /(?<![\w@./-])(?:[a-z0-9-]{1,63}\.){1,6}[a-z]{2,24}(?::\d{1,5})?\/[^\s<>"')\]]+/gi,
    /(?<![\w@./-])(?:[a-z0-9-]{1,63}\.){1,6}(?:com|net|org|io|dev|fr|de|eu|uk|us|ch|be|es|it|nl|cloud|app|ai|tech|group|biz|info)\b(?![\w/])/gi,
  ], keep: (match) => CAIRN_LINK.test(match) },
  { id: 'secret', label: 'a key, token or password', replace: '[secret removed]', pattern: [
    /\b(?:password|passwd|passphrase|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)[A-Za-z0-9_.-]{0,30}["']?\s{0,4}[:=]\s{0,4}["']?(?!\[)[^\s"'<>]{4,}/gi,
    /\b(?:password|passwd|passphrase|pwd|token)\s+is\s+["']?(?=[^\s"']*\d)[^\s"'<>]{4,}/gi,
    /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,6000}?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----|$)/g,
    /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
    /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    /\bxox[abprse]-[A-Za-z0-9-]{10,}/g,
    /\bsk-[A-Za-z0-9_-]{20,}/g,
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
    /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi,
  ] },
  // The tail takes the repository of a git address too (git@host:team/repo).
  { id: 'email', label: 'an email address', replace: '[email removed]', pattern: [/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,5}(?::[^\s"'<>]+)?/g] },
  { id: 'host', label: 'an internal address', replace: '[internal address removed]', pattern: [
    /\b(?:[a-z0-9-]{1,63}\.){1,6}(?:internal|corp|local|lan|intranet|intra|private|home|localdomain)\b/gi,
    /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
  ], keep: (match) => match === '127.0.0.1' || match === '0.0.0.0' },
];

function applyPattern(text, pattern, replace, keep, found) {
  return text.replace(pattern, (match) => {
    if (keep && keep(match)) return match;
    found.n += 1;
    return replace;
  });
}

/**
 * Take out of `text` everything that must not leave the computer: file paths, links other than to Cairn's
 * repository, keys and tokens, emails and internal addresses, then the person's own words.
 * -> { text, found: [{ id, label, count }] }
 */
export function scrubText(text, { terms = [] } = {}) {
  let out = String(text ?? '').normalize('NFC');
  const found = [];
  const note = (id, label, count) => { if (count > 0) found.push({ id, label, count }); };
  const list = normalizeTerms(terms);
  // The person's own words go last: one of them inside an address or a path must take the whole of it.
  for (const rule of RULES) {
    const counter = { n: 0 };
    for (const pattern of rule.pattern) out = applyPattern(out, pattern, rule.replace, rule.keep, counter);
    note(rule.id, rule.label, counter.n);
  }
  for (const term of list) {
    const pattern = termPattern(term);
    if (!pattern) continue;
    const counter = { n: 0 };
    out = applyPattern(out, pattern, '[removed]', null, counter);
    note(`term:${term}`, 'one of your own words', counter.n);
  }
  return { text: out, found };
}

/** Group what scrubText found for a sentence: "2 file paths, 1 email address, 3 of your own words". */
export function foundSummary(found) {
  const total = (found || []).reduce((sum, item) => sum + item.count, 0);
  if (!total) return null;
  const own = found.filter((item) => item.id.startsWith('term:')).reduce((sum, item) => sum + item.count, 0);
  const other = found.filter((item) => !item.id.startsWith('term:'));
  const parts = other.map((item) => `${item.count} × ${item.label}`);
  if (own) parts.push(`${own} × one of your own words`);
  return { total, parts };
}

// ---- The issue ----

/**
 * What the form holds once cleaned. `values` is { fieldId: text } and `title` one line. `system` is the optional
 * "Cairn 1.1.0 on Windows" line. Each text is cleaned on its own, so the summary counts add up across the form.
 * -> { title, fields: { id: text }, found, empty: [labels of required fields left empty] }
 */
export function prepareIssue(kindId, { title = '', values = {}, terms = [], system = null } = {}) {
  const kind = feedbackKind(kindId);
  const found = [];
  const merge = (items) => { for (const item of items) { const known = found.find((f) => f.id === item.id); if (known) known.count += item.count; else found.push({ ...item }); } };
  const clean = (value, max) => {
    // Clean first, cut after: a cut could split a key so that no rule recognises it.
    const done = scrubText(value, { terms });
    merge(done.found);
    return done.text.slice(0, max).trim();
  };
  const oneLine = clean(String(title).replace(/\s+/g, ' '), MAX_TITLE);
  const fields = {};
  const empty = [];
  if (!oneLine) empty.push('title');
  for (const field of kind.fields) {
    fields[field.id] = clean(values[field.id], MAX_FIELD);
    if (field.required && !fields[field.id]) empty.push(field.label);
  }
  const last = kind.fields[kind.fields.length - 1].id;
  const version = kind.id === 'bug' && system && system.version ? String(system.version).slice(0, 40) : null;
  if (system && system.line && kind.id !== 'bug') fields[last] = `${fields[last] ? `${fields[last]}\n\n` : ''}(${system.line})`;
  if (system && system.line && kind.id === 'bug') fields.steps = `${fields.steps ? `${fields.steps}\n\n` : ''}(${system.line})`;
  return { kind: kind.id, title: `${kind.titlePrefix}${oneLine}`.trim(), fields, version, found, empty };
}

/** The text as it reads in the issue, for the preview and for the clipboard fallback. */
export function issueText(issue) {
  const kind = feedbackKind(issue.kind);
  const parts = [`# ${issue.title || '(no title yet)'}`];
  for (const field of kind.fields) if (issue.fields[field.id]) parts.push(`## ${field.label}\n${issue.fields[field.id]}`);
  if (issue.version) parts.push(`## Cairn version\n${issue.version}`);
  return parts.join('\n\n');
}

const enc = encodeURIComponent;

/**
 * The address of GitHub's issue form with the cleaned text filled in. When the text is too long for an address,
 * `tooLong` is true and the address opens the blank form (the screen copies the text instead).
 */
export function issueUrl(issue, { repo = FEEDBACK_REPO } = {}) {
  const kind = feedbackKind(issue.kind);
  const base = `https://github.com/${repo}/issues/new?template=${enc(kind.template)}`;
  const params = [`title=${enc(issue.title)}`];
  for (const field of kind.fields) if (issue.fields[field.id]) params.push(`${field.id}=${enc(issue.fields[field.id])}`);
  if (issue.version) params.push(`version=${enc(issue.version)}`);
  const url = `${base}&${params.join('&')}`;
  if (url.length <= URL_LIMIT) return { url, tooLong: false };
  // A title in accents or another alphabet triples in an address: leave it out when it alone is too long.
  const blank = `${base}&title=${enc(issue.title)}`;
  return { url: blank.length <= URL_LIMIT ? blank : base, tooLong: true };
}

/** Can the person open GitHub yet? -> { ready, why } */
export function issueReadiness(issue, { confirmed = false } = {}) {
  if (issue.empty.length) return { ready: false, why: `Still to fill in: ${issue.empty.join(', ')}.` };
  if (!confirmed) return { ready: false, why: 'Tick the box once you have read the text on the right.' };
  return { ready: true, why: null };
}
