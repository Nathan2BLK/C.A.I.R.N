import {
  existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';

import { PRIVACY_LEVELS, readCard } from './cards.mjs';
import { assertBrainWritable, loadVaultConfig } from './config.mjs';
import { parseNote, serializeNote } from './frontmatter.mjs';
import { displayId, uuidv7 } from './id.mjs';
import { indexWrittenNotes } from './retrieval.mjs';
import { retrySync, withFileLock } from '../fs/atomic.mjs';
import { assertNoSecrets } from './secrets.mjs';
import { findZone, loadVaultZones, weakerThanZone, zoneOfPath } from './templates/zones.mjs';
import { validateNote } from './validate.mjs';
import { git as safeGit } from '../security/git.mjs';
import { assertWritableInside, isInside, portableStem } from '../security/real-path.mjs';
import { parseJson } from '../fs/json.mjs';

const TYPE_ROLES = {
  decision: 'knowledge',
  gotcha: 'knowledge',
  concept: 'knowledge',
  reference: 'knowledge',
  procedure: 'procedures',
  system: 'systems',
  team: 'teams',
  person: 'people',
  topic: 'maps',
  'work-item': 'work',
  workstream: 'work',
  source: 'sources',
  daily: 'journal',
};
const SOURCE_REQUIRED = new Set(['decision', 'gotcha', 'concept', 'reference', 'procedure', 'system']);
const LIST_PROPERTIES = new Set([
  'tags', 'aliases', 'systems', 'topics', 'related', 'sources', 'supersedes',
  'members', 'owns',
]);
const PROP_ORDER = [
  'id', 'type', 'summary', 'owner', 'origin', 'visibility', 'classification', 'privacy',
  'status', 'confidence', 'created', 'updated', 'verified', 'topics', 'sources',
];
const SKIPPED = new Set(['.git', '.obsidian', '_brain', 'node_modules', 'Attachments', 'Templates']);

function localDate(now = new Date()) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function safeName(title) {
  const name = String(title)
    .replace(/[\\/:*?"<>|#^[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!name || name === '.' || name === '..') throw new Error('Title does not produce a valid file name.');
  // The same name on every machine the vault reaches: no trailing dot or space, no Windows device name.
  const stem = portableStem(name.slice(0, 120));
  if (!stem) throw new Error(`Title "${name}" is a name Windows keeps for a device (CON, PRN, AUX, NUL, COM1-9, LPT1-9): choose another title.`);
  return stem;
}

function fileFormat(buffer) {
  const bytes = Buffer.from(buffer);
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const text = bytes.toString('utf8', bom ? 3 : 0);
  return { bom, eol: text.match(/\r\n|\n|\r/)?.[0] ?? '\n', text };
}

function encoded(format, text) {
  const normalized = String(text).replace(/\r\n|\r|\n/g, format.eol);
  return Buffer.concat([Buffer.from(format.bom ? '\uFEFF' : ''), Buffer.from(normalized)]);
}

function relativePath(vault, path) {
  return relative(vault, path).replaceAll('\\', '/');
}

const insideVault = (vault, path) => isInside(vault, path);

function resolvedVaultFile(vault, reference) {
  const root = realpathSync(vault);
  const explicit = resolve(vault, reference);
  if (!insideVault(vault, explicit) || !existsSync(explicit)
    || !explicit.toLowerCase().endsWith('.md')) return null;
  const real = realpathSync(explicit);
  if (!insideVault(root, real) || !statSync(real).isFile()) return null;
  const rel = relativePath(root, real);
  if (rel.split('/')[0].toLowerCase() === '_brain') throw new Error(`Note not found: ${reference}`);
  if (relativePath(vault, explicit).split('/')[0].toLowerCase() === '_brain') {
    throw new Error(`Note not found: ${reference}`);
  }
  return { path: real, rel, raw: false };
}

function noteFiles(vault, roles) {
  const rawNames = new Set([
    roles.work?.toLowerCase(), roles.inbox?.toLowerCase(), 'tickets', 'workstreams', 'inbox',
  ]);
  const notes = [];
  function walk(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (SKIPPED.has(entry.name)) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        const rel = relativePath(vault, path);
        notes.push({ path, rel, raw: rawNames.has(rel.split('/')[0].toLowerCase()) });
      }
    }
  }
  walk(vault);
  return notes;
}

function noteInfo(note) {
  const parsed = parseNote(readFileSync(note.path, 'utf8'));
  return {
    ...note,
    title: parsed.body.match(/^#\s+(.+)$/m)?.[1]?.trim() || basename(note.path, '.md'),
    ...parsed,
  };
}

function tokens(value) {
  return new Set(String(value).toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu) ?? []);
}

function similarity(left, right) {
  const a = tokens(left);
  const b = tokens(right);
  const intersection = [...a].filter((token) => b.has(token)).length;
  return intersection / Math.max(1, Math.min(a.size, b.size));
}

function resolveNote(vault, reference, { includeRaw = true } = {}) {
  const config = loadVaultConfig(vault);
  const explicit = resolvedVaultFile(vault, reference);
  if (explicit) return noteInfo(explicit);
  const needle = String(reference).trim().toLowerCase();
  const matches = noteFiles(vault, config.roles)
    .filter((note) => includeRaw || !note.raw)
    .map(noteInfo)
    .filter((note) => [
      note.rel.toLowerCase(),
      basename(note.path, '.md').toLowerCase(),
      note.title.toLowerCase(),
      String(note.props.id ?? '').toLowerCase(),
      String(note.props.id ?? '').slice(-8).toLowerCase(),
    ].includes(needle));
  if (matches.length === 0) throw new Error(`Note not found: ${reference}`);
  if (matches.length > 1) {
    throw new Error(`Ambiguous note: ${reference} (${matches.map(({ rel }) => rel).join(', ')})`);
  }
  return matches[0];
}

function findingsOf(props) {
  const findings = validateNote(props);
  if (SOURCE_REQUIRED.has(props.type) && props.status !== 'superseded') {
    const sources = Array.isArray(props.sources) ? props.sources : props.sources ? [props.sources] : [];
    if (sources.length === 0) findings.push({ code: 'MISSING_SOURCES', field: 'sources' });
  }
  return findings.map(({ code, field }) => `${code}:${field}`);
}

/** `known`: findings the note already had, for an edit that must not be held up by them. */
function assertValid(props, known = []) {
  const findings = findingsOf(props).filter((finding) => !known.includes(finding));
  if (findings.length) {
    const detail = findings.join(', ');
    throw new Error(`Note schema validation failed: ${detail}`);
  }
}

// A journal is as private as the brain allows, never more: a red journal in a brain whose ceiling is
// orange (the default) made `brain doctor` report the brain above its ceiling after its first log entry.
function journalPrivacy(vault) {
  let ceiling = 'orange';
  try {
    ceiling = readCard(vault).card?.privacyCeiling ?? 'orange';
  } catch {
    ceiling = 'orange';
  }
  return PRIVACY_LEVELS.includes(ceiling) ? ceiling : 'orange';
}

function privacyFor(classification) {
  return classification === 'public' ? 'green' : classification === 'confidential' ? 'red' : 'orange';
}

function wikiLink(value) {
  const text = String(value).trim();
  return text.startsWith('[[') && text.endsWith(']]') ? text : `[[${text}]]`;
}

function normalizeList(value, property) {
  const values = Array.isArray(value) ? value : value ? String(value).split(';').map((item) => item.trim()) : [];
  if (['topics', 'related', 'systems', 'supersedes'].includes(property)) return values.map(wikiLink);
  return values;
}

function applyAssignments(props, assignments) {
  for (const assignment of assignments) {
    const match = String(assignment).match(/^([A-Za-z_][\w-]*)(\+=|-=|=)([\s\S]*)$/);
    if (!match) throw new Error('Bad assignment, expected key=value, key+=item or key-=item.');
    const [, key, operator, value] = match;
    const list = LIST_PROPERTIES.has(key) || Array.isArray(props[key]);
    if (operator === '=') {
      props[key] = list ? normalizeList(value, key) : value;
    } else {
      if (!list) throw new Error(`Property '${key}' is not a list and cannot use ${operator}.`);
      const current = normalizeList(props[key], key);
      const additions = normalizeList(value, key);
      props[key] = operator === '+='
        ? [...new Set([...current, ...additions])]
        : current.filter((item) => !additions.includes(item));
    }
  }
}

function defaultBody(type, title) {
  const sections = {
    decision: ['Context', 'Decision', 'Consequences', 'Sources'],
    gotcha: ['Symptom', 'Cause', 'Fix', 'Sources'],
    concept: ['Details', 'Sources'],
    reference: ['Content', 'Sources'],
    procedure: ['When to use', 'Steps', 'Validation', 'Rollback', 'Sources'],
    system: ['What it is', 'Where', 'Gotchas'],
    team: ['Scope', 'Members', 'Owns', 'Contacts', 'Sources'],
    person: ['Role', 'Knows about'],
    topic: ['Overview'],
    'work-item': ['Objective', 'Outcome', 'Next', 'Log'],
    workstream: ['Purpose', 'Status', 'Next', 'Log'],
    source: ['Source'],
    daily: ['Log'],
  }[type] ?? [];
  return `# ${title}\n\n${sections.map((section) => `## ${section}\n`).join('\n')}`;
}

// One writer at a time per brain (CLI, MCP server and hub alike): every write below reads log.md, the
// journal note or the note itself, then rewrites it, and checks for duplicates before creating a note.
// The lock file lives in _brain/cache/, which a brain's .gitignore already leaves out of git.
export function withBrainWriteLock(vault, fn) {
  assertBrainWritable(vault);
  return withFileLock(join(resolve(vault), '_brain', 'cache', 'writes'), fn);
}

// Every file is checked against the vault first (resolveInside): a role folder or a title can never lead
// outside it, through '..', a link, a junction or a Windows device name.
function commitPlans(plans, vault) {
  const staged = [];
  const committed = [];
  for (const plan of plans) assertWritableInside(vault, plan.path);
  try {
    for (const plan of plans) {
      mkdirSync(dirname(plan.path), { recursive: true });
      const temporary = join(dirname(plan.path), `.${basename(plan.path)}.${process.pid}.${randomUUID()}.tmp`);
      writeFileSync(temporary, plan.after);
      staged.push({ ...plan, temporary });
    }
    for (const plan of staged) {
      retrySync(() => renameSync(plan.temporary, plan.path));
      committed.push(plan);
    }
  } catch (error) {
    for (const plan of committed.reverse()) {
      try {
        if (plan.before === null) rmSync(plan.path, { force: true });
        else {
          const restore = `${plan.path}.${randomUUID()}.restore`;
          writeFileSync(restore, plan.before);
          retrySync(() => renameSync(restore, plan.path));
        }
      } catch {
        // Preserve the original error; the staged files are still cleaned up below.
      }
    }
    for (const plan of staged) rmSync(plan.temporary, { force: true });
    throw error;
  }
  for (const plan of staged) rmSync(plan.temporary, { force: true });
}

// Every note write goes through here, so the search index never lags behind what Cairn wrote.
function commitAndIndex(vault, plans) {
  commitPlans(plans, vault);
  return indexWrittenNotes(vault, plans.map((plan) => plan.rel ?? relativePath(vault, plan.path)));
}

function timestamp(now = new Date()) {
  return now.toTimeString().slice(0, 5);
}

/**
 * Who writes, for the journal of a shared brain: the name git signs this person's commits with, else the
 * session name of the computer. Null in a brain of one person: its journal stays one note per day.
 */
export function journalAuthor(vault, config = loadVaultConfig(vault)) {
  if (config.collaboration !== 'shared') return null;
  let name = '';
  try { name = String(safeGit(vault, ['config', '--get', 'user.name'])).trim(); } catch { /* not set, or not a git folder */ }
  if (!name) { try { name = userInfo().username; } catch { /* no account name */ } }
  try { return safeName(name.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 60)).replace(/^[. ]+/, '') || 'someone'; } catch { return 'someone'; }
}

