#!/usr/bin/env node
// Rebuilds the public history of Cairn in a new repository: one commit per released version, made
// from a cleaned snapshot of that version and dated with its release date, then one commit with
// today's public cut. The private repository is never changed.
//
//   node scripts/rebuild-public-history.mjs --out <dir> [--final-message <text>] [--dry-run]
//
// Inputs:
//   scripts/public-history.json        versions, their snapshot commits and dates, the author,
//                                       neutral text replacements and files added to every snapshot
//   packs/<org pack>/cut-rewrites.json paths to drop, organisation-specific replacements and extra words
//                                       the snapshots are checked for (`checkTerms`); it lives
//                                       in the organisation pack so this repository names no organisation
// Every snapshot must pass the leak guard with the organisation terms and the secret scan, or nothing
// is committed for it and the script stops with the findings. --dry-run cleans and checks every snapshot, writes nothing.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectTerms, globMatch, scanLeaks } from '../core/spec/leak-guard.mjs';
import { scanText } from '../core/security/scan.mjs';
import { ORG_PACKS } from '../core/spec/layers.mjs';
import { exportPublicCut, publicCutPlan } from './public-cut.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HISTORY_FILE = join(ROOT, 'scripts', 'public-history.json');
// Built output is not cleaned (it is regenerated from the sources at each release).
const ALWAYS_DROP = ['docs-site/dist/**'];
const TEXT = /\.(md|mdx|mjs|js|cjs|json|jsonl|yml|yaml|txt|css|html|astro|vue|ps1|sh|svg|toml|ts)$|(^|\/)(CODEOWNERS|LICENSE|NOTICE|\.gitignore|\.gitattributes|pre-push)$/i;

const toPosix = (path) => path.split(sep).join('/');
const git = (args, options = {}) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...options });

function listFiles(dir) {
  const out = [];
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const path = join(current, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) out.push(toPosix(relative(dir, path)));
    }
  };
  visit(dir);
  return out.sort();
}

/** The cleaning rules: neutral ones from scripts/public-history.json, organisation ones from each org pack. */
export function loadRules({ root = ROOT, orgPacks = ORG_PACKS } = {}) {
  const history = JSON.parse(readFileSync(join(root, 'scripts', 'public-history.json'), 'utf8'));
  const dropPaths = [...ALWAYS_DROP, ...(history.dropPaths ?? []), ...orgPacks.map((id) => `packs/${id}/**`)];
  const checkTerms = [];
  const replace = [...(history.replace ?? [])];
  for (const id of orgPacks) {
    const file = join(root, 'packs', id, 'cut-rewrites.json');
    if (!existsSync(file)) continue;
    const rules = JSON.parse(readFileSync(file, 'utf8'));
    dropPaths.push(...(rules.dropPaths ?? []));
    replace.push(...(rules.replace ?? []));
    checkTerms.push(...(rules.checkTerms ?? []));
  }
  // Snapshots are also checked for the organisation's extra words (cut-rewrites.json `checkTerms`).
  const terms = [...new Set([...collectTerms({ packsRoot: join(root, 'packs'), orgPacks }).terms.map(({ term }) => term), ...checkTerms.map((term) => term.toLowerCase())])];
  return { history, dropPaths, replace, terms };
}

/** Cleans an extracted snapshot in place. Returns the leak-guard findings left (empty when clean). */
export function cleanSnapshot(dir, { dropPaths, replace, terms, add = [], root = ROOT }) {
  for (const path of listFiles(dir)) {
    if (dropPaths.some((pattern) => pattern === path || globMatch(pattern, path))) { rmSync(join(dir, path)); continue; }
    if (!TEXT.test(path)) continue;
    const file = join(dir, path);
    const before = readFileSync(file, 'utf8');
    if (before.includes('\u0000')) continue;
    let after = before;
    for (const [from, to] of replace) after = after.split(from).join(to);
    if (after !== before) writeFileSync(file, after);
  }
  for (const name of add) cpSync(join(root, name), join(dir, name));
  const files = listFiles(dir);
  return scanLeaks({ root: dir, files, terms, allowlist: [], orgPacks: [] }).findings;
}

// Old test files held obviously fake tokens (an alphabet run, e.g. ghp_abcdefghijklmnopqrstuvwxyz...);
// current tests build them at run time. Those lines are accepted; any other secret-like line fails.
const FAKE = /abcdefghijklmnopqrstuvwxyz|ABCDEFGHIJKLMNOPQRSTUVWXYZ/;
export function fakeAwareSecretScan(dir) {
  const found = [];
  for (const file of listFiles(dir)) {
    const bytes = readFileSync(join(dir, file));
    if (bytes.includes(0) || bytes.length > 5 * 1024 * 1024) continue;
    const lines = bytes.toString('utf8').split(/\r?\n/);
    for (const item of scanText(bytes.toString('utf8'))) if (!FAKE.test(lines[item.line - 1])) found.push({ file, ...item });
  }
  return found;
}

