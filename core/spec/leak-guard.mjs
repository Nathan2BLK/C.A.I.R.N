// Leak guard (docs/SPEC.md, "Leak guard"): organisation-specific terms must stay inside their
// organisation pack, so the public edition is "delete packs/<org pack>". This file names no
// organisation: terms come from the org packs (their id and pack.json `identity.terms`).
// Matching is a case-insensitive substring search; exceptions live in leak-allowlist.json.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findSecretCategory } from '../brain/secrets.mjs';
import { ORG_PACKS } from './layers.mjs';
import { git as safeGit } from '../security/git.mjs';
import { parseJson } from '../fs/json.mjs';

export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const ALLOWLIST_FILE = 'leak-allowlist.json';
export const ALLOWLIST_SCHEMA = 'cairn.leak-allowlist/1';
export const CUTS = Object.freeze(['rewrite', 'delete']);
export const AREAS = Object.freeze(['core-code', 'generic-pack', 'generic-docs', 'tests']);
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MIN_TERM = 3;
const MAX_EXCERPT = 160;

const toPosix = (path) => path.split(sep).join('/');

/**
 * The terms to look for: each org pack id plus its pack.json `identity.terms`, lowercased.
 * Org packs whose folder or manifest is missing are reported in `notes`.
 * @returns {{terms: Array<{term: string, pack: string|null, source: 'id'|'identity'|'extra'}>, notes: string[]}}
 */