function appendLogPlan(vault, plans, message, now = new Date()) {
  const day = localDate(now);
  const config = loadVaultConfig(vault);
  const logPath = join(vault, 'log.md');
  const logBefore = existsSync(logPath) ? readFileSync(logPath) : null;
  const logFormat = logBefore === null ? { bom: false, eol: '\n', text: '' } : fileFormat(logBefore);
  const logText = `${logFormat.text.replace(/\s*$/, '')}${logFormat.text.trim() ? '\n' : ''}- [${timestamp(now)}] ${message}`;
  plans.push({ path: logPath, before: logBefore, after: encoded(logFormat, `${logText}\n`) });

  const author = journalAuthor(vault, config);
  const journalPath = join(vault, config.roles.journal, `${day}${author ? ` ${author}` : ''}.md`);
  const journalBefore = existsSync(journalPath) ? readFileSync(journalPath) : null;
  if (journalBefore) {
    const format = fileFormat(journalBefore);
    plans.push({
      path: journalPath,
      before: journalBefore,
      after: encoded(format, `${format.text.replace(/\s*$/, '')}\n- ${timestamp(now)} ${message}\n`),
    });
  } else {
    const props = {
      id: uuidv7(),
      type: 'daily',
      summary: `Daily activity log ${author ? `of ${author} ` : ''}for ${day}, recording completed work and curation.`,
      ...(author ? { author } : {}),
      owner: config.owner,
      origin: config.vault_id,
      visibility: 'personal',
      classification: 'restricted',
      privacy: journalPrivacy(vault),
      created: day,
      updated: day,
    };
    const body = `# ${day}${author ? ` ${author}` : ''}\n\n## Log\n\n- ${timestamp(now)} ${message}\n`;
    plans.push({
      path: journalPath,
      before: null,
      after: Buffer.from(serializeNote(props, body, PROP_ORDER)),
    });
  }
}

