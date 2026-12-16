// `cairn brain link-raw`: gives raw working files (no front matter, no inbound links) a place in the graph
// by listing them in one managed section of their ticket or workstream hub note.
//
// Layout it understands (the raw layer, see isRawLayerFile in vault.mjs):
//   Tickets/<KEY - title>/<KEY>.md          hub of a ticket folder (also <folder name>.md)
//   Workstreams/<name>/<name>.md            hub of a workstream folder
//   ...a ticket folder nested at any depth with its own <KEY>.md is a hub of its own; its files belong to it.
// Every .md file in a hub's folder tree with no inbound link from anywhere in the vault gets one link in
//   <!-- cairn:working-files:begin --> ... <!-- cairn:working-files:end -->
// at the end of the hub. Nothing else in the hub changes, and the raw files are never touched.
//
// Safety: symlinks and junctions are never followed; a hub that is a link or resolves outside the vault is
// refused; the vault's own folders (`_brain`, `.obsidian`, `.git`, `en-us`, `node_modules`, dot folders) are
// never scanned; text that looks like a secret is refused; the write is all or nothing.
import {
  existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync,
} from 'node:fs';
import { basename, dirname, join, posix, sep } from 'node:path';
import { assertNoSecrets } from './secrets.mjs';
import { SKIPPED_DIRECTORIES } from './vault.mjs';
import { commitBrainEdits } from './write.mjs';
import { parseJson } from '../fs/json.mjs';

export const BEGIN_MARKER = '<!-- cairn:working-files:begin -->';
export const END_MARKER = '<!-- cairn:working-files:end -->';
export const BACKUP_NOTE = 'Back up the vault first (copy the folder, or commit it in git): this command edits hub notes.';
const MAX_READ_BYTES = 5 * 1024 * 1024;
const TICKET_KEY = /^([A-Z][A-Z0-9]+-\d+)(?:\s.*)?$/i;
const RAW_ROOTS = [['tickets', 'ticket'], ['workstreams', 'workstream']];

const lower = (value) => value.toLowerCase();
const toPosix = (path) => path.split(sep).join('/');
const compare = (a, b) => (lower(a) < lower(b) ? -1 : lower(a) > lower(b) ? 1 : a < b ? -1 : a > b ? 1 : 0);

/** Machine logs written by agents (docs/agent/ACTIVITY_LOG.md, ...): never linked, hidden from the graph. */
export function isMachineLog(rel) {
  const parts = rel.split('/').slice(0, -1).map(lower);
  return parts.some((part, index) => part === 'docs' && parts[index + 1] === 'agent');
}

const isSkippedDirectory = (name) => SKIPPED_DIRECTORIES.has(name) || name === 'node_modules' || name.startsWith('.');

/** All .md files below `root` (vault-relative, posix), without following links; reports links it skipped. */
function listMarkdown(root, startRel = '') {
  const files = [];
  const links = [];
  const walk = (directory, rel) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) { links.push(childRel); continue; }
      if (entry.isDirectory()) {
        if (!isSkippedDirectory(entry.name)) walk(join(directory, entry.name), childRel);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        files.push(childRel);
      }
    }
  };
  walk(startRel ? join(root, startRel) : root, startRel);
  return { files, links };
}

function readText(path) {
  if (statSync(path).size > MAX_READ_BYTES) return '';
  return readFileSync(path, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n|\r/g, '\n');
}

const blockPattern = new RegExp(`${BEGIN_MARKER}[\\s\\S]*?${END_MARKER}`, 'g');

function blocks(text) {
  const begins = text.split(BEGIN_MARKER).length - 1;
  const ends = text.split(END_MARKER).length - 1;
  const matches = [...text.matchAll(blockPattern)];
  return { begins, ends, matches, valid: begins === ends && matches.length === begins && begins <= 1 };
}

