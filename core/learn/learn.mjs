// Learning from sessions: what the person had to tell their tools comes back as a proposal, and becomes a note
// only when they say yes. Off until they turn it on (the background job `learn-sessions`).
//
//   look     reads the messages they typed since the last look (core/transcripts/typed.mjs), finds the lasting
//            ones with fixed rules (core/brain/lessons.mjs) and queues them, the same lesson counted once
//   keep     writes one note, exactly the text shown, through the same safe path as `brain new`
//   drop     never proposed again
//   remind   a kept note comes back at the start of each session, as long as its text is the one agreed to here
//
// The queue is ~/.cairn/learn/lessons.json: readable by its owner only, on this computer only, never in a brain,
// an export, a backup or a support report. It holds the sentence proposed, never the message around it. No CLI
// command and no MCP tool reads or changes it: a tool must not be able to answer in the person's place.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { loadBrains } from '../brain/brains.mjs';
import { captureSummary, captureTitle } from '../brain/capture.mjs';
import { collaborationOf } from '../brain/collaboration.mjs';
import { loadVaultConfig } from '../brain/config.mjs';
import { staleNotes } from '../brain/doubts.mjs';
import { parseNote } from '../brain/frontmatter.mjs';
import { readGardenSettings } from '../brain/garden.mjs';
import { instructionSignals } from '../brain/injection.mjs';
import { isRed } from '../brain/labels.mjs';
import { LESSON_KINDS, lessonsIn, lessonWords, sameLesson } from '../brain/lessons.mjs';
import { isEligibleNote, isRetired } from '../brain/retrieval.mjs';
import { findSecretCategory } from '../brain/secrets.mjs';
import { listNotes } from '../brain/vault.mjs';
import { createBrainNote, planBrainNote } from '../brain/write.mjs';
import { withFileLock, writeFileAtomic } from '../fs/atomic.mjs';
import { parseJson } from '../fs/json.mjs';
import { safeHomePath } from '../security/home-path.mjs';
import { typedMessages } from '../transcripts/typed.mjs';

export const LEARN_SCHEMA = 'cairn.learn/1';
export const LEARN_JOB = 'learn-sessions';
export const FIRST_LOOK_DAYS = 14;
/** Proposals waiting at most (the least repeated and oldest leave first), and how long one waits. */
export const MAX_WAITING = 60;
export const WAIT_DAYS = 60;
export const MAX_KEPT_TEXT = 600;
export const MAX_REMINDERS = 12;
export const REMINDER_LENGTH = 200;
const MAX_SEEN = 12;
const MAX_DOUBTS = 30;
const DAY_MS = 86_400_000;
const OVERLAP_MS = 3_600_000;
/** Where each kind is filed unless the person says otherwise. */
export const NOTE_TYPE = Object.freeze({ correction: 'gotcha', gotcha: 'gotcha', preference: 'decision', decision: 'decision' });
export const KEEP_TYPES = Object.freeze(['decision', 'gotcha', 'procedure', 'concept', 'reference']);
export const TOOL_NAMES = Object.freeze({ 'claude-code': 'Claude Code', copilot: 'Copilot', kiro: 'Kiro' });

export class LearnError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}

export const learnPath = (home) => join(resolve(home), 'learn', 'lessons.json');
const hash = (text, length = 16) => createHash('sha256').update(String(text)).digest('hex').slice(0, length);
// A dropped lesson is remembered by the hashes of its words: enough to know it again, nothing to read.
const wordKeys = (text) => [...lessonWords(text)].map((word) => hash(word, 10)).sort();
const empty = () => ({ schema: LEARN_SCHEMA, lookedAt: null, last: null, waiting: [], dropped: [], kept: [] });

/** The queue and the decisions. An unreadable file counts as empty and is said (`problem`), never overwritten by a read. */
export function readLearn(home) {
  const path = learnPath(home);
  if (!existsSync(path)) return empty();
  try {
    const value = parseJson(readFileSync(path, 'utf8'));
    const rows = (name) => (Array.isArray(value?.[name]) ? value[name].filter((row) => row && typeof row === 'object') : []);
    return { ...empty(), lookedAt: value?.lookedAt ?? null, last: value?.last ?? null, waiting: rows('waiting'), dropped: rows('dropped'), kept: rows('kept') };
  } catch {
    return { ...empty(), problem: 'unreadable' };
  }
}