// Validation findings an Inbox capture may carry: the Inbox is the raw layer (never linted or indexed),
// where a thought waits to be sorted. Each one relaxed is returned, so the caller says so out loud.
const INBOX_RELAXED = new Set(['MISSING_REQUIRED:type', 'INVALID_SUMMARY_LENGTH:summary', 'MISSING_SOURCES:sources']);

function uniqueInboxFile(vault, folder, title) {
  const name = safeName(title);
  let file = join(vault, folder, `${name}.md`);
  for (let suffix = 2; existsSync(file); suffix += 1) file = join(vault, folder, `${name} ${suffix}.md`);
  return file;
}

/**
 * Everything `createBrainNote` would write, without writing it: the note's path, properties and exact
 * text, plus the log entries. `options.inbox` files the note in the vault's Inbox (raw layer) instead
 * of its type's folder: the type may be absent, and a short summary or missing sources are allowed
 * there and listed in `relaxed`; a name already taken gets a number instead of an error.
 */
export function planBrainNote(vault, options, now = new Date()) {
  const config = loadVaultConfig(vault);
  const inbox = options.inbox === true;
  const role = TYPE_ROLES[options.type];
  if (!role && !(inbox && !options.type)) throw new Error(`Unknown type '${options.type}'.`);
  if (!options.title) throw new Error('The --title option is required.');
  if (!options.summary) throw new Error('The --summary option is required.');
  assertNoSecrets(JSON.stringify(options));
  const title = String(options.title).trim();
  const summary = String(options.summary).trim();
  // A vault created from a brain template has zones. `zone` files the note there instead of the
  // default folder of its type, and wherever the note lands, the labels the zone declares are the
  // defaults: a note created in a restricted zone is restricted unless the caller says otherwise.
  const zones = loadVaultZones(vault);
  const folder = options.zone
    ? findZone(zones, options.zone).folder
    : inbox ? config.roles.inbox
      : options.type === 'daily' ? config.roles.journal : config.roles[role];
  const zone = zoneOfPath(zones, `${folder}/note.md`);
  const classification = options.classification ?? zone?.classification ?? 'restricted';
  const privacy = options.privacy ?? zone?.privacy ?? privacyFor(classification);
  const day = localDate(now);
  const props = {
    id: uuidv7(now.getTime()),
    ...(options.type ? { type: options.type } : {}),
    summary,
    owner: config.owner,
    origin: config.vault_id,
    visibility: options.visibility ?? 'personal',
    classification,
    privacy,
    created: day,
    updated: day,
  };
  if (SOURCE_REQUIRED.has(options.type)) {
    props.status = 'active';
    props.confidence = 'medium';
  }
  if (options.source?.length) props.sources = normalizeList(options.source, 'sources');
  if (options.topic?.length) props.topics = normalizeList(options.topic, 'topics');
  applyAssignments(props, options.set ?? []);
  // Fail closed: a note labelled below its zone could be read from another brain or through MCP. Checked
  // after `set`, which could otherwise lower the labels the zone asks for (privacy=green).
  const weaker = weakerThanZone(zone, { classification: props.classification, privacy: props.privacy });
  if (weaker.length > 0) {
    throw new Error(`Zone ${zone.folder} requires at least classification ${zone.classification ?? 'any'} and privacy ${zone.privacy ?? 'any'}; ${weaker.join(' and ')} would be weaker. File the note in another zone, or keep the zone labels.`);
  }
  let relaxed = [];
  if (inbox) {
    const findings = validateNote(props).map(({ code, field }) => `${code}:${field}`);
    if (SOURCE_REQUIRED.has(props.type) && props.status !== 'superseded'
      && (!Array.isArray(props.sources) || props.sources.length === 0)) findings.push('MISSING_SOURCES:sources');
    const refused = findings.filter((finding) => !INBOX_RELAXED.has(finding));
    if (refused.length) throw new Error(`Note schema validation failed: ${refused.join(', ')}`);
    relaxed = findings;
  } else {
    if (SOURCE_REQUIRED.has(props.type) && (!Array.isArray(props.sources) || props.sources.length === 0)) {
      throw new Error(`Type '${props.type}' requires at least one --source.`);
    }
    assertValid(props);
  }

  let file;
  if (inbox) file = uniqueInboxFile(vault, folder, title);
  else {
    const candidates = noteFiles(vault, config.roles).map(noteInfo);
    const normalizedTitle = safeName(title).toLowerCase();
    const duplicate = candidates.find((note) =>
      note.title.toLowerCase() === normalizedTitle
        || basename(note.path, '.md').toLowerCase() === normalizedTitle
        || (note.props.type === props.type && similarity(note.title, title) >= 0.75)
        || (note.props.type === props.type && similarity(note.props.summary ?? '', summary) >= 0.8)
    );
    if (duplicate && !options.force) {
      throw new Error(`Possible duplicate: ${duplicate.rel}. Use --force if the note is distinct.`);
    }
    file = join(vault, folder, `${safeName(title)}.md`);
    // `overwrite: false` (MCP): `force` only passes the duplicate heuristic, an existing file is never replaced.
    if (existsSync(file) && (!options.force || options.overwrite === false)) throw new Error(`Note already exists: ${relativePath(vault, file)}`);
  }
  const body = options.body ?? defaultBody(options.type, title);
  const text = serializeNote(props, body.startsWith('#') ? body : `# ${title}\n\n${body}`, PROP_ORDER);
  assertNoSecrets(text);
  const plans = [{ path: file, before: existsSync(file) ? readFileSync(file) : null, after: Buffer.from(text) }];
  const linkName = basename(file, '.md');
  appendLogPlan(vault, plans, `${inbox ? 'capture' : 'new'} | [[${linkName}]] (${options.type ?? 'untyped'})`, now);
  return {
    rel: relativePath(vault, file), id: props.id, displayId: displayId(props.id), props, text, relaxed,
    also: plans.slice(1).map((plan) => relativePath(vault, plan.path)), plans,
  };
}

