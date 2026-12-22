import { closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs';
import { writeFileAtomic } from '../fs/atomic.mjs';
import { join, resolve } from 'node:path';
import { assertBrainWritable, loadVaultConfig } from './config.mjs';
import { parseNote } from './frontmatter.mjs';
import { privacyOf } from './labels.mjs';
import { contentTerms, fold, stem } from './text.mjs';
import { isRawLayerFile, listNotes } from './vault.mjs';
import { listForeignNotes, readForeignNote } from './foreign.mjs';
import { parseJson } from '../fs/json.mjs';

// Same rule as the search index: a typed note outside the raw layer and the log.
function isEligibleNote(path, props) {
  return Boolean(props.type) && !isRawLayerFile(path, props) && !/^log\.md$/i.test(path);
}

// A brain card says what a brain is for, in a few lines, so Cairn can decide which brain to open for a
// question without opening any of them and without asking a model. It lives in the brain itself
// (`_brain/card.json`), so it travels with it; the registry keeps a copy, so a brain that is offline is
// still known (and reported as unreachable instead of silently skipped).
export const CARD_SCHEMA = 'cairn.brain-card/1';
export const LOCATIONS = ['local', 'git', 'encrypted-git', 'remote'];
export const ENCRYPTIONS = ['none', 'git-crypt', 'sops', 'age', 'other'];
// What a push does with privacy-red notes (core/brain/sync.mjs): auto (only to a private remote or encrypted),
// local (never pushed, kept on this computer), block (only encrypted).
export const PRIVATE_NOTE_RULES = ['auto', 'local', 'block'];
export const PRIVACY_LEVELS = ['green', 'orange', 'red'];
export const POLICIES = ['auto', 'confirm', 'explicit'];
const MAX_LIST = 80;
const MAX_SCOPE = 400;

// A privacy ceiling uses the brain's scale (green, orange, red), not the notes' classification words
// (public, internal, confidential, restricted): the two are easy to mix up. The problem names the refused
// value, says when it is a classification, says which level is the most private and what to write instead.
const CLASSIFICATION_TO_CEILING = Object.freeze({ public: 'green', internal: 'orange', restricted: 'red', confidential: 'red' });
export function ceilingProblem(value) {
  const shown = typeof value === 'string' ? `"${value.slice(0, 40)}"` : JSON.stringify(value) ?? String(value);
  const word = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const head = `privacyCeiling ${shown} is not green, orange or red.`;
  const until = 'until then orange is used.';
  if (PRIVACY_LEVELS.includes(word)) return `${head} Write it in lower case: "${word}"; ${until}`;
  const meant = CLASSIFICATION_TO_CEILING[word];
  if (meant) return `${head} ${shown} is a note classification, not a privacy level. The most private level is red. Set it to green, orange or red (for ${shown}: ${meant}); ${until}`;
  return `${head} The most private level is red. Set it to green, orange or red; ${until}`;
}

/**
 * Where to fix a card that has problems, one sentence for the doctor, the hub and `cairn brain card`.
 * `brain` is one of the brains of route.mjs: { own }. Only a card read from the brain itself has problems.
 */
export function cardFix(brain) {
  return brain.own
    ? 'edit _brain/card.json in your vault, then run cairn brain doctor to check it'
    : 'edit _brain/card.json in the brain, then run cairn brain card sync';
}

/** A problem as a sentence: ends with one full stop, never two. */
export function problemSentence(problem) {
  const text = String(problem).trim();
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

export function cardPath(vault) {
  return join(resolve(vault), '_brain', 'card.json');
}

function wordList(value, name, problems) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    problems.push(`${name} must be a list of words`);
    return [];
  }
  const words = [...new Set(value.map((item) => item.trim()).filter(Boolean))];
  if (words.length > MAX_LIST) problems.push(`${name} has more than ${MAX_LIST} entries; the rest is ignored`);
  return words.slice(0, MAX_LIST).map((word) => word.slice(0, 80));
}

/**
 * Normalize a card. Returns { card, problems }: unknown or invalid fields are dropped and named, so a
 * hand-edited card never breaks routing.
 *   scope           one or two sentences: what this brain holds
 *   topics          its main areas ("finances", "santé")
 *   vocabulary      words that should send a question here, in every language its owner asks in
 *   languages       language codes of the notes ("fr", "en", "zh")
 *   privacyCeiling  the most private kind of note this brain may hold: green, orange or red
 *   encryption      how it is protected at rest when it leaves the machine: none, git-crypt, sops, age, other
 *   privateNotes    optional: what a push does with privacy-red notes: auto, local or block (see sync.mjs)
 *   template        optional, written by `cairn init --template`: { id, version } of the brain template
 *   zones           optional, written with `template`: the routable zones, each { folder, title, purpose,
 *                   vocabulary, types, defaults? }, for routing to a zone inside the brain
 */
