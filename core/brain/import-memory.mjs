// `cairn brain import-memory`: seeds a brain from the memories a person already keeps for Claude, so a
// new brain does not start empty. Sources are read, never written: the user CLAUDE.md, a project's
// CLAUDE.md / .claude/CLAUDE.md / CLAUDE.local.md, Claude Code auto memory folders
// (~/.claude/projects/<project>/memory/: a MEMORY.md index plus one topic file per memory, or the folder
// `autoMemoryDirectory` names in ~/.claude/settings.json), Claude Code rule files (~/.claude/rules/**/*.md
// and a project's .claude/rules/**/*.md) and any
// Markdown or text file given with --from (a memory export pasted from a chat app). Each memory item
// becomes one Inbox note through the same write path as `brain capture` (UUIDv7 id, the brain's
// restrictive labels, secret guard, log entries, lock). Guardrails: items that look like secrets are
// refused and never printed, exact duplicates of notes already in the brain and items imported before
// are skipped (provenance is kept in each note's front matter and in _brain/imports/claude-memory.json),
// instruction-like text is flagged, and one run imports at most --max items.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { captureSummary, captureTitle, guessCaptureType } from './capture.mjs';
import { parseNote } from './frontmatter.mjs';
import { instructionSignals } from './injection.mjs';
import { findSecretCategory } from './secrets.mjs';
import { listNotes } from './vault.mjs';
import { createBrainNote, planBrainNote, withBrainWriteLock } from './write.mjs';
import { writeFileAtomic } from '../fs/atomic.mjs';
import { userHome } from '../install/paths.mjs';
import { cairnHome } from '../install/state.mjs';
import { parseJson } from '../fs/json.mjs';