// Extracts a commit's tree with git alone (a throwaway index), so no `tar` is needed: the MSYS tar of
// Git Bash reads a Windows path like C:\\... as a remote host.
function extract(commit, dir) {
  const index = join(dir, '.extract-index');
  const env = { ...process.env, GIT_INDEX_FILE: index };
  try {
    git(['read-tree', commit], { cwd: ROOT, env });
    git(['checkout-index', '-a', '-f', `--prefix=${toPosix(dir)}/`], { cwd: ROOT, env });
  } finally {
    rmSync(index, { force: true });
  }
}

function replaceWorktree(repo, snapshot) {
  for (const entry of readdirSync(repo)) if (entry !== '.git') rmSync(join(repo, entry), { recursive: true, force: true });
  for (const path of listFiles(snapshot)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    cpSync(join(snapshot, path), join(repo, path));
  }
}

function commitAll(repo, { message, date, author }) {
  const [, name, email] = /^(.*) <(.*)>$/.exec(author);
  const env = {
    ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email,
    GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date,
  };
  git(['add', '-A'], { cwd: repo });
  git(['-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', message], { cwd: repo, env });
  return env;
}

function main(argv) {
  const at = argv.indexOf('--out');
  const dryRun = argv.includes('--dry-run');
  if (at < 0 && !dryRun) {
    console.error('Usage: node scripts/rebuild-public-history.mjs --out <dir> [--final-message <text>] [--dry-run]');
    return 1;
  }
  const rules = loadRules();
  const { history } = rules;
  const out = at < 0 ? null : resolve(argv[at + 1]);
  if (out && existsSync(out) && readdirSync(out).length > 0) { console.error(`${out} is not empty.`); return 1; }
  if (out) { mkdirSync(out, { recursive: true }); git(['init', '-q', '-b', 'main'], { cwd: out }); }

  let failed = false;
  for (const { version, date, commit } of history.versions) {
    const snapshot = mkdtempSync(join(tmpdir(), `cairn-snapshot-${version}-`));
    try {
      extract(commit, snapshot);
      const findings = cleanSnapshot(snapshot, { ...rules, add: history.add ?? [] });
      if (findings.length) {
        failed = true;
        console.log(`FAIL  ${version} (${commit}): ${findings.length} leak finding(s)`);
        for (const item of findings.slice(0, 20)) console.log(`      ${item.path}:${item.line} ${item.term}  ${item.excerpt}`);
        break;
      }
      const secrets = fakeAwareSecretScan(snapshot);
      if (secrets.length) {
        failed = true;
        console.log(`FAIL  ${version} (${commit}): ${secrets.length} secret-like line(s)`);
        for (const item of secrets.slice(0, 20)) console.log(`      ${item.file}:${item.line} ${item.category}`);
        break;
      }
      console.log(`ok    ${version} (${commit}, ${date}): ${listFiles(snapshot).length} file(s), leak guard and secret scan clean`);
      if (!out) continue;
      replaceWorktree(out, snapshot);
      const when = `${date}T12:00:00Z`;
      const env = commitAll(out, {
        message: `Cairn ${version}\n\nRebuilt from the private development repository: the cleaned snapshot of release ${version} (${date}).\nSee "History of this repository" in README.md.`,
        date: when, author: history.author,
      });
      git(['tag', '-a', `v${version}`, '-m', `Cairn ${version}`], { cwd: out, env });
    } finally {
      rmSync(snapshot, { recursive: true, force: true });
    }
  }
  if (failed) return 1;

  // Today's state: the public cut of this checkout, checked like every snapshot.
  const plan = publicCutPlan(ROOT);
  const current = mkdtempSync(join(tmpdir(), 'cairn-snapshot-current-'));
  try {
    exportPublicCut(join(current, 'tree'), { plan });
    const files = listFiles(join(current, 'tree'));
    const findings = scanLeaks({ root: join(current, 'tree'), files, terms: rules.terms, allowlist: [], orgPacks: [] }).findings;
    if (findings.length) {
      console.log(`FAIL  current public cut: ${findings.length} leak finding(s)`);
      for (const item of findings.slice(0, 20)) console.log(`      ${item.path}:${item.line} ${item.term}`);
      return 1;
    }
    console.log(`ok    current public cut: ${files.length} file(s), leak guard clean`);
    if (out) {
      replaceWorktree(out, join(current, 'tree'));
      const at2 = argv.indexOf('--final-message');
      const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
      commitAll(out, {
        message: at2 >= 0 ? argv[at2 + 1] : `Cairn ${version} and later work: first public release\n\nThe public cut of the development repository (organisation packs removed).`,
        date: new Date().toISOString(), author: history.author,
      });
      console.log(`Public history written to ${out}: ${history.versions.length + 1} commit(s). Review it, then push it to the public repository.`);
    }
  } finally {
    rmSync(current, { recursive: true, force: true });
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