export function normalizeCard(raw) {
  const problems = [];
  const card = { schema: CARD_SCHEMA, scope: '', topics: [], vocabulary: [], languages: [], privacyCeiling: 'orange', encryption: 'none' };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { card, problems: ['the card must be a JSON object'] };
  if (raw.schema !== undefined && raw.schema !== CARD_SCHEMA) problems.push(`schema should be ${CARD_SCHEMA}`);
  if (raw.scope !== undefined) {
    if (typeof raw.scope === 'string') card.scope = raw.scope.trim().slice(0, MAX_SCOPE);
    else problems.push('scope must be a sentence');
  }
  card.topics = wordList(raw.topics, 'topics', problems);
  card.vocabulary = wordList(raw.vocabulary, 'vocabulary', problems);
  card.languages = wordList(raw.languages, 'languages', problems).map((code) => code.toLowerCase());
  if (raw.privacyCeiling !== undefined) {
    if (PRIVACY_LEVELS.includes(raw.privacyCeiling)) card.privacyCeiling = raw.privacyCeiling;
    else problems.push(ceilingProblem(raw.privacyCeiling));
  }
  if (raw.encryption !== undefined) {
    if (ENCRYPTIONS.includes(raw.encryption)) card.encryption = raw.encryption;
    else problems.push(`encryption must be one of ${ENCRYPTIONS.join(', ')}; none is used`);
  }
  if (raw.privateNotes !== undefined) {
    if (PRIVATE_NOTE_RULES.includes(raw.privateNotes)) card.privateNotes = raw.privateNotes;
    else problems.push(`privateNotes must be one of ${PRIVATE_NOTE_RULES.join(', ')}; auto is used`);
  }
  if (raw.template !== undefined) {
    const { id, version } = raw.template ?? {};
    if (typeof id === 'string' && id && (version === undefined || typeof version === 'string')) card.template = { id, ...(version ? { version } : {}) };
    else problems.push('template must be { id, version }');
  }
  if (raw.zones !== undefined) {
    if (!Array.isArray(raw.zones)) problems.push('zones must be a list');
    else {
      card.zones = [];
      for (const zone of raw.zones) {
        if (!zone || typeof zone.folder !== 'string' || !zone.folder) { problems.push('each zone needs a folder'); continue; }
        const zoneProblems = [];
        const entry = {
          folder: zone.folder,
          title: typeof zone.title === 'string' ? zone.title : zone.folder,
          purpose: typeof zone.purpose === 'string' ? zone.purpose.slice(0, MAX_SCOPE) : '',
          vocabulary: wordList(zone.vocabulary, `zones.${zone.folder}.vocabulary`, zoneProblems),
          types: wordList(zone.types, `zones.${zone.folder}.types`, zoneProblems),
        };
        if (zone.defaults !== undefined) {
          const { privacy, classification } = zone.defaults ?? {};
          if (privacy !== undefined && !PRIVACY_LEVELS.includes(privacy)) zoneProblems.push(`zones.${zone.folder}.defaults.privacy must be green, orange or red`);
          else entry.defaults = { ...(classification !== undefined ? { classification: String(classification) } : {}), ...(privacy !== undefined ? { privacy } : {}) };
        }
        problems.push(...zoneProblems);
        card.zones.push(entry);
      }
      if (card.zones.length > MAX_LIST) problems.push(`zones has more than ${MAX_LIST} entries; the rest is ignored`);
      card.zones = card.zones.slice(0, MAX_LIST);
    }
  }
  for (const key of Object.keys(raw)) {
    if (!['schema', 'scope', 'topics', 'vocabulary', 'languages', 'privacyCeiling', 'encryption', 'privateNotes', 'template', 'zones'].includes(key)) {
      problems.push(`${key} is not a card field; it is ignored`);
    }
  }
  return { card, problems };
}

/** Read a brain's own card. { card: null } when it has none; a broken file is a problem, never a throw. */
export function readCard(vault) {
  const file = cardPath(vault);
  if (!existsSync(file)) return { card: null, problems: [] };
  try {
    return normalizeCard(parseJson(readFileSync(file, 'utf8')));
  } catch (error) {
    return { card: null, problems: [`card.json is not valid JSON (${error.message})`] };
  }
}

export function writeCard(vault, card) {
  assertBrainWritable(vault);
  const { card: normalized, problems } = normalizeCard(card);
  if (problems.length) throw new Error(`Invalid brain card: ${problems.join('; ')}`);
  writeFileAtomic(cardPath(vault), `${JSON.stringify(normalized, null, 2)}\n`);
  return normalized;
}