/** Link targets in a note: wikilinks, embeds and markdown links to .md files. */
export function extractLinks(text) {
  const targets = [];
  for (const [, inner] of text.matchAll(/!?\[\[([^\]\n]+?)\]\]/g)) {
    const target = inner.split('|')[0].split('#')[0].split('^')[0].trim();
    if (target) targets.push({ target, kind: 'wiki' });
  }
  for (const [, raw] of text.matchAll(/\]\((<[^>\n]+>|[^)\s]+)(?:\s+"[^"\n]*")?\)/g)) {
    let target = raw.startsWith('<') ? raw.slice(1, -1) : raw;
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) continue;
    target = target.split('#')[0];
    try { target = decodeURIComponent(target); } catch { /* keep as written */ }
    if (target.toLowerCase().endsWith('.md')) targets.push({ target, kind: 'markdown' });
  }
  return targets;
}

function buildResolver(files) {
  const byPath = new Map();
  const byBase = new Map();
  for (const rel of files) {
    const bare = lower(rel.slice(0, -3));
    byPath.set(bare, rel);
    const base = bare.split('/').at(-1);
    byBase.set(base, [...(byBase.get(base) ?? []), rel]);
  }
  const best = (candidates, sourceRel) => {
    if (candidates.length <= 1) return candidates[0];
    const sourceDirectory = dirname(sourceRel);
    const sameFolder = candidates.filter((rel) => dirname(rel) === sourceDirectory);
    const pool = sameFolder.length > 0 ? sameFolder : candidates;
    return [...pool].sort((a, b) => a.split('/').length - b.split('/').length || compare(a, b))[0];
  };
  // Obsidian's rule for a link that is not a full path: shortest unique path, so a partial path matches by suffix.
  return (target, sourceRel, kind) => {
    const clean = target.replaceAll('\\', '/').replace(/^\/+/, '').replace(/\.md$/i, '');
    const bare = lower(clean);
    if (kind === 'markdown') {
      const relative = posix.normalize(posix.join(dirname(sourceRel), clean));
      const hit = byPath.get(lower(relative)) ?? byPath.get(bare);
      if (hit) return hit;
    }
    if (byPath.has(bare)) return byPath.get(bare);
    if (bare.includes('/')) return best([...byPath].filter(([path]) => path.endsWith(`/${bare}`)).map(([, rel]) => rel), sourceRel);
    return best(byBase.get(bare) ?? [], sourceRel);
  };
}