export function createBrainNote(vault, options, now = new Date()) {
  return withBrainWriteLock(vault, () => createBrainNoteLocked(vault, options, now));
}

function createBrainNoteLocked(vault, options, now) {
  const plan = planBrainNote(vault, options, now);
  const index = commitAndIndex(vault, plan.plans);
  return { rel: plan.rel, id: plan.id, displayId: plan.displayId, index, ...(options.inbox ? { relaxed: plan.relaxed } : {}) };
}

function updateNote(vault, reference, mutate, options) {
  return withBrainWriteLock(vault, () => updateNoteLocked(vault, reference, mutate, options));
}

function updateNoteLocked(vault, reference, mutate, { keepFindings = false } = {}) {
  assertNoSecrets(reference);
  const note = resolveNote(vault, reference);
  const path = note.path;
  const buffer = readFileSync(path);
  const format = fileFormat(buffer);
  const parsed = parseNote(format.text);
  const known = keepFindings && parsed.hasFm ? findingsOf(parsed.props) : [];
  const result = mutate(parsed.props, parsed.body) ?? {};
  if (parsed.hasFm) {
    parsed.props.updated = localDate();
    assertValid(parsed.props, known);
  }
  const text = parsed.hasFm
    ? serializeNote(parsed.props, result.body ?? parsed.body, PROP_ORDER)
    : result.body ?? parsed.body;
  assertNoSecrets(text);
  const index = commitAndIndex(vault, [{ path, rel: note.rel, before: buffer, after: encoded(format, text) }]);
  return { rel: note.rel, id: parsed.props.id, index };
}