const SCRIPT_LANGUAGES = [
  ['zh', /\p{Script=Han}/u], ['ja', /[\p{Script=Hiragana}\p{Script=Katakana}]/u], ['th', /\p{Script=Thai}/u],
];
const FRENCH = new Set(['le', 'la', 'les', 'des', 'une', 'est', 'pour', 'dans', 'avec', 'sur', 'du', 'et', 'que', 'qui']);
const ENGLISH = new Set(['the', 'and', 'for', 'with', 'is', 'of', 'to', 'in', 'that', 'this', 'are', 'on']);

/**
 * Propose a card from what the brain contains, without a model: topics and tags by frequency, the words
 * that recur in titles and summaries, the languages seen. A starting point the owner reviews, not a truth.
 */
// The notes a card is suggested from: typed notes of a Cairn brain, or every page of a foreign brain.
function* cardNotes(vault, foreign) {
  if (foreign) {
    for (const file of listForeignNotes(vault)) {
      try {
        yield readForeignNote(vault, file, foreign);
      } catch {
        // An unreadable page does not stop the suggestion.
      }
    }
    return;
  }
  for (const file of listNotes(vault)) {
    const path = file.slice(resolve(vault).length + 1).replaceAll('\\', '/');
    const parsed = parseNote(readFileSync(file, 'utf8'));
    if (isEligibleNote(path, parsed.props)) yield { path, parsed };
  }
}

/**
 * `foreign` (a profile from foreignProfile) suggests the card of a brain that does not follow Cairn's
 * format; that card is kept in the registry only, never written into the brain.
 */