export function collectTerms({ packsRoot = join(REPO_ROOT, 'packs'), orgPacks = ORG_PACKS, extra = [], env = process.env } = {}) {
  const terms = new Map();
  const notes = [];
  const add = (raw, pack, source) => {
    const term = String(raw).trim().toLowerCase();
    if (term.length < MIN_TERM) { notes.push(`Term ${JSON.stringify(raw)} from ${pack ?? 'extra'} is shorter than ${MIN_TERM} characters; ignored.`); return; }
    if (!terms.has(term)) terms.set(term, { term, pack, source });
  };
  for (const pack of orgPacks) {
    add(pack, pack, 'id');
    const path = join(packsRoot, pack, 'pack.json');
    if (!existsSync(path)) { notes.push(`Org pack ${pack} has no pack.json here; only its id is a term.`); continue; }
    try {
      const identity = parseJson(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')).identity;
      if (identity === undefined) notes.push(`Org pack ${pack} declares no identity.terms; only its id is a term.`);
      else if (!Array.isArray(identity?.terms)) notes.push(`Org pack ${pack} identity.terms is not an array; only its id is a term.`);
      else for (const term of identity.terms) add(term, pack, 'identity');
    } catch (error) {
      notes.push(`Org pack ${pack} pack.json is unreadable (${error.message}); only its id is a term.`);
    }
  }
  for (const term of extra) add(term, null, 'extra');
  const fromEnv = envLeakTerms(env);
  notes.push(...fromEnv.notes);
  for (const term of fromEnv.terms) add(term, null, 'env');
  return { terms: [...terms.values()].sort((a, b) => a.term.localeCompare(b.term)), notes };
}

// An organisation term list that is never stored in the repository: CAIRN_LEAK_TERMS (terms
// separated by commas or new lines) and/or CAIRN_LEAK_TERMS_FILE (a file with one term per line,
// "#" comments), set from a CI secret or locally. Every guard reads it: `cairn lint --leak-guard`,
// `cairn security scan` and `scripts/public-cut.mjs`. These terms are never printed: reports name
// them `CAIRN_LEAK_TERMS #n` and mask them in excerpts.
export const LEAK_TERMS_ENV = 'CAIRN_LEAK_TERMS';
export const LEAK_TERMS_FILE_ENV = 'CAIRN_LEAK_TERMS_FILE';
const splitTerms = (text) => String(text).split(/\r?\n/).map((line) => line.replace(/(^|\s)#.*$/, ''))
  .flatMap((line) => line.split(',')).map((term) => term.trim()).filter(Boolean);

/** The terms of CAIRN_LEAK_TERMS and CAIRN_LEAK_TERMS_FILE, lowercased, with notes (never the terms). */
export function envLeakTerms(env = process.env) {
  const terms = [];
  const notes = [];
  if (typeof env?.[LEAK_TERMS_ENV] === 'string') terms.push(...splitTerms(env[LEAK_TERMS_ENV]));
  const file = env?.[LEAK_TERMS_FILE_ENV];
  if (typeof file === 'string' && file.trim()) {
    try {
      terms.push(...splitTerms(readFileSync(file.trim(), 'utf8').replace(/^\uFEFF/, '')));
    } catch (error) {
      notes.push(`${LEAK_TERMS_FILE_ENV} cannot be read (${error.code ?? error.message}); its terms are not checked.`);
    }
  }
  const kept = [...new Set(terms.map((term) => term.toLowerCase()))];
  const short = kept.filter((term) => term.length < MIN_TERM).length;
  if (short) notes.push(`${short} term(s) of ${LEAK_TERMS_ENV} are shorter than ${MIN_TERM} characters; ignored.`);
  return { terms: kept.filter((term) => term.length >= MIN_TERM), notes };
}

/** How a report shows `term`: as it is, or `CAIRN_LEAK_TERMS #n` for a term from the environment. */
export function termLabel(term, env = process.env) {
  const index = envLeakTerms(env).terms.indexOf(String(term).toLowerCase());
  return index === -1 ? term : `${LEAK_TERMS_ENV} #${index + 1}`;
}

/** `text` with every term from the environment replaced by asterisks (case-insensitive). */
export function maskEnvTerms(text, env = process.env) {
  let out = String(text);
  for (const term of envLeakTerms(env).terms) {
    let at = out.toLowerCase().indexOf(term);
    while (at !== -1) {
      out = `${out.slice(0, at)}${'*'.repeat(term.length)}${out.slice(at + term.length)}`;
      at = out.toLowerCase().indexOf(term, at + term.length);
    }
  }
  return out;
}

// Simple globs only (no regex, no ReDoS): "*" within a segment, "**" across segments.
export function globMatch(pattern, path) {
  const source = pattern.split('**').map((part) => part.split('*').map((text) => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*');
  return new RegExp(`^${source}$`).test(path);
}

/**
 * Validates leak-allowlist.json content. Entries: {path, term, reason, cut, max?}.
 * `path` is a repository path or simple glob, `term` a term or "*", `cut` what the public
 * cut does with the file ("rewrite" or "delete"), `max` the occurrences allowed (all when absent).
 */
export function validateAllowlist(value) {
  const problems = [];
  const problem = (path, message) => problems.push({ path, message });
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, problems: [{ path: '$', message: 'must be an object' }], entries: [] };
  if (value.schema !== ALLOWLIST_SCHEMA) problem('$.schema', `must be "${ALLOWLIST_SCHEMA}"`);
  if (!Array.isArray(value.entries)) return { ok: false, problems: [...problems, { path: '$.entries', message: 'must be an array' }], entries: [] };
  const seen = new Set();
  value.entries.forEach((entry, index) => {
    const at = `$.entries[${index}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { problem(at, 'must be an object'); return; }
    for (const key of Object.keys(entry)) if (!['path', 'term', 'reason', 'cut', 'max'].includes(key)) problem(`${at}.${key}`, 'unknown field');
    if (typeof entry.path !== 'string' || entry.path === '' || entry.path.startsWith('/') || entry.path.includes('\\') || entry.path.split('/').includes('..')) problem(`${at}.path`, 'must be a relative "/" path or simple glob');
    if (typeof entry.term !== 'string' || (entry.term !== '*' && entry.term.trim().length < MIN_TERM)) problem(`${at}.term`, `must be a term (${MIN_TERM}+ characters) or "*"`);
    if (typeof entry.reason !== 'string' || entry.reason.trim().length < 10 || entry.reason.length > 300) problem(`${at}.reason`, 'must explain why, in 10 to 300 characters');
    if (!CUTS.includes(entry.cut)) problem(`${at}.cut`, `must be one of ${CUTS.join(', ')}`);
    if (entry.max !== undefined && (!Number.isInteger(entry.max) || entry.max < 1)) problem(`${at}.max`, 'must be a positive integer');
    const key = `${entry.path}\0${String(entry.term).toLowerCase()}`;
    if (seen.has(key)) problem(at, 'duplicates an earlier entry for the same path and term');
    seen.add(key);
  });
  const entries = problems.length ? [] : value.entries.map((entry) => ({ ...entry, term: entry.term.toLowerCase() }));
  return { ok: problems.length === 0, problems, entries };
}

export function readAllowlist(path = join(REPO_ROOT, ALLOWLIST_FILE)) {
  if (!existsSync(path)) return { exists: false, ok: true, problems: [], entries: [] };
  try {
    return { exists: true, ...validateAllowlist(parseJson(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))) };
  } catch (error) {
    return { exists: true, ok: false, problems: [{ path: '$', message: `not valid JSON: ${error.message}` }], entries: [] };
  }
}

/**
 * Every occurrence of a term in `text`, case-insensitive; an occurrence inside a longer term's
 * occurrence is not counted twice. @returns {Array<{line, column, term}>} 1-based positions
 */
export function findTerms(text, terms) {
  const list = [...new Set(terms.map((term) => (typeof term === 'string' ? term : term.term).toLowerCase()))]
    .sort((a, b) => b.length - a.length);
  const hits = [];
  String(text).split(/\r?\n/).forEach((line, index) => {
    const lower = line.toLowerCase();
    const kept = [];
    for (const term of list) {
      for (let at = lower.indexOf(term); at !== -1; at = lower.indexOf(term, at + 1)) {
        if (!kept.some(([start, end]) => at >= start && at + term.length <= end)) kept.push([at, at + term.length, term]);
      }
    }
    kept.sort((a, b) => a[0] - b[0]).forEach(([start, , term]) => hits.push({ line: index + 1, column: start + 1, term }));
  });
  return hits;
}

/** The area a repository path belongs to (for reporting), or 'org-pack' (never scanned). */
export function areaOf(path, { orgPacks = ORG_PACKS } = {}) {
  const [top, second] = path.split('/');
  if (top === 'packs' && orgPacks.includes(second)) return 'org-pack';
  if (top === 'packs') return 'generic-pack';
  if (top === 'test') return 'tests';
  if (path.endsWith('.md') || top === 'docs' || top === 'vault-template') return 'generic-docs';
  return 'core-code';
}

function excerpt(line, column) {
  const category = findSecretCategory(line);
  if (category) return `[excerpt withheld: the line looks like a ${category}]`;
  const text = line.trim();
  if (text.length <= MAX_EXCERPT) return text;
  const offset = Math.max(0, column - 1 - (line.length - line.trimStart().length) - MAX_EXCERPT / 2);
  return `${offset > 0 ? '...' : ''}${text.slice(offset, offset + MAX_EXCERPT)}...`;
}

/**
 * Files to scan: tracked plus untracked-but-not-ignored files from git; a directory walk when
 * `root` is not a git work tree (said in `source`).
 */
export function listRepoFiles(root = REPO_ROOT) {
  const env = {};
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR']) env[name] = undefined;
  try {
    // Cairn's own source tree: its config is not second-guessed (check: false).
    const output = String(safeGit(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { env, check: false }));
    return { source: 'git', files: [...new Set(output.split('\0').filter(Boolean))].sort() };
  } catch {
    const files = [];
    const visit = (directory) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue;
        const path = join(directory, entry.name);
        if (entry.isDirectory()) visit(path);
        else if (entry.isFile()) files.push(toPosix(relative(root, path)));
      }
    };
    visit(root);
    return { source: 'walk (not a git work tree)', files: files.sort() };
  }
}

/**
 * Scans `files` (repository-relative "/" paths below `root`) for `terms`.
 * Org pack files are excluded by design; the allowlist file is excluded because it must name
 * terms. Everything not scanned is listed in `excluded` or `skipped`.
 * @returns {{terms: string[], scanned: number, findings: Array<{path, area, line, column, term, excerpt}>,
 *            allowed: Array<object>, stale: Array<{entry, reason}>, skipped: Array<{path, reason}>,
 *            excluded: Array<{path, reason, files?}>, byArea: Record<string, number>,
 *            cut: {rewrite: string[], delete: string[]}}}
 */
export function scanLeaks({ root = REPO_ROOT, files, terms, allowlist = [], orgPacks = ORG_PACKS }) {
  const list = terms.map((term) => (typeof term === 'string' ? term : term.term).toLowerCase());
  const findings = [];
  const allowed = [];
  const skipped = [];
  const excludedOrg = new Map();
  const excluded = [];
  const used = new Map(allowlist.map((entry) => [entry, 0]));
  const pathsSeen = new Set();
  let scanned = 0;
  for (const path of files) {
    pathsSeen.add(path);
    const area = areaOf(path, { orgPacks });
    if (area === 'org-pack') {
      const pack = path.split('/')[1];
      excludedOrg.set(pack, (excludedOrg.get(pack) ?? 0) + 1);
      continue;
    }
    if (path === ALLOWLIST_FILE) { excluded.push({ path, reason: 'the allowlist names the terms it allows' }); continue; }
    const full = join(root, path);
    if (!existsSync(full)) { skipped.push({ path, reason: 'tracked but missing on disk' }); continue; }
    if (statSync(full).size > MAX_FILE_BYTES) { skipped.push({ path, reason: `larger than ${MAX_FILE_BYTES} bytes` }); continue; }
    const bytes = readFileSync(full);
    if (bytes.includes(0)) { skipped.push({ path, reason: 'binary' }); continue; }
    scanned += 1;
    // Terms in the path itself count too (a file named after the organisation).
    const pathHits = findTerms(path, list).map((hit) => ({ ...hit, line: 0, column: hit.column, where: 'path' }));
    const lines = bytes.toString('utf8').split(/\r?\n/);
    const hits = [...pathHits, ...findTerms(lines.join('\n'), list)];
    for (const hit of hits) {
      const finding = { path, area, line: hit.line, column: hit.column, term: hit.term, excerpt: hit.line === 0 ? `(file path) ${path}` : excerpt(lines[hit.line - 1], hit.column) };
      const entry = allowlist.find((item) => globMatch(item.path, path) && (item.term === '*' || item.term === hit.term)
        && (item.max === undefined || used.get(item) < item.max));
      if (entry) {
        used.set(entry, used.get(entry) + 1);
        allowed.push({ ...finding, cut: entry.cut, reason: entry.reason });
      } else {
        const capped = allowlist.some((item) => globMatch(item.path, path) && (item.term === '*' || item.term === hit.term));
        findings.push(capped ? { ...finding, overAllowlistMax: true } : finding);
      }
    }
  }
  for (const [pack, count] of excludedOrg) excluded.push({ path: `packs/${pack}/`, reason: 'organisation pack', files: count });
  const stale = allowlist.filter((entry) => used.get(entry) === 0).map((entry) => ({
    entry, reason: [...pathsSeen].some((path) => globMatch(entry.path, path)) ? 'no occurrence left; remove the entry' : 'no such file',
  }));
  const byArea = Object.fromEntries(AREAS.map((area) => [area, findings.filter((item) => item.area === area).length]));
  const cut = {
    rewrite: [...new Set(allowed.filter((item) => item.cut === 'rewrite').map((item) => item.path))].sort(),
    delete: [...new Set(allowed.filter((item) => item.cut === 'delete').map((item) => item.path))].sort(),
  };
  return { terms: list, scanned, findings, allowed, stale, skipped, excluded, byArea, cut };
}

/**
 * The whole guard for a repository: terms from its org packs (plus `extraTerms`), its allowlist,
 * its files. An invalid allowlist allows nothing and is reported in `allowlistProblems`.
 */
export function runLeakGuard({ root = REPO_ROOT, orgPacks = ORG_PACKS, extraTerms = [], allowlistPath, env = process.env } = {}) {
  const { terms, notes } = collectTerms({ packsRoot: join(root, 'packs'), orgPacks, extra: extraTerms, env });
  const allowlist = readAllowlist(allowlistPath ?? join(root, ALLOWLIST_FILE));
  const { files, source } = listRepoFiles(root);
  const report = scanLeaks({ root, files, terms, allowlist: allowlist.ok ? allowlist.entries : [], orgPacks });
  // Terms from CAIRN_LEAK_TERMS stay secret: labelled, and masked in excerpts.
  const hide = (item) => ({ ...item, term: termLabel(item.term, env), ...(item.excerpt ? { excerpt: maskEnvTerms(item.excerpt, env) } : {}) });
  return {
    ...report,
    terms: report.terms.map((term) => termLabel(term, env)),
    findings: report.findings.map(hide),
    allowed: report.allowed.map(hide),
    source,
    notes,
    allowlistProblems: allowlist.problems,
  };
}

/** Plain-text report: summary per area, then each finding, then what was not scanned. */
export function formatLeakReport(report, { limit = 50 } = {}) {
  const lines = [
    `Leak guard: ${report.findings.length} finding(s) in ${report.scanned} scanned file(s); ${report.allowed.length} allowlisted.`,
    `By area: ${Object.entries(report.byArea).map(([area, count]) => `${area} ${count}`).join(', ')}.`,
  ];
  for (const item of report.findings.slice(0, limit)) lines.push(`  ${item.path}:${item.line}:${item.column}  ${item.term}${item.overAllowlistMax ? ' (over allowlist max)' : ''}  ${item.excerpt}`);
  if (report.findings.length > limit) lines.push(`  ... ${report.findings.length - limit} more.`);
  for (const item of report.stale) lines.push(`Stale allowlist entry ${item.entry.path} / ${item.entry.term}: ${item.reason}.`);
  for (const item of report.excluded) lines.push(`Not scanned: ${item.path} (${item.reason}${item.files ? `, ${item.files} file(s)` : ''}).`);
  for (const item of report.skipped) lines.push(`Skipped: ${item.path} (${item.reason}).`);
  for (const note of report.notes ?? []) lines.push(`Note: ${note}`);
  for (const item of report.allowlistProblems ?? []) lines.push(`Allowlist problem ${item.path}: ${item.message}`);
  return lines.join('\n');
}