/**
 * Writes already-computed text to existing notes in one all-or-nothing commit, keeps each file's BOM
 * and line endings, appends one log entry and refreshes the search index. Used by `brain link-raw`; an
 * edit with `create: true` writes a new note that must not exist yet (Journal notes written by Cairn).
 * @param {string} vault
 * @param {Array<{path: string, rel: string, text: string, create?: boolean}>} edits absolute path, vault-relative path, new text
 */
export function commitBrainEdits(vault, edits, message, now = new Date()) {
  return withBrainWriteLock(vault, () => commitBrainEditsLocked(vault, edits, message, now));
}

function commitBrainEditsLocked(vault, edits, message, now) {
  assertNoSecrets(edits.map((edit) => edit.text).join('\n'));
  const plans = edits.map(({ path, rel, text, create = false }) => {
    // `create`: a new file; it must not exist, so nothing is ever overwritten by it.
    if (create) {
      if (existsSync(path)) throw new Error(`Note already exists: ${rel}`);
      return { path, rel, before: null, after: Buffer.from(text) };
    }
    const before = readFileSync(path);
    return { path, rel, before, after: encoded(fileFormat(before), text) };
  });
  appendLogPlan(vault, plans, message, now);
  return { index: commitAndIndex(vault, plans) };
}

/** `keepFindings`: a gap the note already had (no source, a short summary) stays as it is and does not refuse the edit. */
export function setBrainNote(vault, reference, assignments, options) {
  if (!assignments.length) throw new Error('At least one key=value assignment is required.');
  return updateNote(vault, reference, (props) => {
    if (Object.keys(props).length === 0) throw new Error('Cannot set properties on a note without front matter.');
    assertNoSecrets(assignments.join('\n'));
    applyAssignments(props, assignments);
  }, options);
}