/** Wikilink to the file by its full path from the vault root; a markdown link when the path cannot be a wikilink. */
export function formatLink(rel) {
  const bare = rel.slice(0, -3);
  const alias = basename(bare).replace(/[[\]|]/g, ' ').replace(/\s+/g, ' ').trim() || 'note';
  if (/[[\]|#^\\]/.test(bare)) {
    const encoded = rel.split('/').map((part) => encodeURIComponent(part).replace(/\(/g, '%28').replace(/\)/g, '%29')).join('/');
    return `[${alias}](${encoded})`;
  }
  return `[[${bare}|${alias}]]`;
}

export function renderSection(entries, hubDirectory) {
  const groups = new Map();
  for (const rel of entries) {
    const inside = rel.slice(hubDirectory.length + 1);
    const group = dirname(inside) === '.' ? '' : dirname(inside);
    groups.set(group, [...(groups.get(group) ?? []), rel]);
  }
  const names = [...groups.keys()].sort((a, b) => (a === '' ? -1 : b === '' ? 1 : compare(a, b)));
  const lines = [BEGIN_MARKER, '## Working files', '', 'Raw files of this folder that nothing else links to. Maintained by `cairn brain link-raw`: edits between the markers are replaced on the next run.', ''];
  for (const group of names) {
    lines.push(`### ${group === '' ? 'Top level' : group}`, '');
    for (const rel of groups.get(group).sort(compare)) lines.push(`- ${formatLink(rel)}`);
    lines.push('');
  }
  lines.push(END_MARKER);
  return lines.join('\n');
}

/** Pure text edit: the hub text with its managed section set to `section` (null removes it). */
export function applySection(text, section) {
  const found = blocks(text);
  if (!found.valid) throw new Error('the managed markers are unbalanced or repeated');
  const [match] = found.matches;
  if (!match) {
    if (section === null) return text;
    return `${text.replace(/\s*$/, '')}\n\n${section}\n`;
  }
  const start = match.index;
  const end = start + match[0].length;
  if (section !== null) return `${text.slice(0, start)}${section}${text.slice(end)}`;
  const before = text.slice(0, start).replace(/\s*$/, '');
  const after = text.slice(end).replace(/^\n+/, '');
  return after ? `${before}\n\n${after}` : `${before}\n`;
}

function assertInside(root, path) {
  const real = realpathSync(path);
  if (real !== root && !real.startsWith(`${root}${sep}`)) throw new Error(`refusing a path outside the vault: ${path}`);
  if (lstatSync(path).isSymbolicLink()) throw new Error(`refusing a link: ${path}`);
}

function discoverHubs(root) {
  const hubs = [];
  const refused = [];
  const consider = (directory, name, kind, nested) => {
    const key = kind === 'ticket' || nested ? TICKET_KEY.exec(name)?.[1] : null;
    const names = [...new Set([...(key ? [`${key}.md`] : []), `${name}.md`])];
    const hubName = names.find((candidate) => existsSync(join(root, directory, candidate)));
    // A nested folder is its own hub only when it is a ticket folder with its own hub note.
    if (nested && !hubName) return;
    hubs.push({ kind, directory, hubRel: hubName ? `${directory}/${hubName}` : null, expectedHub: `${directory}/${names[0]}` });
  };
  const descend = (directory, kind) => {
    for (const child of readdirSync(join(root, directory), { withFileTypes: true })) {
      if (child.isSymbolicLink() || !child.isDirectory() || isSkippedDirectory(child.name)) continue;
      const childDirectory = `${directory}/${child.name}`;
      if (TICKET_KEY.test(child.name)) consider(childDirectory, child.name, kind, true);
      descend(childDirectory, kind);
    }
  };
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const root0 = RAW_ROOTS.find(([name]) => name === lower(entry.name));
    if (!root0) continue;
    if (entry.isSymbolicLink() || !entry.isDirectory()) { refused.push({ path: entry.name, reason: 'not a plain folder (links are never followed)' }); continue; }
    const [, kind] = root0;
    for (const child of readdirSync(join(root, entry.name), { withFileTypes: true })) {
      if (child.isSymbolicLink()) { refused.push({ path: `${entry.name}/${child.name}`, reason: 'link (never followed)' }); continue; }
      if (!child.isDirectory() || isSkippedDirectory(child.name)) continue;
      const directory = `${entry.name}/${child.name}`;
      consider(directory, child.name, kind, false);
      descend(directory, kind);
    }
  }
  return { hubs: hubs.sort((a, b) => compare(a.directory, b.directory)), refused };
}

/**
 * Folder prefixes from the vault's Obsidian "Excluded files" setting (`userIgnoreFilters` in .obsidian/app.json).
 * A missing, unreadable or malformed file means no filters. Regular-expression filters (/.../) are not interpreted.
 */
export function readObsidianIgnore(vault) {
  try {
    const filters = parseJson(readFileSync(join(vault, '.obsidian', 'app.json'), 'utf8').replace(/^\uFEFF/, '')).userIgnoreFilters;
    return Array.isArray(filters) ? filters.filter((item) => typeof item === 'string' && item.trim() && !/^\/.*\/$/.test(item.trim())).map((item) => item.trim()) : [];
  } catch {
    return [];
  }
}

/** A prefix matches from the vault root (`docs/pages/x.md`) or from any folder below it (`Tickets/K/docs/pages/x.md`). */
export function matchesPrefix(rel, prefix) {
  const clean = prefix.replaceAll('\\', '/').replace(/^\/+/, '');
  if (!clean) return false;
  const path = lower(rel);
  const wanted = lower(clean);
  return path.startsWith(wanted) || path.includes(`/${wanted}`);
}

/**
 * Plans the edits without writing anything.
 * @param {string} vault
 * @param {{exclude?: string[], obsidianIgnore?: boolean}} [options] extra path prefixes to skip; whether to honour app.json filters (default true)
 * @returns {{vault: string, hubs: Array<object>, refused: Array<{path: string, reason: string}>, totals: object}}
 */
