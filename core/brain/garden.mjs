// `cairn brain garden`: what to tend in a brain so it stays useful over months. Read-only and deterministic:
// no model, no network, nothing written. It complements `brain lint` (schema of each note) and `brain doctor`
// (retrieval health, body near-duplicates) and never repeats their findings: it counts them and names the
// command that lists them instead.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, extname, join, posix, relative } from 'node:path';
import { loadVaultConfig } from './config.mjs';
import { DEFAULT_OPEN_CLAIM_DAYS, findOpenClaims } from './doubts.mjs';
import { findNearDuplicates } from './duplicates.mjs';
import { parseNote } from './frontmatter.mjs';
import { extractLinks } from './link-raw.mjs';
import { lintVaultNotes } from './lint.mjs';
import { classificationAllowed, isEligibleNote, isRetired } from './retrieval.mjs';
import { noteUse, useKey } from './retrieval-usage.mjs';
import { fold, isStopword } from './text.mjs';
import { listNotes, SKIPPED_DIRECTORIES } from './vault.mjs';
import { parseJson } from '../fs/json.mjs';

const DAY_MS = 86_400_000;
// Days after which a note of this type should be re-read. null: never stale (a map does not age).
export const DEFAULT_STALE_DAYS = Object.freeze({ decision: 180, gotcha: 365, procedure: 120, topic: null });
export const DEFAULT_INBOX_DAYS = 14;
// A note counts as never used only once there is enough to tell: this many days of questions, this many questions.
export const UNUSED_DAYS = 60;
export const UNUSED_MIN_QUESTIONS = 100;
// Above this share of shared title+summary words, two current notes probably say the same thing.
export const SIMILAR_THRESHOLD = 0.8;
// At most this many findings per rule are listed; the rest are counted, never dropped silently.
export const MAX_PER_RULE = 50;
const WEAK_SUMMARY = /^(todo|tbd|tbc|wip|n\/?a|none|summary|draft|xxx|\?+|-+|\.+)\b/i;
const MIN_SUMMARY_WORDS = 5;
const SKIP_PATH = /^(journal\/|templates\/|log\.md$)/i;
const WORD = /[\p{L}\p{N}]+/gu;
const SEVERITY_ORDER = ['warn', 'info'];

/**
 * Optional `garden` block of `_brain/config.json`:
 *   staleDays  { <type>: days | null }  merged over the defaults (decision 180, gotcha 365, procedure 120, topic never)
 *   inboxDays  days an Inbox note may wait before it is reported (14)
 *   openDays   days after which a sentence saying "not done yet" is checked against newer notes (7; null: never)
 * Invalid values fall back to the default and are listed in `problems`.
 */
export function gardenSettings(raw) {
  const settings = { staleDays: { ...DEFAULT_STALE_DAYS }, inboxDays: DEFAULT_INBOX_DAYS, openDays: DEFAULT_OPEN_CLAIM_DAYS, problems: [] };
  if (raw === undefined || raw === null) return settings;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    settings.problems.push('garden must be an object; defaults are used');
    return settings;
  }
  if (raw.staleDays !== undefined) {
    if (!raw.staleDays || typeof raw.staleDays !== 'object' || Array.isArray(raw.staleDays)) {
      settings.problems.push('garden.staleDays must be an object of type: days; defaults are used');
    } else {
      for (const [type, days] of Object.entries(raw.staleDays)) {
        if (days === null || (Number.isInteger(days) && days >= 1 && days <= 36_500)) settings.staleDays[type] = days;
        else settings.problems.push(`garden.staleDays.${type} must be a whole number of days (1 to 36500) or null; ${settings.staleDays[type] ?? 'never'} is used`);
      }
    }
  }
  if (raw.inboxDays !== undefined) {
    if (Number.isInteger(raw.inboxDays) && raw.inboxDays >= 1 && raw.inboxDays <= 3650) settings.inboxDays = raw.inboxDays;
    else settings.problems.push(`garden.inboxDays must be a whole number of days (1 to 3650); ${DEFAULT_INBOX_DAYS} is used`);
  }
  if (raw.openDays !== undefined) {
    if (raw.openDays === null || (Number.isInteger(raw.openDays) && raw.openDays >= 1 && raw.openDays <= 3650)) settings.openDays = raw.openDays;
    else settings.problems.push(`garden.openDays must be a whole number of days (1 to 3650) or null; ${DEFAULT_OPEN_CLAIM_DAYS} is used`);
  }
  for (const key of Object.keys(raw)) {
    if (!['staleDays', 'inboxDays', 'openDays'].includes(key)) settings.problems.push(`garden.${key} is not a known setting; it is ignored`);
  }
  return settings;
}