function updateLearn(home, change) {
  const path = safeHomePath(home, learnPath(home));
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  return withFileLock(path, () => {
    const state = readLearn(home);
    if (state.problem) throw new LearnError('learn_unreadable', `${path} cannot be read; move it away and look again.`, 409);
    const result = change(state);
    writeFileAtomic(path, `${JSON.stringify(state, null, 1)}\n`, { mode: 0o600 });
    return result;
  });
}

const projectOf = (cwd) => {
  const name = typeof cwd === 'string' ? cwd.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) : '';
  return name && !/^[A-Za-z]:?$/.test(name) ? name.slice(0, 80) : null;
};

function count(entry, sighting) {
  if (entry.seen.some((one) => one.key === sighting.key)) return false;
  entry.times += 1;
  entry.seen = [...entry.seen, sighting].slice(-MAX_SEEN);
  if (sighting.at && (!entry.lastAt || sighting.at > entry.lastAt)) entry.lastAt = sighting.at;
  if (sighting.project && !entry.projects.includes(sighting.project)) entry.projects = [...entry.projects, sighting.project].slice(0, 8);
  return true;
}

/**
 * One look at the sessions. The caller checks the switch on every pass (`on`), and nothing is read when it is off.
 * @returns {{ on: boolean, messages: number, found: number, again: number, waiting: number, skipped: object, unreadable: number }}
 */
export function lookAtSessions({ home, roots, on, now = new Date() }) {
  const skipped = { secret: 0, pasted: 0, instructions: 0 };
  if (on !== true) return { on: false, messages: 0, found: 0, again: 0, waiting: readLearn(home).waiting.length, skipped, unreadable: 0 };
  const before = readLearn(home);
  const from = before.lookedAt && Date.parse(before.lookedAt) <= now.getTime() ? Date.parse(before.lookedAt) - OVERLAP_MS : now.getTime() - FIRST_LOOK_DAYS * DAY_MS;
  const { messages, unreadable } = typedMessages({ roots, home, since: new Date(from) });
  return updateLearn(home, (state) => {
    let found = 0;
    let again = 0;
    const waiting = state.waiting.map((entry) => ({ entry, words: lessonWords(entry.text) }));
    const kept = state.kept.map((entry) => ({ entry, words: lessonWords(entry.text) }));
    const dropped = state.dropped.map(({ words }) => new Set(words));
    for (const message of messages) {
      const { lessons, skipped: why } = lessonsIn(message.text);
      if (why) skipped[why] += 1;
      for (const lesson of lessons) {
        const words = lessonWords(lesson.text);
        const sighting = { key: hash(`${message.tool}|${message.session}|${message.at}|${lesson.text}`), tool: message.tool, session: message.session, at: message.at, project: projectOf(message.cwd) };
        const known = kept.find((one) => sameLesson(one.words, words));
        if (known) {
          // Said once more after it was kept: the note did not do its work yet, and that is worth knowing.
          if (message.at && message.at > known.entry.at && count(known.entry, sighting)) { known.entry.again = (known.entry.again ?? 0) + 1; again += 1; }
          continue;
        }
        const keys = new Set([...words].map((word) => hash(word, 10)));
        if (dropped.some((one) => sameLesson(one, keys))) continue;
        const open = waiting.find((one) => sameLesson(one.words, words));
        if (open) { count(open.entry, sighting); continue; }
        const entry = { id: sighting.key, kind: lesson.kind, rule: lesson.rule, text: lesson.text, firstAt: message.at, lastAt: null, times: 0, projects: [], seen: [] };
        count(entry, sighting);
        waiting.push({ entry, words });
        found += 1;
      }
    }
    const oldest = new Date(now.getTime() - WAIT_DAYS * DAY_MS).toISOString();
    state.waiting = rank(waiting.map(({ entry }) => entry).filter((entry) => !entry.lastAt || entry.lastAt >= oldest)).slice(0, MAX_WAITING);
    state.lookedAt = now.toISOString();
    state.last = { at: state.lookedAt, messages: messages.length, found, again, skipped, unreadable };
    return { on: true, messages: messages.length, found, again, waiting: state.waiting.length, skipped, unreadable };
  });
}