export function appendBrainNote(vault, reference, { section = 'Log', text }) {
  if (!text) throw new Error('The --text option is required.');
  assertNoSecrets(text);
  return updateNote(vault, reference, (_props, body) => {
    const lines = body.replace(/\r\n|\r/g, '\n').split('\n');
    const heading = lines.findIndex((line) => new RegExp(
      `^#{2,6}\\s+${section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i',
    ).test(line));
    const entry = String(text).trim();
    if (heading < 0) {
      return { body: `${body.replace(/\s*$/, '')}\n\n## ${section}\n\n${entry}\n` };
    }
    const level = lines[heading].match(/^#+/)[0].length;
    let end = heading + 1;
    while (end < lines.length && !(lines[end].match(/^(#+)\s/) && lines[end].match(/^(#+)\s/)[1].length <= level)) end += 1;
    while (end > heading + 1 && !lines[end - 1].trim()) end -= 1;
    lines.splice(end, 0, entry);
    return { body: lines.join('\n') };
  });
}

export function linkBrainNotes(vault, sourceReference, targetReference) {
  assertNoSecrets([sourceReference, targetReference].join('\n'));
  const target = resolveNote(vault, targetReference);
  const property = target.props.type === 'topic' ? 'topics' : 'related';
  return updateNote(vault, sourceReference, (props) => {
    if (Object.keys(props).length === 0) throw new Error('Cannot link a note without front matter.');
    const current = normalizeList(props[property], property);
    const link = wikiLink(target.title);
    props[property] = [...new Set([...current, link])];
  });
}

export function logBrainMessage(vault, message, now = new Date()) {
  return withBrainWriteLock(vault, () => logBrainMessageLocked(vault, message, now));
}

function logBrainMessageLocked(vault, message, now) {
  if (!String(message).trim()) throw new Error('A log message is required.');
  assertNoSecrets(message);
  const plans = [];
  appendLogPlan(vault, plans, `note | ${String(message).trim()}`, now);
  return { index: commitAndIndex(vault, plans) };
}

export function markBrainCurated(vault, now = new Date()) {
  return withBrainWriteLock(vault, () => markBrainCuratedLocked(vault, now));
}

function markBrainCuratedLocked(vault, now) {
  let commit;
  try {
    commit = String(safeGit(vault, ['rev-parse', 'HEAD'])).trim();
  } catch {
    throw new Error('Vault is not a git repository.');
  }
  const path = join(vault, '_brain', 'state.json');
  const before = existsSync(path) ? readFileSync(path) : null;
  const format = before ? fileFormat(before) : { bom: false, eol: '\n', text: '' };
  const previous = before ? parseJson(format.text || '{}') : {};
  const state = { ...previous, curated_commit: commit, curated_at: now.toISOString() };
  commitPlans([{ path, before, after: encoded(format, `${JSON.stringify(state, null, 2)}\n`) }], vault);
  return { commit, displayId: commit.slice(0, 8) };
}