export function planLinkRaw(vault, { exclude = [], obsidianIgnore = true } = {}) {
  if (!existsSync(vault) || !statSync(vault).isDirectory()) throw new Error(`Vault folder not found: ${vault}`);
  const prefixes = [...(obsidianIgnore ? readObsidianIgnore(vault) : []), ...exclude];
  const isExcluded = (rel) => prefixes.some((prefix) => matchesPrefix(rel, prefix));
  const root = realpathSync(vault);
  const { files, links: skippedLinks } = listMarkdown(root);
  const { hubs, refused } = discoverHubs(root);
  const hubFiles = new Set(hubs.map((hub) => hub.hubRel).filter(Boolean));
  const resolve = buildResolver(files);

  // Inbound links, read from every note; the managed sections of the hubs do not count, or the list would hold itself up.
  const inbound = new Set();
  const texts = new Map();
  for (const rel of files) {
    let text = readText(join(root, rel));
    if (hubFiles.has(rel)) {
      const found = blocks(text);
      if (found.valid) text = text.replace(blockPattern, '');
    }
    texts.set(rel, text);
    for (const { target, kind } of extractLinks(text)) {
      const hit = resolve(target, rel, kind);
      if (hit && hit !== rel) inbound.add(hit);
    }
  }

  const planned = [];
  for (const hub of hubs) {
    const result = {
      kind: hub.kind, directory: hub.directory, hub: hub.hubRel ?? hub.expectedHub, status: 'unchanged', links: [], skipped: { machineLogs: 0, alreadyLinked: 0, excluded: 0, hubNote: 0 },
    };
    const tree = files.filter((rel) => rel.startsWith(`${hub.directory}/`)
      && !hubs.some((other) => other !== hub && other.directory.startsWith(`${hub.directory}/`) && rel.startsWith(`${other.directory}/`)));
    const candidates = [];
    for (const rel of tree) {
      if (rel === hub.hubRel) result.skipped.hubNote += 1;
      else if (isMachineLog(rel)) result.skipped.machineLogs += 1;
      else if (isExcluded(rel)) result.skipped.excluded += 1;
      else if (inbound.has(rel)) result.skipped.alreadyLinked += 1;
      else candidates.push(rel);
    }
    if (!hub.hubRel) {
      result.status = candidates.length > 0 ? 'missing-hub' : 'unchanged';
      result.links = candidates.sort(compare);
      planned.push(result);
      continue;
    }
    try {
      assertInside(root, join(root, hub.hubRel));
      const raw = readFileSync(join(root, hub.hubRel), 'utf8').replace(/^\uFEFF/, '');
      const crlf = (raw.match(/\r\n/g) ?? []).length;
      const lf = (raw.match(/(?<!\r)\n/g) ?? []).length;
      const cr = (raw.match(/\r(?!\n)/g) ?? []).length;
      if ([crlf, lf, cr].filter(Boolean).length > 1) {
        throw new Error(`refusing a note with mixed line endings (${crlf} CRLF, ${lf} LF, ${cr} CR): rewriting it would change every line; make the endings uniform first`);
      }
      const before = readText(join(root, hub.hubRel));
      const section = candidates.length > 0 ? renderSection(candidates, hub.directory) : null;
      if (section) assertNoSecrets(section);
      const outside = before.replace(blockPattern, '');
      if (/^#{1,6}[ \t]+Working files[ \t]*$/im.test(outside)) {
        throw new Error('refusing a note that already has its own "Working files" heading outside the markers: rename it or move it inside the markers, so the heading is not duplicated');
      }
      const after = applySection(before, section);
      result.links = candidates.sort(compare).map((rel) => ({ rel, link: formatLink(rel) }));
      result.hadSection = blocks(before).matches.length > 0;
      if (after !== before) {
        try { assertNoSecrets(after); } catch { throw new Error('refusing a note whose new text would contain something that looks like a secret'); }
        result.status = candidates.length === 0 ? 'remove' : result.hadSection ? 'update' : 'add';
        result.before = before;
        result.after = after;
      }
    } catch (error) {
      result.status = 'error';
      result.error = error.message;
      result.links = [];
    }
    planned.push(result);
  }

  const active = planned.filter((hub) => ['add', 'update', 'remove'].includes(hub.status));
  const refusedLinks = [...refused, ...skippedLinks.filter((path) => /^(tickets|workstreams)\//i.test(path)).map((path) => ({ path, reason: 'link (never followed)' }))];
  return {
    vault: root,
    hubs: planned,
    refused: refusedLinks.filter((item, index) => refusedLinks.findIndex((other) => other.path === item.path) === index),
    totals: {
      hubs: planned.length,
      hubsToChange: active.length,
      linksListed: active.reduce((sum, hub) => sum + hub.links.length, 0),
      missingHubs: planned.filter((hub) => hub.status === 'missing-hub').length,
      errors: planned.filter((hub) => hub.status === 'error').length,
      alreadyLinked: planned.reduce((sum, hub) => sum + hub.skipped.alreadyLinked, 0),
      machineLogs: planned.reduce((sum, hub) => sum + hub.skipped.machineLogs, 0),
      excluded: planned.reduce((sum, hub) => sum + hub.skipped.excluded, 0),
      excludePrefixes: prefixes,
    },
  };
}

/** Writes a plan from planLinkRaw: hub notes only, one log entry, index refreshed. Refuses a hub changed since the plan. */
export function applyLinkRaw(plan, now = new Date()) {
  const root = plan.vault;
  const changing = plan.hubs.filter((hub) => ['add', 'update', 'remove'].includes(hub.status));
  if (changing.length === 0) return { written: 0, index: null };
  const edits = changing.map((hub) => {
    const path = join(root, hub.hub);
    assertInside(root, path);
    if (readText(path) !== hub.before) throw new Error(`${hub.hub} changed since the plan was made; run the command again.`);
    return { path, rel: hub.hub, text: hub.after };
  });
  const message = `note | link-raw: working-file links in ${changing.length} hub note(s), ${plan.totals.linksListed} link(s) listed`;
  const { index } = commitBrainEdits(root, edits, message, now);
  return { written: changing.length, index };
}

/** Plain-text report of a plan. */
export function formatPlan(plan, { write = false } = {}) {
  const lines = [write ? 'Writing working-file links' : 'DRY RUN: nothing is written. Add --write to apply.', BACKUP_NOTE, `Vault: ${plan.vault}`, ''];
  for (const hub of plan.hubs) {
    if (hub.status === 'unchanged' && hub.links.length === 0) continue;
    if (hub.status === 'missing-hub') {
      lines.push(`${hub.hub}: NO HUB NOTE (expected this file); ${hub.links.length} raw file(s) left alone`);
      continue;
    }
    if (hub.status === 'error') { lines.push(`${hub.hub}: REFUSED (${hub.error})`); continue; }
    if (hub.status === 'unchanged') { lines.push(`${hub.hub}: up to date (${hub.links.length} link(s))`); continue; }
    const verb = { add: 'adds', update: 'refreshes', remove: 'removes' }[hub.status];
    lines.push(`${hub.hub}: ${verb} the Working files section, ${hub.links.length} link(s)`);
    for (const { link } of hub.links) lines.push(`    ${link}`);
  }
  for (const item of plan.refused) lines.push(`Skipped ${item.path}: ${item.reason}`);
  const { totals } = plan;
  lines.push('', `Summary: ${totals.hubs} hub folder(s), ${totals.hubsToChange} to change, ${totals.linksListed} link(s) listed, ${totals.alreadyLinked} file(s) already linked, ${totals.machineLogs} machine log(s) skipped, ${totals.excluded} file(s) excluded by ignore filters${totals.excludePrefixes.length ? ` (${totals.excludePrefixes.join(', ')})` : ''}, ${totals.missingHubs} folder(s) without a hub note, ${totals.errors} refused.`);
  return `${lines.join('\n')}\n`;
}