/** What was said in the most sessions first, then what the person corrected, then the newest. */
function rank(entries) {
  const sessions = (entry) => new Set(entry.seen.map(({ session }) => session)).size;
  return [...entries].sort((a, b) => sessions(b) - sessions(a) || b.times - a.times
    || LESSON_KINDS.indexOf(a.kind) - LESSON_KINDS.indexOf(b.kind) || String(b.lastAt).localeCompare(String(a.lastAt)));
}

/** The brains a lesson can be kept in: yours first; a shared one says who will read the note. */
export function learnBrains(vault) {
  const own = { id: 'own', name: basename(vault), path: resolve(vault), shared: collaborationOf(vault) === 'shared' };
  let others = [];
  try { others = loadBrains(vault).brains; } catch { /* doctor reports a broken registry */ }
  return [own, ...others.filter((brain) => brain.path && brain.access === 'write' && brain.format !== 'foreign' && existsSync(join(brain.path, '_brain', 'config.json')))
    .map((brain) => ({ id: brain.id, name: brain.card?.name ?? brain.id, path: resolve(brain.path), shared: collaborationOf(brain.path) === 'shared' }))];
}

function cleanText(value, name, limit) {
  const text = typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
  if (!text) throw new LearnError('invalid_arguments', `${name} is empty.`);
  if (text.length > limit) throw new LearnError('invalid_arguments', `${name} is longer than ${limit} characters.`);
  // eslint-disable-next-line no-control-regex -- control characters are what is refused
  if (/[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]|[\u{E0000}-\u{E007F}]/u.test(text)) throw new LearnError('hidden_characters', `${name} holds hidden characters; type it again.`);
  const signals = instructionSignals(text);
  if (signals.length) throw new LearnError('reads_as_orders', `${name} ${signals[0]}: your tools could take it for an order. Word it another way.`);
  if (findSecretCategory(text)) throw new LearnError('secret', `${name} looks like it holds a password or a key. Nothing was kept.`);
  return text;
}

/** The note a lesson becomes, as `brain new` options. */
function noteOptions(entry, { title, text, type, remind, project }, now) {
  const day = now.toISOString().slice(0, 10);
  const sessions = [...new Map(entry.seen.map((one) => [one.session, one])).values()];
  const tools = [...new Set(entry.seen.map(({ tool }) => TOOL_NAMES[tool] ?? tool))].join(', ');
  const said = `Said ${entry.times === 1 ? 'once' : `${entry.times} times`} to ${tools || 'an AI tool'}${entry.lastAt ? `, last on ${entry.lastAt.slice(0, 10)}` : ''}. Kept on ${day}.`;
  const line = captureSummary(text);
  return {
    type, title,
    summary: line.length >= 40 ? line : `${line.replace(/[.\s]+$/, '')}. Kept from what I told my AI tools.`,
    body: `# ${title}\n\n${text}\n\n## Source\n\n${said}\n`,
    source: sessions.slice(-3).map((one) => `session:${one.tool}/${one.session}`),
    set: [...(remind ? ['kind=rule'] : []), ...(project ? [`project=${project}`] : [])],
  };
}

const fingerprint = ({ title, summary, project }) => hash(`${title}\n${summary}\n${project ?? ''}`, 32);

/**
 * Keep one proposal as a note. With `preview` nothing is written and `text` is the whole note as it would be.
 * @param {{ home: string, vault: string, id: string, title?: string, text?: string, type?: string, brain?: string, remind?: boolean, project?: string|null }} input
 */