export const DEFAULT_IMPORT_MAX = 200;
export const IMPORT_STATE = '_brain/imports/claude-memory.json';
// Top-level bullets shorter than this stay grouped with their section: one note per tiny fact is noise.
const SHORT_BULLET = 80;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const BULLET = /^(?:[-*+]|\d+[.)])\s+/;
const FENCE = /^\s*(```|~~~)/;

/** The home folder Cairn treats as the user's (its parent when CAIRN_HOME ends in .cairn), like the adapters. */
export function claudeHome(env = process.env) {
  return userHome(cairnHome(undefined, env));
}

/** Claude Code's configuration folder: CLAUDE_CONFIG_DIR when set, else ~/.claude. */
export function claudeConfigDir(env = process.env) {
  return env.CLAUDE_CONFIG_DIR ? resolve(env.CLAUDE_CONFIG_DIR) : join(claudeHome(env), '.claude');
}

/** Where Claude Code keeps per-project folders (CAIRN_CLAUDE_PROJECTS overrides, as for `cairn usage`). */
export function claudeProjectsDir(env = process.env) {
  return env.CAIRN_CLAUDE_PROJECTS ? resolve(env.CAIRN_CLAUDE_PROJECTS) : join(claudeConfigDir(env), 'projects');
}

/** Claude Code names a project's folder after its path with every character but letters and digits as '-'. */
export function encodeProjectPath(path) {
  return String(path).replace(/[^A-Za-z0-9]/g, '-');
}

function realPath(path) {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

function gitRoot(directory) {
  let current = resolve(directory);
  for (;;) {
    if (existsSync(join(current, '.git'))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** A path for display and for `sources:`: `~/...` under the home folder, forward slashes. */
export function displayPath(path, home) {
  const rel = relative(home, path);
  const inside = rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  return (inside ? `~/${rel}` : path).replaceAll('\\', '/');
}

function autoMemoryFolder(directory) {
  const index = join(directory, 'MEMORY.md');
  const topics = existsSync(directory)
    ? readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md') && entry.name !== 'MEMORY.md')
      .map((entry) => join(directory, entry.name)).sort()
    : [];
  const files = topics.map((path) => ({ path, kind: 'auto-memory' }));
  if (isFile(index)) files.unshift({ path: index, kind: topics.length ? 'auto-memory-index' : 'markdown' });
  return files;
}

/** Every .md file under a rules folder, recursively (symlinks followed once), sorted for a stable order. */
function rulesFiles(directory) {
  const files = [];
  const visited = new Set();
  const walk = (folder) => {
    const key = realPath(folder);
    if (visited.has(key)) return;
    visited.add(key);
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(folder, entry.name);
      if (isDirectory(path)) walk(path);
      else if (entry.name.toLowerCase().endsWith('.md') && isFile(path)) files.push(path);
    }
  };
  if (isDirectory(directory)) walk(directory);
  return files.map((path) => ({ path, kind: 'markdown', scope: 'rules' }));
}

/**
 * The custom auto memory folder from Claude Code's user settings (`autoMemoryDirectory`, absolute or
 * `~/...`). Returns { folder } or { skipped: { source, reason } }, or {} when there is none.
 */
export function customAutoMemoryDir(env = process.env) {
  const home = claudeHome(env);
  const path = join(claudeConfigDir(env), 'settings.json');
  const source = displayPath(path, home);
  if (!isFile(path)) return {};
  let settings;
  try {
    settings = parseJson(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    return { skipped: { source, reason: `cannot read settings: ${error.message}` } };
  }
  if (!settings || typeof settings !== 'object' || !('autoMemoryDirectory' in settings)) return {};
  const value = settings.autoMemoryDirectory;
  if (typeof value !== 'string' || !value.trim()) {
    return { skipped: { source, reason: 'autoMemoryDirectory is not a path string' } };
  }
  const raw = value.trim();
  let folder;
  if (raw === '~') folder = home;
  else if (/^~[\\/]/.test(raw)) folder = join(home, raw.slice(2));
  else if (isAbsolute(raw)) folder = resolve(raw);
  else return { skipped: { source, reason: `autoMemoryDirectory must be absolute or start with ~/: "${raw}"` } };
  if (!isDirectory(folder)) {
    return { skipped: { source: displayPath(folder, home), reason: 'autoMemoryDirectory folder not found' } };
  }
  return { folder };
}

/**
 * The files an import reads, in order. Nothing is read unless asked for (owner decision 2026-12-15):
 * `user: true` reads the user CLAUDE.md and rule files; `allProjects: true` reads every auto memory
 * folder and the `autoMemoryDirectory` folder; `project` reads that project's instruction files, rules
 * and only its auto memory folder; `from` reads one file.
 */
export function memorySources(options = {}) {
  return collectSources(options).files;
}

/** The files an import reads and the sources it had to leave out, each with its reason. */
export function collectSources({ project, from, user = false, allProjects = false, env = process.env } = {}) {
  const home = claudeHome(env);
  const config = claudeConfigDir(env);
  const projects = claudeProjectsDir(env);
  const files = [];
  if (user) {
    const path = join(config, 'CLAUDE.md');
    if (isFile(path)) files.push({ path, kind: 'markdown', scope: 'user' });
    files.push(...rulesFiles(join(config, 'rules')));
  }
  const skipped = [];
  const custom = project || allProjects ? customAutoMemoryDir(env) : {};
  if (custom.skipped) skipped.push(custom.skipped);
  if (custom.folder) files.push(...autoMemoryFolder(custom.folder).map((file) => ({ ...file, scope: 'auto-memory' })));
  if (project) {
    const root = resolve(project);
    if (!isDirectory(root)) throw new Error(`--project: not a folder: "${root}"`);
    for (const name of ['CLAUDE.md', join('.claude', 'CLAUDE.md'), 'CLAUDE.local.md']) {
      const path = join(root, name);
      if (isFile(path)) files.push({ path, kind: 'markdown', scope: 'project' });
    }
    files.push(...rulesFiles(join(root, '.claude', 'rules')));
    const candidates = [...new Set([gitRoot(root), root, realPath(root)].filter(Boolean))];
    for (const candidate of candidates) {
      const folder = join(projects, encodeProjectPath(candidate), 'memory');
      if (isDirectory(folder)) {
        files.push(...autoMemoryFolder(folder).map((file) => ({ ...file, scope: 'auto-memory' })));
        break;
      }
    }
  }
  if (allProjects && isDirectory(projects)) {
    for (const entry of readdirSync(projects, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const folder = join(projects, entry.name, 'memory');
      if (entry.isDirectory() && isDirectory(folder)) {
        files.push(...autoMemoryFolder(folder).map((file) => ({ ...file, scope: 'auto-memory' })));
      }
    }
  }
  if (from) {
    const path = resolve(from);
    if (!isFile(path)) throw new Error(`--from: file not found: "${path}"`);
    files.push({ path, kind: 'markdown', scope: 'file' });
  }
  // One file reached twice (a symlink, or --from naming a detected file) is read once.
  const seen = new Set();
  const unique = files.filter((file) => {
    const key = process.platform === 'win32' ? realPath(file.path).toLowerCase() : realPath(file.path);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map((file) => ({ ...file, display: displayPath(file.path, home) }));
  return { files: unique, skipped };
}

function stripFrontMatter(lines) {
  if (lines[0]?.trim() !== '---') return { props: {}, start: 0 };
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
  if (end < 0) return { props: {}, start: 0 };
  const props = parseNote(`${lines.slice(0, end + 1).join('\n')}\n`).props;
  return { props, start: end + 1 };
}

function trimBlock(lines) {
  let start = 0;
  let end = lines.length;
  while (start < end && !lines[start].text.trim()) start += 1;
  while (end > start && !lines[end - 1].text.trim()) end -= 1;
  return lines.slice(start, end);
}

function onlyImports(text) {
  return text.split('\n').filter((line) => line.trim()).every((line) => /^\s*(?:[-*+]\s+)?@\S+\s*$/.test(line));
}

/**
 * Splits Markdown into memory items: one per section (heading), with each long top-level bullet of a
 * section as an item of its own; short bullets stay with their section. Code fences are never split.
 * Each item has its 1-based start line in the file, its heading (if any) and its text.
 */
export function splitMemoryText(input) {
  const lines = String(input).replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  const { start } = stripFrontMatter(lines);
  const sections = [];
  let current = { heading: null, line: start + 1, lines: [] };
  let fence = false;
  for (let index = start; index < lines.length; index += 1) {
    const text = lines[index];
    if (FENCE.test(text)) fence = !fence;
    const heading = !fence && /^#{1,6}\s+\S/.test(text);
    if (heading) {
      sections.push(current);
      current = { heading: text.replace(/^#{1,6}\s+/, '').replace(/\s+#+\s*$/, '').trim(), line: index + 1, lines: [] };
    } else current.lines.push({ text, line: index + 1, fenced: fence || FENCE.test(text) });
  }
  sections.push(current);

  const items = [];
  for (const section of sections) {
    // Top-level bullets: a bullet at column 0 with its indented or wrapped continuation lines.
    const own = [];
    const bullets = [];
    let bullet = null;
    for (const entry of section.lines) {
      if (!entry.fenced && BULLET.test(entry.text)) {
        bullet = { line: entry.line, lines: [entry] };
        bullets.push(bullet);
      } else if (bullet && entry.text.trim() && (/^\s/.test(entry.text) || entry.fenced)) bullet.lines.push(entry);
      else if (bullet && !entry.text.trim()) bullet.lines.push(entry);
      else {
        bullet = null;
        own.push(entry);
      }
    }
    const long = bullets.filter((item) => trimBlock(item.lines).map((entry) => entry.text).join(' ').length >= SHORT_BULLET);
    const grouped = section.lines.filter((entry) => !long.some((item) => item.lines.includes(entry)));
    const sectionBody = trimBlock(grouped).map((entry) => entry.text).join('\n');
    if (sectionBody.trim()) {
      items.push({
        line: section.heading ? section.line : trimBlock(grouped)[0].line,
        heading: section.heading,
        title: section.heading ?? sectionBody,
        body: sectionBody,
        text: section.heading ? `${section.heading}\n\n${sectionBody}` : sectionBody,
      });
    } else if (section.heading && !long.length) {
      items.push({ line: section.line, heading: section.heading, title: section.heading, body: '', text: '' });
    }
    for (const item of long) {
      const body = trimBlock(item.lines).map((entry) => entry.text).join('\n').replace(BULLET, '');
      items.push({ line: item.line, heading: section.heading, title: body, body, text: body });
    }
  }
  return items.sort((a, b) => a.line - b.line);
}

/** One auto memory topic file is one memory: its `name` titles it, its body is the text. */
function topicItem(input) {
  const lines = String(input).replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  const { props, start } = stripFrontMatter(lines);
  const body = lines.slice(start).join('\n').trim();
  const firstLine = lines.slice(start).findIndex((line) => line.trim());
  const name = typeof props.name === 'string' && props.name.trim() ? props.name.trim() : null;
  return [{
    line: start + 1 + Math.max(0, firstLine),
    heading: name,
    title: name ?? body,
    body,
    text: body,
    memoryType: typeof props.type === 'string' ? props.type : null,
  }];
}

const DECISION = /\b(decided|decisions?)\b/i;
const GOTCHA = /\b(gotchas?|pitfalls?)\b/i;

/** The note type an item announces, from clear signals only; null leaves it untyped (the capture default). */
export function guessImportType(item) {
  const first = item.text.split('\n').find((line) => line.trim()) ?? '';
  const prefixed = guessCaptureType(first.replace(BULLET, ''));
  if (prefixed && prefixed.rest.trim()) return { type: prefixed.type, why: prefixed.label };
  const title = `${item.heading ?? ''}\n${first}`;
  if (/^\s*(?:[-*+]\s+)?(decided|decision)\b/i.test(first) || (item.heading && DECISION.test(item.heading))) {
    return { type: 'decision', why: 'says "decided" or "decision"' };
  }
  if (GOTCHA.test(title)) return { type: 'gotcha', why: 'says "gotcha" or "pitfall"' };
  if (item.memoryType === 'reference') return { type: 'reference', why: 'auto memory type "reference"' };
  return { type: null, why: 'no clear signal: untyped in the Inbox' };
}

export function normalizedText(text) {
  // Exact duplicates up to layout: line breaks, spacing, case and list marks do not count.
  return String(text).replace(/\r\n?/g, '\n').replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/gm, '')
    .replace(/\s+/g, ' ').trim().toLowerCase();
}

export function contentHash(text) {
  return createHash('sha256').update(normalizedText(text)).digest('hex');
}

function readState(vault) {
  const path = join(vault, IMPORT_STATE);
  if (!existsSync(path)) return { version: 1, items: {} };
  try {
    const state = parseJson(readFileSync(path, 'utf8'));
    return { version: 1, items: state && typeof state.items === 'object' && state.items ? state.items : {} };
  } catch (error) {
    throw new Error(`Cannot read ${IMPORT_STATE}: ${error.message}. Fix or remove it, then rerun.`);
  }
}

/** Hashes of what the brain already holds: each note's body (without its title line) and recorded import hashes. */
function brainHashes(vault) {
  const bodies = new Map();
  const imported = new Map();
  for (const path of listNotes(vault)) {
    let parsed;
    try {
      parsed = parseNote(readFileSync(path, 'utf8'));
    } catch {
      continue;
    }
    const rel = relative(vault, path).replaceAll('\\', '/');
    const body = parsed.body.replace(/^\s*#\s+[^\n]*\n/, '');
    if (body.trim()) bodies.set(contentHash(body), rel);
    if (typeof parsed.props.import_hash === 'string') imported.set(parsed.props.import_hash, rel);
  }
  return { bodies, imported };
}

/**
 * Plans (and with apply, writes) an import. Returns one entry per item: `import` (would be or was
 * written), `skip` (with the reason) or `left` (over the cap); flags list instruction-like signals.
 */
export function importMemory(vault, {
  project, from, user = false, allProjects = false, apply = false, max = DEFAULT_IMPORT_MAX, env = process.env, now = new Date(),
} = {}) {
  if (!Number.isInteger(max) || max < 1 || max > 10_000) throw new Error('--max must be an integer from 1 to 10000.');
  if (!project && !from && !user && !allProjects) throw new Error('Say which memories to import: --user, --project <dir>, --all-projects or --from <file>. Nothing is read without one.');
  const { files: sources, skipped } = collectSources({ project, from, user, allProjects, env });
  const run = () => ({ ...planAndWrite(vault, sources, { apply, max, now }), skippedSources: skipped });
  return apply ? withBrainWriteLock(vault, run) : run();
}

function planAndWrite(vault, sources, { apply, max, now }) {
  const state = readState(vault);
  const { bodies, imported } = brainHashes(vault);
  const seen = new Map();
  const entries = [];
  let planned = 0;
  for (const source of sources) {
    let raw;
    try {
      if (statSync(source.path).size > MAX_FILE_BYTES) throw new Error('larger than 2 MiB');
      raw = readFileSync(source.path, 'utf8');
    } catch (error) {
      entries.push({ status: 'skip', type: null, title: basename(source.path), source: source.display, reason: `cannot read: ${error.message}`, flags: [] });
      continue;
    }
    if (source.kind === 'auto-memory-index') {
      entries.push({ status: 'skip', type: null, title: 'MEMORY.md', source: `${source.display}:1`, reason: 'auto memory index: its topic files are imported one by one', flags: [] });
      continue;
    }
    const items = source.kind === 'auto-memory' ? topicItem(raw) : splitMemoryText(raw);
    for (const item of items) {
      const where = `${source.display}:${item.line}`;
      const entry = { status: 'skip', type: null, title: '', source: where, flags: [] };
      entries.push(entry);
      const secret = findSecretCategory(`${item.heading ?? ''}\n${item.text}`);
      if (secret) {
        // Never echo any of the item: the title could hold the secret too.
        entry.title = '(hidden)';
        entry.reason = `looks like a ${secret}: refused, fix the source or leave it out`;
        continue;
      }
      entry.title = captureTitle(String(item.title).trimStart().replace(BULLET, '')) || '(empty)';
      if (!item.body.trim()) {
        entry.reason = 'empty';
        continue;
      }
      if (onlyImports(item.body)) {
        entry.reason = 'only @imports of other files';
        continue;
      }
      entry.flags = instructionSignals(item.text);
      const guess = guessImportType(item);
      entry.type = guess.type;
      entry.typeRule = guess.why;
      const hash = contentHash(item.text);
      if (state.items[hash] || imported.has(hash)) {
        entry.reason = `imported before${imported.has(hash) ? ` (${imported.get(hash)})` : state.items[hash]?.note ? ` (${state.items[hash].note})` : ''}`;
        continue;
      }
      if (bodies.has(hash)) {
        entry.reason = `same text already in the brain (${bodies.get(hash)})`;
        continue;
      }
      if (seen.has(hash)) {
        entry.reason = `same text as ${seen.get(hash)}`;
        continue;
      }
      seen.set(hash, where);
      if (planned >= max) {
        entry.status = 'left';
        entry.reason = `over --max ${max}`;
        continue;
      }
      planned += 1;
      entry.status = 'import';
      entry.hash = hash;
      entry.options = {
        ...(guess.type ? { type: guess.type } : {}),
        title: entry.title,
        summary: captureSummary(item.body) || entry.title,
        body: `# ${entry.title}\n\n${item.text.trim()}\n`,
        inbox: true,
        source: [where],
        set: ['imported_from=claude-memory', `import_hash=${hash}`],
      };
    }
  }

  for (const entry of entries.filter((item) => item.status === 'import')) {
    try {
      if (apply) {
        const result = createBrainNote(vault, entry.options, now);
        entry.path = result.rel;
        entry.id = result.displayId;
        state.items[entry.hash] = { source: entry.source, note: result.rel, at: now.toISOString() };
        if (result.index?.status === 'failed') entry.indexWarning = result.index.reason;
      } else {
        entry.path = planBrainNote(vault, entry.options, now).rel;
      }
    } catch (error) {
      entry.status = 'skip';
      entry.reason = `refused by the write path: ${error.message}`;
    }
    delete entry.options;
    delete entry.hash;
  }
  if (apply && entries.some((entry) => entry.status === 'import' && entry.id)) {
    writeFileAtomic(join(vault, IMPORT_STATE), `${JSON.stringify(state, null, 2)}\n`);
  }
  const count = (status) => entries.filter((entry) => entry.status === status).length;
  return {
    dryRun: !apply,
    sources: sources.map((source) => source.display),
    entries: entries.map(({ hash, options, ...entry }) => entry),
    imported: count('import'),
    skipped: count('skip'),
    left: count('left'),
    max,
  };
}