export function suggestCard(vault, { vocabulary = 40, topics = 12, foreign = null, name = null } = {}) {
  const topicCounts = new Map();
  const wordCounts = new Map();
  const languages = new Map();
  let notes = 0;
  let ceiling = 0;
  // Per top-level folder: notes, types, privacy and words, for the suggested zones.
  const folders = new Map();
  for (const { path: notePath, parsed: { props, body } } of cardNotes(vault, foreign)) {
    notes += 1;
    ceiling = Math.max(ceiling, PRIVACY_LEVELS.indexOf(privacyOf(props)));
    const top = String(notePath ?? '').replaceAll('\\', '/').split('/');
    const folder = top.length > 1 && !/^[._]/.test(top[0]) ? top[0] : null;
    const zone = folder ? folders.get(folder) ?? { notes: 0, types: new Map(), privacy: -1, words: new Map() } : null;
    if (zone) {
      zone.notes += 1;
      if (props.type) zone.types.set(String(props.type), (zone.types.get(String(props.type)) ?? 0) + 1);
      zone.privacy = Math.max(zone.privacy, PRIVACY_LEVELS.indexOf(privacyOf(props)));
      folders.set(folder, zone);
    }
    const list = (value) => (Array.isArray(value) ? value : value ? [value] : []).map((item) => String(item).replace(/^\[\[|\]\]$/g, ''));
    for (const topic of foreign ? [...list(props.topics), ...list(props.tags)] : list(props.topics)) topicCounts.set(topic, (topicCounts.get(topic) ?? 0) + 1);
    const title = String(props.title ?? body.match(/^#\s+(.+)$/m)?.[1] ?? '');
    const text = `${title} ${props.summary ?? ''} ${list(props.aliases).join(' ')} ${list(props.tags).join(' ')}`;
    // One count per note, so a word repeated in one long title does not look like a theme of the brain.
    const seen = new Map();
    for (const term of contentTerms(text)) if (term.length >= 3 && !/^\d+$/.test(term) && !seen.has(stem(term))) seen.set(stem(term), term);
    for (const [root, term] of seen) {
      const entry = wordCounts.get(root) ?? { term, count: 0 };
      entry.count += 1;
      wordCounts.set(root, entry);
      if (zone) {
        const local = zone.words.get(root) ?? { term, count: 0 };
        local.count += 1;
        zone.words.set(root, local);
      }
    }
    const sample = `${text} ${body.slice(0, 600)}`;
    for (const [code, pattern] of SCRIPT_LANGUAGES) if (pattern.test(sample)) languages.set(code, (languages.get(code) ?? 0) + 1);
    const words = fold(sample).match(/[a-z]+/g) ?? [];
    const french = words.filter((word) => FRENCH.has(word)).length;
    const english = words.filter((word) => ENGLISH.has(word)).length;
    if (french > english && french >= 2) languages.set('fr', (languages.get('fr') ?? 0) + 1);
    else if (english > french && english >= 2) languages.set('en', (languages.get('en') ?? 0) + 1);
  }
  const ranked = (map, pick) => [...map].sort((a, b) => pick(b[1]) - pick(a[1]) || String(a[0]).localeCompare(String(b[0])));
  const topTopics = ranked(topicCounts, (count) => count).slice(0, topics).map(([topic]) => topic);
  const topicStems = new Set(topTopics.flatMap((topic) => contentTerms(topic).map(stem)));
  let config = {};
  try {
    config = foreign ? {} : loadVaultConfig(vault);
  } catch {
    config = {};
  }
  const label = name ?? config.vault_id ?? 'This brain';
  // Zones: the top-level folders that hold at least two notes, largest first (a starting point to rename and describe).
  const zones = [...folders].filter(([folder, zone]) => zone.notes >= 2 && !/^(templates|attachments)$/i.test(folder))
    .sort((a, b) => b[1].notes - a[1].notes || a[0].localeCompare(b[0]))
    .slice(0, 24)
    .map(([folder, zone]) => ({
      folder,
      title: folder,
      purpose: `${zone.notes} notes${zone.types.size ? `, mostly ${ranked(zone.types, (count) => count).slice(0, 3).map(([type]) => type).join(', ')}` : ''}.`,
      vocabulary: ranked(zone.words, ({ count }) => count).filter(([, { count }]) => count >= 2).slice(0, 12).map(([, { term }]) => term),
      types: ranked(zone.types, (count) => count).slice(0, 5).map(([type]) => type),
      ...(zone.privacy >= 0 ? { defaults: { privacy: PRIVACY_LEVELS[zone.privacy] } } : {}),
    }));
  const about = topTopics.slice(0, 5).join(', ') || 'topics not labelled yet';
  return {
    notes,
    card: {
      schema: CARD_SCHEMA,
      scope: foreign ? `${label} (not Cairn-native): ${notes} page(s) about ${about}.` : `${label}: ${notes} note(s) about ${about}.`,
      topics: topTopics,
      vocabulary: ranked(wordCounts, ({ count }) => count).filter(([root, { count }]) => count >= 2 && !topicStems.has(root))
        .slice(0, vocabulary).map(([, { term }]) => term),
      languages: ranked(languages, (count) => count).filter(([, count]) => count >= Math.max(1, notes * 0.05)).map(([code]) => code),
      privacyCeiling: foreign ? foreign.privacy : PRIVACY_LEVELS[Math.max(1, ceiling)] ?? 'orange',
      encryption: 'none',
      ...(zones.length ? { zones } : {}),
    },
  };
}

function firstNoteBytes(path) {
  try {
    for (const file of listNotes(path)) {
      const handle = openSync(file, 'r');
      try {
        const buffer = Buffer.alloc(512);
        return buffer.subarray(0, readSync(handle, buffer, 0, 512, 0));
      } finally {
        closeSync(handle);
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Can this registered brain be read right now, and if not, why and what to do. Never throws and never
 * returns a filesystem path in `reason` or `fix` (they may be shown to a model).
 *   ok        readable
 *   missing   its folder is not on this machine (a git brain not cloned, a drive not mounted)
 *   locked    its files are still encrypted (git-crypt not unlocked, sops files not decrypted)
 *   remote    a URL-backed brain: registered for the record, not readable by this version
 */
export function brainState(brain) {
  const location = brain.location ?? (brain.url ? 'remote' : 'local');
  if (brain.url || location === 'remote') {
    return { state: 'remote', reachable: false, reason: 'remote brains are registered for the record but cannot be read yet', fix: 'clone or sync it to this machine and register its folder' };
  }
  if (!brain.path || !existsSync(brain.path)) {
    return {
      state: 'missing',
      reachable: false,
      reason: location === 'local' ? 'its folder is not on this machine' : 'its git clone is not on this machine',
      fix: location === 'local' ? 'reconnect the drive or folder, or register its new place with `cairn brain add`'
        : `clone ${brain.repo ? 'its repository' : 'the repository'} here and register the folder with \`cairn brain add\``,
    };
  }
  const head = firstNoteBytes(brain.path);
  if (head && (head.subarray(0, 10).includes('GITCRYPT') || /^\s*(sops:|\{\s*"data":\s*"ENC\[)|ENC\[AES256_GCM/m.test(head.toString('utf8')))) {
    return { state: 'locked', reachable: false, reason: 'its notes are still encrypted on this machine', fix: 'unlock it (for example `git-crypt unlock` or decrypt with your key) before use' };
  }
  return { state: 'ok', reachable: true };
}

/** The words a card answers to, as stems with a weight: vocabulary 3, topics 2, scope 1. */
export function cardTerms(card) {
  const terms = new Map();
  const add = (text, weight) => {
    for (const term of contentTerms(text)) {
      const root = stem(term);
      if ((terms.get(root) ?? 0) < weight) terms.set(root, weight);
    }
  };
  if (!card) return terms;
  add(card.scope ?? '', 1);
  for (const topic of card.topics ?? []) add(topic, 2);
  for (const word of card.vocabulary ?? []) add(word, 3);
  // A template brain keeps most of its routing words per zone; they route to the brain as well.
  for (const zone of card.zones ?? []) {
    add(zone.title ?? '', 2);
    for (const word of zone.vocabulary ?? []) add(word, 3);
  }
  return terms;
}