export function keepLesson({ home, vault, id, title, text, type, brain = 'own', remind = false, project = null }, { preview = false, now = new Date() } = {}) {
  const entry = readLearn(home).waiting.find((one) => one.id === id);
  if (!entry) throw new LearnError('not_waiting', 'This proposal is no longer waiting.', 404);
  const said = cleanText(text ?? entry.text, 'The text', MAX_KEPT_TEXT);
  const name = cleanText(title ?? captureTitle(said), 'The title', 100).replace(/\s+/g, ' ');
  const noteType = type ?? NOTE_TYPE[entry.kind];
  if (!KEEP_TYPES.includes(noteType)) throw new LearnError('invalid_arguments', `type must be one of ${KEEP_TYPES.join(', ')}`);
  if (project !== null && !entry.projects.includes(project)) throw new LearnError('invalid_arguments', 'project must be one this was said in.');
  const target = learnBrains(vault).find((one) => one.id === brain);
  if (!target) throw new LearnError('unknown_brain', 'This brain is not here, or cannot be written to.', 404);
  if (remind && (target.id !== 'own' || target.shared)) throw new LearnError('remind_own_only', 'Only a note of your own brain, not shared, can come back at the start of your sessions.', 409);
  const options = noteOptions(entry, { title: name, text: said, type: noteType, remind, project }, now);
  const write = (run) => {
    try { return run(target.path, options, now); } catch (error) {
      const twin = /Possible duplicate: (.+?)\. Use --force/.exec(error.message)?.[1];
      if (twin) throw new LearnError('already_there', `This brain already has a very similar note: ${twin}. Open it, or give this one its own words.`, 409);
      throw error;
    }
  };
  if (preview) {
    const plan = write(planBrainNote);
    // The one line that differs: a note gets its id when it is written.
    return { brain: target.id, shared: target.shared, path: plan.rel, also: plan.also, text: plan.text.replace(/^id: .*$/m, 'id: (given when it is written)') };
  }
  const written = write(createBrainNote);
  updateLearn(home, (state) => {
    state.waiting = state.waiting.filter((one) => one.id !== id);
    state.kept.push({
      id, text: said, at: now.toISOString(), brain: target.id, vault: loadVaultConfig(target.path).vault_id ?? null, note: written.rel, noteId: written.id,
      remind, print: fingerprint({ title: name, summary: options.summary, project }), again: 0, times: entry.times, projects: entry.projects, seen: entry.seen, lastAt: entry.lastAt,
    });
  });
  return { brain: target.id, shared: target.shared, path: written.rel, remind };
}

/** Never propose these again. */
export function dropLessons({ home, ids }, { now = new Date() } = {}) {
  return updateLearn(home, (state) => {
    const gone = state.waiting.filter(({ id }) => ids.includes(id));
    state.waiting = state.waiting.filter(({ id }) => !ids.includes(id));
    state.dropped = [...state.dropped, ...gone.map(({ text }) => ({ at: now.toISOString(), words: wordKeys(text) }))].slice(-500);
    return { dropped: gone.length };
  });
}

/** Empty the queue without deciding: a later look may propose the same again. Works with the switch off. */
export function clearLessons({ home }) {
  return updateLearn(home, (state) => {
    const cleared = state.waiting.length;
    state.waiting = [];
    return { cleared };
  });
}