export function readGardenSettings(vault) {
  const file = join(vault, '_brain', 'config.json');
  if (!existsSync(file)) return gardenSettings(undefined);
  try {
    return gardenSettings(parseJson(readFileSync(file, 'utf8')).garden);
  } catch (error) {
    const settings = gardenSettings(undefined);
    settings.problems.push(`_brain/config.json cannot be read (${error.message}); defaults are used`);
    return settings;
  }
}

/** A YYYY-MM-DD (optionally followed by a time) as a UTC day, or null. */
export function dayOf(value) {
  const match = String(value ?? '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(time) ? null : time;
}

function isoDay(time) {
  return new Date(time).toISOString().slice(0, 10);
}

function idDay(id) {
  const match = String(id ?? '').match(/^([0-9a-f]{8})-([0-9a-f]{4})-7/i);
  if (!match) return null;
  const millis = Number.parseInt(`${match[1]}${match[2]}`, 16);
  return Math.floor(millis / DAY_MS) * DAY_MS;
}

function listValue(value) {
  if (Array.isArray(value)) return value.map(String);
  return value === undefined || value === null || value === '' ? [] : [String(value)];
}

function titleOf(path, body, props) {
  return String(props.title ?? body.match(/^#\s+(.+)$/m)?.[1] ?? basename(path, extname(path))).trim();
}

function quote(value) {
  return `"${String(value).replaceAll('"', '\\"')}"`;
}

function words(value) {
  return (fold(value).match(WORD) ?? []).filter((word) => !isStopword(word));
}

function normalizedTitle(title) {
  return words(title).join(' ');
}

/** Text without fenced and inline code: a link written as an example is not a link. In a table, `\\|` is the `|` of a link. */
function linkableText(body) {
  return body.replaceAll('\\|', '|').replace(/^(```|~~~)[\s\S]*?^\1\s*$/gm, '').replace(/`[^`\n]*`/g, '');
}

/** Every file of the vault outside skipped folders (notes and attachments), as vault-relative paths. */
function allFiles(vault) {
  const files = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) files.push(relative(vault, path).replaceAll('\\', '/'));
    }
  };
  walk(vault);
  return files;
}

/**
 * Resolves a link target the way Obsidian does (full path, then the shortest path ending with it), and also
 * by a note's title or alias, since Cairn writes `[[Title]]` links. Returns the vault-relative path or null.
 */
function linkResolver(files, notes) {
  const byPath = new Map();
  const byBase = new Map();
  for (const rel of files) {
    const lower = rel.toLowerCase();
    const bare = lower.endsWith('.md') ? lower.slice(0, -3) : lower;
    byPath.set(bare, rel);
    if (bare !== lower) byPath.set(lower, rel);
    const base = bare.split('/').at(-1);
    byBase.set(base, [...(byBase.get(base) ?? []), rel]);
  }
  const byName = new Map();
  for (const note of notes) {
    for (const name of [note.title, ...note.aliases]) {
      const key = fold(name).trim();
      if (key && !byName.has(key)) byName.set(key, note.path);
    }
  }
  return (target, source, kind) => {
    const clean = target.replaceAll('\\', '/').replace(/^\/+/, '');
    const lower = clean.toLowerCase();
    const bare = lower.replace(/\.md$/, '');
    if (kind === 'markdown') {
      const local = posix.normalize(posix.join(posix.dirname(source), bare)).toLowerCase();
      if (byPath.has(local)) return byPath.get(local);
    }
    if (byPath.has(bare)) return byPath.get(bare);
    if (byPath.has(lower)) return byPath.get(lower);
    if (bare.includes('/')) {
      const hit = [...byPath.keys()].filter((path) => path.endsWith(`/${bare}`)).sort((a, b) => a.length - b.length)[0];
      if (hit) return byPath.get(hit);
    } else if (byBase.has(bare)) return [...byBase.get(bare)].sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
    return byName.get(fold(clean.replace(/\.md$/i, '')).trim()) ?? null;
  };
}

function finding(severity, rule, path, why, action, command, extra = {}) {
  return { severity, rule, path, why, action, command, ...extra };
}

function jaccard(left, right) {
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / (left.size + right.size - shared);
}

/**
 * The gardening report of a brain. `audience` (another brain's ceiling, 'internal') hides notes above it,
 * counted in `skipped.hiddenByClassification`. `now` is injectable so the report is reproducible.
 */
export function gardenBrain(vault, { now = new Date(), audience = null, brainId = null, use = null } = {}) {
  const settings = readGardenSettings(vault);
  const config = loadVaultConfig(vault);
  const inboxRoot = String(config.roles.inbox ?? 'Inbox').toLowerCase();
  const today = dayOf(now.toISOString());
  const skipped = { unreadable: [], hiddenByClassification: 0, retired: 0 };
  const notes = [];
  const inbox = [];
  for (const file of listNotes(vault)) {
    const path = relative(vault, file).replaceAll('\\', '/');
    let parsed;
    try {
      parsed = parseNote(readFileSync(file, 'utf8'));
    } catch (error) {
      skipped.unreadable.push({ path, reason: error.code ?? error.message });
      continue;
    }
    const { props, body } = parsed;
    if (audience && !classificationAllowed(props.classification, audience)) {
      skipped.hiddenByClassification += 1;
      continue;
    }
    const record = {
      path,
      props,
      body,
      type: props.type ? String(props.type) : null,
      title: titleOf(path, body, props),
      aliases: listValue(props.aliases),
      summary: typeof props.summary === 'string' ? props.summary.trim() : '',
      retired: isRetired(props.status),
    };
    if (path.split('/')[0].toLowerCase() === inboxRoot) inbox.push(record);
    if (SKIP_PATH.test(path) || !isEligibleNote(path, props)) continue;
    notes.push(record);
  }
  const prefix = 'cairn brain';
  const findings = [];

  // 1. Stale: not reviewed for longer than its type allows. The review date is the latest of
  //    reviewed/verified/updated, else created, else the date inside its UUIDv7 id.
  for (const note of notes) {
    if (note.retired) continue;
    const limit = settings.staleDays[note.type];
    if (!limit) continue;
    const dates = ['reviewed', 'verified', 'updated'].map((key) => dayOf(note.props[key])).filter((day) => day !== null);
    const reviewed = dates.length ? Math.max(...dates) : dayOf(note.props.created) ?? idDay(note.props.id);
    if (reviewed === null) {
      findings.push(finding('info', 'stale-undated', note.path, `A ${note.type} with no review, update or creation date: its age cannot be told.`,
        'Read it, then record when it was last checked.', `${prefix} set ${quote(note.path)} verified=${isoDay(today)}`));
      continue;
    }
    const age = Math.floor((today - reviewed) / DAY_MS);
    if (age <= limit) continue;
    findings.push(finding(age > 2 * limit ? 'warn' : 'info', 'stale', note.path,
      `A ${note.type} last reviewed ${isoDay(reviewed)} (${age} days ago); ${note.type} notes are re-read every ${limit} days.`,
      'Re-read it: still true, record the check; no longer true, update it or mark it superseded.',
      `${prefix} set ${quote(note.path)} verified=${isoDay(today)}`, { ageDays: age, limitDays: limit }));
  }

  // 1b. A sentence that says something is not finished, written a while ago (core/brain/doubts.mjs). With a newer
  //     note on the same subject it is probably settled: a warning. Alone it is only old.
  if (settings.openDays) {
    for (const doubt of findOpenClaims(notes, { now, days: settings.openDays })) {
      const { newer } = doubt;
      findings.push(finding(newer ? 'warn' : 'info', newer ? 'out-of-date' : 'open-claim', doubt.path,
        `Says "${doubt.quote}" since ${doubt.since}${newer ? `, and ${newer.path} is newer on the same subject (${newer.date})` : ` (${doubt.ageDays} days ago)`}.`,
        newer ? 'Read both. Settled: update the sentence, or mark the note superseded. Still true: record the check.' : 'Still true: record the check. Settled: update the sentence.',
        `${prefix} set ${quote(doubt.path)} verified=${isoDay(today)}`, { quote: doubt.quote, since: doubt.since, ageDays: doubt.ageDays, ...(newer ? { newer } : {}) }));
    }
  }

  // 2. Inbox notes waiting to be filed.
  for (const note of inbox) {
    const arrived = dayOf(note.props.created) ?? idDay(note.props.id);
    if (arrived === null) {
      findings.push(finding('info', 'inbox-undated', note.path, 'An Inbox note with no created date: how long it has waited cannot be told.',
        'File it into a typed note, or delete it if it is no longer useful.', `${prefix} get ${quote(note.path)} --summary`));
      continue;
    }
    const age = Math.floor((today - arrived) / DAY_MS);
    if (age <= settings.inboxDays) continue;
    findings.push(finding('warn', 'inbox-waiting', note.path, `In the Inbox since ${isoDay(arrived)} (${age} days; the limit is ${settings.inboxDays}).`,
      'File it into a typed note (decision, procedure, reference...) or delete it.', `${prefix} get ${quote(note.path)} --summary`, { ageDays: age }));
  }

  // 3. Links: broken targets, orphans, superseded notes still linked as current.
  const files = allFiles(vault);
  const resolve = linkResolver(files, notes);
  const outbound = new Map(notes.map((note) => [note.path, new Set()]));
  const inbound = new Map(notes.map((note) => [note.path, []]));
  const byPath = new Map(notes.map((note) => [note.path, note]));
  const brokenSeen = new Set();
  const replacementOf = (note) => {
    const target = listValue(note.props.superseded_by ?? note.props.supersededBy)[0];
    return target ? target.replace(/^\[\[|\]\]$/g, '').split('|')[0].trim() : null;
  };
  // A note's replacement links to it on purpose (`supersedes`, or "this replaces X" in its text).
  const replaces = new Map(notes.map((note) => [note.path, new Set(listValue(note.props.supersedes)
    .flatMap((value) => extractLinks(value)).map(({ target, kind }) => resolve(target, note.path, kind)).filter(Boolean))]));
  for (const note of notes) {
    const propText = Object.entries(note.props).filter(([key]) => !['id', 'summary'].includes(key))
      .flatMap(([, value]) => listValue(value)).join('\n');
    for (const { target, kind } of [...extractLinks(propText), ...extractLinks(linkableText(note.body))]) {
      const hit = resolve(target, note.path, kind);
      if (!hit) {
        const key = `${note.path}\u0000${target.toLowerCase()}`;
        if (brokenSeen.has(key)) continue;
        brokenSeen.add(key);
        findings.push(finding('warn', 'broken-link', note.path, `Links to "${target}", which is not a file, note title or alias of this brain.`,
          'Point the link at the right note, or remove it.', `${prefix} search ${quote(basename(target, extname(target)))}`, { target }));
        continue;
      }
      if (hit === note.path) continue;
      outbound.get(note.path).add(hit);
      if (inbound.has(hit)) inbound.get(hit).push(note.path);
    }
  }
  // A note that says it replaces another one, which still reads as current: both would be served.
  for (const [from, targets] of replaces) {
    if (byPath.get(from).retired) continue;
    for (const target of targets) {
      const old = byPath.get(target);
      if (!old || old.retired || target === from) continue;
      findings.push(finding('warn', 'replaced-current', target, `${from} says it replaces this note, but this one still reads as current: your tools can be given either.`,
        'Mark it superseded, or remove `supersedes` from the newer note.',
        `${prefix} set ${quote(target)} status=superseded superseded_by=${quote(`[[${basename(from, '.md')}]]`)}`, { newer: { path: from, title: byPath.get(from).title } }));
    }
  }
  for (const note of notes) {
    if (note.retired) {
      skipped.retired += 1;
      const replacement = replacementOf(note);
      const replacedBy = replacement ? resolve(replacement, note.path, 'wiki') : null;
      const current = inbound.get(note.path).filter((from) => from !== replacedBy && !replaces.get(from).has(note.path) && !byPath.get(from).retired);
      for (const from of [...new Set(current)]) {
        findings.push(finding('warn', 'superseded-linked', from,
          `Links to ${note.path}, which is ${String(note.props.status).toLowerCase()}${replacement ? ` (replaced by ${replacement})` : ''}: a reader following it gets outdated facts.`,
          replacement ? `Link ${replacement} instead and drop the old link.` : 'Link the note that replaced it, or drop the link.',
          `${prefix} link ${quote(from)} ${quote(replacement ?? '<replacement>')}`, { target: note.path, ...(replacement ? { replacement } : {}) }));
      }
      continue;
    }
    if (['daily', 'topic'].includes(note.type)) continue;
    if (outbound.get(note.path).size === 0 && inbound.get(note.path).length === 0) {
      findings.push(finding('info', 'orphan', note.path, 'No link to or from any other note: it is found only by search, never by following a link.',
        'Link it to the topic or system it belongs to.', `${prefix} link ${quote(note.path)} ${quote('<topic>')}`));
    }
  }

  // 4. Weak summaries. Missing ones and lengths outside 40-200 characters are `brain lint` findings, counted below.
  for (const note of notes) {
    if (note.retired || !note.summary || note.summary.length < 40 || note.summary.length > 200) continue;
    const summaryWords = words(note.summary);
    let reason = null;
    if (WEAK_SUMMARY.test(note.summary)) reason = 'it is a placeholder';
    else if (normalizedTitle(note.summary) === normalizedTitle(note.title)) reason = 'it only repeats the title';
    else if (summaryWords.length < MIN_SUMMARY_WORDS) reason = `it has fewer than ${MIN_SUMMARY_WORDS} meaningful words`;
    if (reason) {
      findings.push(finding('info', 'summary-weak', note.path, `Its summary is weak: ${reason}. Search ranks and answers from the summary first.`,
        'Write one sentence that says what the note answers.', `${prefix} set ${quote(note.path)} summary=${quote('<one sentence: what this note answers>')}`));
    }
  }

  // 5. Probable duplicates from title and summary. Body near-duplicates are `brain doctor` findings.
  const current = notes.filter((note) => !note.retired);
  const doctorPairs = new Set();
  let doctorDuplicates = 0;
  try {
    const found = findNearDuplicates(vault, { limit: Number.MAX_SAFE_INTEGER });
    for (const { paths } of found.pairs) doctorPairs.add(paths.join('\u0000'));
    doctorDuplicates = found.pairs.length;
  } catch {
    // Counted as 0: the doctor reports its own failure to check.
  }
  const reported = new Set();
  const byTitle = new Map();
  for (const note of current) {
    const key = normalizedTitle(note.title);
    if (key) byTitle.set(key, [...(byTitle.get(key) ?? []), note]);
  }
  for (const group of byTitle.values()) {
    if (group.length < 2) continue;
    const paths = group.map(({ path }) => path).sort();
    for (let index = 1; index < paths.length; index += 1) reported.add([paths[0], paths[index]].join('\u0000'));
    findings.push(finding('warn', 'duplicate-title', paths[0], `${paths.length} current notes have the same title: ${paths.join(', ')}.`,
      'Merge them into one note, or mark the older one superseded by the newer.',
      `${prefix} set ${quote(paths[1])} status=superseded superseded_by=${quote(`[[${basename(paths[0], '.md')}]]`)}`, { paths }));
  }
  // The index note of a folder (Decisions/Decisions.md) is worded like the next folder's on purpose.
  const isFolderIndex = ({ path }) => path.split('/').at(-2)?.toLowerCase() === basename(path, extname(path)).toLowerCase();
  const sets = current.filter((note) => !isFolderIndex(note)).map((note) => ({ note, set: new Set(words(`${note.title} ${note.summary}`)) })).filter(({ set }) => set.size >= 4);
  const owners = new Map();
  sets.forEach(({ set }, position) => {
    for (const word of set) (owners.get(word) ?? owners.set(word, []).get(word)).push(position);
  });
  const candidates = new Set();
  for (const list of owners.values()) {
    if (list.length < 2 || list.length > 50) continue;
    for (let left = 0; left < list.length; left += 1) for (let right = left + 1; right < list.length; right += 1) candidates.add(`${list[left]}:${list[right]}`);
  }
  const similar = [];
  for (const pair of candidates) {
    const [left, right] = pair.split(':').map(Number);
    const score = jaccard(sets[left].set, sets[right].set);
    if (score < SIMILAR_THRESHOLD) continue;
    const paths = [sets[left].note.path, sets[right].note.path].sort();
    const key = paths.join('\u0000');
    if (reported.has(key) || doctorPairs.has(key)) continue;
    reported.add(key);
    similar.push({ paths, score: Number(score.toFixed(2)) });
  }
  similar.sort((a, b) => b.score - a.score || a.paths[0].localeCompare(b.paths[0]));
  for (const { paths, score } of similar) {
    findings.push(finding('warn', 'similar-notes', paths[0], `${paths[0]} and ${paths[1]} share ${Math.round(score * 100)} % of their title and summary words.`,
      'Merge them, or make each summary say what sets it apart.',
      `${prefix} set ${quote(paths[1])} status=superseded superseded_by=${quote(`[[${basename(paths[0], '.md')}]]`)}`, { paths, similarity: score }));
  }

  // 6. Use: how often each note was given to an AI tool (the retrieval ledger, opaque keys). It ranks the findings,
  //    a doubtful note your tools read every day before one nobody opens, and names the notes never given.
  const usage = use ?? noteUse({ now });
  const served = (path) => usage.counts.get(useKey(byPath.get(path)?.props.id ?? path)) ?? 0;
  for (const item of findings) {
    const times = served(item.path);
    if (times) item.served = times;
  }
  const countedDays = usage.since ? Math.floor((today - dayOf(usage.since)) / DAY_MS) : 0;
  const enough = countedDays >= UNUSED_DAYS && usage.questions >= UNUSED_MIN_QUESTIONS;
  if (enough) {
    for (const note of current) {
      const born = dayOf(note.props.created) ?? idDay(note.props.id);
      if (isFolderIndex(note) || note.type === 'topic' || born === null || (today - born) / DAY_MS < UNUSED_DAYS || served(note.path)) continue;
      findings.push(finding('info', 'never-used', note.path, `No AI tool was given this note in ${countedDays} days and ${usage.questions} questions.`,
        'Give it a summary with the words you would ask with, merge it, or archive it.', `${prefix} set ${quote(note.path)} status=archived`));
    }
  }

  // What lint and doctor already report: counted and pointed to, never repeated.
  let lint = { findings: 0, summary: 0 };
  try {
    const lintFindings = lintVaultNotes(vault);
    lint = { findings: lintFindings.length, summary: lintFindings.filter(({ field }) => field === 'summary').length };
  } catch {
    lint = { findings: null, summary: null };
  }

  findings.sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity)
    || a.rule.localeCompare(b.rule) || (b.served ?? 0) - (a.served ?? 0) || a.path.localeCompare(b.path));
  const kept = [];
  const counts = {};
  const omitted = {};
  for (const item of findings) {
    counts[item.rule] = (counts[item.rule] ?? 0) + 1;
    if (counts[item.rule] <= MAX_PER_RULE) kept.push(item);
    else omitted[item.rule] = (omitted[item.rule] ?? 0) + 1;
  }
  return {
    schemaVersion: 1,
    brain: brainId ?? 'own',
    date: isoDay(today),
    settings: { staleDays: settings.staleDays, inboxDays: settings.inboxDays, openDays: settings.openDays },
    use: { questions: usage.questions, days: countedDays, enough },
    problems: settings.problems,
    notes: notes.length,
    inbox: inbox.length,
    counts,
    findings: kept,
    omitted,
    skipped,
    elsewhere: {
      lint: { ...lint, command: 'cairn brain lint', covers: 'missing fields, summary missing or outside 40-200 characters, invalid ids and labels' },
      doctor: { nearDuplicates: doctorDuplicates, command: 'cairn brain doctor', covers: 'notes whose bodies are 80 % or more the same text, index and brain health' },
    },
    ok: !findings.some(({ severity }) => severity === 'warn'),
  };
}