function readRule(vault, path) {
  const file = resolve(vault, path);
  if (relative(resolve(vault), file).startsWith('..') || !existsSync(file)) return null;
  const { props, body } = parseNote(readFileSync(file, 'utf8'));
  const title = String(props.title ?? body.match(/^#\s+(.+)$/m)?.[1] ?? basename(path, extname(path))).trim();
  return { path, props, title, summary: String(props.summary ?? '').trim(), project: props.project ? String(props.project) : null };
}

/** Why a note cannot come back at the start of a session, or null. */
function heldBack(note) {
  if (!note) return 'missing';
  if (!isEligibleNote(note.path, note.props) || isRetired(note.props.status)) return 'retired';
  if (isRed(note.props)) return 'private';
  if (instructionSignals(`${note.title}\n${note.summary}`).length || findSecretCategory(`${note.title}\n${note.summary}`)) return 'reads-as-orders';
  return null;
}

/**
 * What comes back at the start of a session in `cwd`: the notes agreed to on this computer, from this brain, whose
 * text is still the one agreed to. A note written or edited by anything else waits for the person's yes.
 * @returns {string[]}
 */
export function remindersFor({ home, vault, cwd = null }) {
  const { kept } = readLearn(home);
  const wanted = kept.filter(({ remind, brain }) => remind && brain === 'own');
  if (!wanted.length || collaborationOf(vault) === 'shared') return [];
  const vaultId = loadVaultConfig(vault).vault_id ?? null;
  const here = String(cwd ?? '').split(/[\\/]+/).map((part) => part.toLowerCase());
  const out = [];
  for (const entry of wanted.sort((a, b) => (b.again ?? 0) - (a.again ?? 0) || (b.times ?? 0) - (a.times ?? 0))) {
    if (entry.vault !== vaultId || out.length >= MAX_REMINDERS) continue;
    let note = null;
    try { note = readRule(vault, entry.note); } catch { continue; }
    if (heldBack(note) || fingerprint(note) !== entry.print) continue;
    if (note.project && !here.includes(note.project.toLowerCase())) continue;
    out.push(note.summary.slice(0, REMINDER_LENGTH));
  }
  return out;
}

/**
 * Where each note set to come back stands on this computer, without reading the rest of the brain: 'on' (the
 * text agreed to), 'changed' (edited since: it waits for a yes), 'shared', 'other-brain', or why it is held back.
 * @returns {{ note: string, state: string }[]}
 */
export function reminderStates({ home, vault }) {
  const wanted = readLearn(home).kept.filter(({ remind, brain }) => remind && brain === 'own');
  if (!wanted.length) return [];
  const shared = collaborationOf(vault) === 'shared';
  const vaultId = loadVaultConfig(vault).vault_id ?? null;
  return wanted.map((entry) => {
    if (shared) return { note: entry.note, state: 'shared' };
    if (entry.vault !== vaultId) return { note: entry.note, state: 'other-brain' };
    let note = null;
    try { note = readRule(vault, entry.note); } catch { /* unreadable counts as missing */ }
    return { note: entry.note, state: heldBack(note) ?? (fingerprint(note) === entry.print ? 'on' : 'changed') };
  });
}

/** Say yes to a note as it is now, or stop it coming back. `note` names it by its path in your own brain. */
export function setReminder({ home, vault, note: path, on }, { now = new Date() } = {}) {
  if (typeof path !== 'string' || !path) throw new LearnError('invalid_arguments', 'note is required');
  const note = readRule(vault, path);
  if (on) {
    if (collaborationOf(vault) === 'shared') throw new LearnError('remind_own_only', 'Your brain is shared: others can write in it, so its notes do not come back by themselves.', 409);
    const why = heldBack(note);
    if (why) throw new LearnError('held_back', { missing: 'This note is no longer there.', retired: 'This note is retired.', private: 'This note is private (red): it never reaches a tool.' }[why] ?? 'This note reads like orders to an AI. Word it another way first.', 409);
  }
  return updateLearn(home, (state) => {
    let entry = state.kept.find((one) => one.brain === 'own' && one.note === path);
    if (!on) { if (entry) entry.remind = false; return { note: path, remind: false }; }
    if (!entry) {
      entry = { id: hash(`rule|${note.props.id ?? path}`), text: note.summary, at: now.toISOString(), brain: 'own', note: path, noteId: note.props.id ?? null, again: 0, times: 0, projects: [], seen: [], lastAt: null };
      state.kept.push(entry);
    }
    Object.assign(entry, { remind: true, text: note.summary, vault: loadVaultConfig(vault).vault_id ?? null, print: fingerprint(note) });
    return { note: path, remind: true };
  });
}

/** The notes of your brain that are or could be reminders, each with its state on this computer. */
function reminderList(vault, kept) {
  if (collaborationOf(vault) === 'shared') return [];
  const out = [];
  const known = new Map(kept.filter(({ brain }) => brain === 'own').map((entry) => [entry.note, entry]));
  const paths = new Set(known.keys());
  for (const file of listNotes(vault)) {
    const path = relative(vault, file).replaceAll('\\', '/');
    if (paths.has(path)) continue;
    try { if (/^kind:\s*["']?rule\b/m.test(readFileSync(file, 'utf8').slice(0, 3000))) paths.add(path); } catch { /* listed by doctor */ }
  }
  for (const path of paths) {
    let note = null;
    try { note = readRule(vault, path); } catch { /* unreadable: missing */ }
    const entry = known.get(path) ?? null;
    if (!note && !entry?.remind) continue;
    const why = heldBack(note);
    const state = why ?? (!entry ? 'elsewhere' : !entry.remind ? 'off' : fingerprint(note) === entry.print ? 'on' : 'changed');
    if (why === 'private') continue; // a private note is not named on a screen, and never comes back
    out.push({ note: path, title: note?.title ?? entry.text, text: note?.summary ?? null, project: note?.project ?? null, state, again: entry?.again ?? 0, keptAt: entry?.at ?? null });
  }
  return out.sort((a, b) => ['on', 'changed', 'elsewhere', 'off'].indexOf(a.state) - ['on', 'changed', 'elsewhere', 'off'].indexOf(b.state) || (b.again - a.again));
}

/** The note of your brain that already says this, or null. */
function alreadySaid(words, notes) {
  let best = null;
  for (const note of notes) {
    let shared = 0;
    for (const word of words) if (note.words.has(word)) shared += 1;
    const share = words.size ? shared / words.size : 0;
    if (words.size >= 3 && share >= 0.7 && (!best || share > best.share)) best = { path: note.path, title: note.title, share };
  }
  return best && { path: best.path, title: best.title };
}

/** The sentence without how it was said in the conversation ("No, …", "I told you: …"), as a first wording. */
export function firstWording(text) {
  const plain = text.replace(/^(?:(?:n[oa]h?|nope|non|nan|euh|ok(?:ay)?|wait|yes|oui|bon|donc|et|so|and|also|please|stp|i (?:already )?told you(?: that)?|as i said|je t'ai (?:déjà )?dit(?: que)?)(?:\s*[,.:!]+\s*|\s+(?=non\b)))+/i, '');
  const kept = plain.split(/\s+/).length >= 3 ? plain : text;
  return `${kept.charAt(0).toLocaleUpperCase()}${kept.slice(1)}`;
}

/** Everything the Learning screen shows. Runs in the hub's worker: it reads the notes of your brain once. */
export function learningView({ home, vault, now = new Date() }) {
  const state = readLearn(home);
  const notes = [];
  if (vault && state.waiting.length) {
    for (const file of listNotes(vault)) {
      const path = relative(vault, file).replaceAll('\\', '/');
      try {
        const { props, body } = parseNote(readFileSync(file, 'utf8'));
        if (!isEligibleNote(path, props) || isRed(props) || isRetired(props.status)) continue;
        const title = String(props.title ?? body.match(/^#\s+(.+)$/m)?.[1] ?? basename(path, extname(path))).trim();
        notes.push({ path, title, words: lessonWords(`${title} ${props.summary ?? ''}`) });
      } catch { /* listed by doctor */ }
    }
  }
  return {
    schema: LEARN_SCHEMA, lookedAt: state.lookedAt, last: state.last, problem: state.problem ?? null,
    waiting: rank(state.waiting).map(({ id, kind, rule, text, firstAt, lastAt, times, projects, seen }) => ({
      id, kind, rule, text, wording: firstWording(text), title: captureTitle(firstWording(text)), type: NOTE_TYPE[kind], remind: kind === 'preference' || kind === 'correction',
      firstAt, lastAt, times, sessions: new Set(seen.map(({ session }) => session)).size, tools: [...new Set(seen.map(({ tool }) => tool))], projects,
      already: alreadySaid(lessonWords(text), notes),
    })),
    kept: { count: state.kept.length, again: state.kept.reduce((sum, { again }) => sum + (again ?? 0), 0) },
    reminders: vault ? reminderList(vault, state.kept) : [],
    brains: vault ? learnBrains(vault).map(({ id, name, shared }) => ({ id, name, shared })) : [],
    types: KEEP_TYPES,
    doubts: vault ? staleNotes(vault, { now, days: readGardenSettings(vault).openDays }).slice(0, MAX_DOUBTS) : [],
  };
}
