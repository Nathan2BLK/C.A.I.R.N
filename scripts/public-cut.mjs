#!/usr/bin/env node
// The public edition of Cairn is this repository minus its organisation packs (docs/SPEC.md,
// "Leak guard"). This script makes that cut and proves it stands on its own.
//
//   node scripts/public-cut.mjs --out <dir>          copy the cut into <dir> (must not exist or be empty)
//   node scripts/public-cut.mjs --out <dir> --check  copy, then run the checks inside the copy
//   node scripts/public-cut.mjs --check              copy into a temporary folder, check, delete it
//
// What is left out: every tracked file under packs/<org pack>/ and every leak-allowlist.json entry
// with `cut: "delete"` (and those entries leave leak-allowlist.json). Checks inside the copy: definition lint with no error, `cairn check --strict`,
// the generated docs and their links (`docs:check`), and the leak guard with the organisation terms
// read before the cut. Exit code 1 when a check fails.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALLOWLIST_FILE, collectTerms, globMatch, readAllowlist, runLeakGuard } from '../core/spec/leak-guard.mjs';
import { ORG_PACKS } from '../core/spec/layers.mjs';
import { parseJson } from '../core/fs/json.mjs';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function gitFiles(root) {
  const env = { ...process.env };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[name];
  return execFileSync('git', ['ls-files', '-z', '--cached'], { cwd: root, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0').filter(Boolean).filter((path) => existsSync(join(root, path))).sort();
}

/** Which tracked files the public edition keeps and which it drops (with the reason). */
export function publicCutPlan(root = ROOT, { orgPacks = ORG_PACKS } = {}) {
  const allowlist = readAllowlist(join(root, ALLOWLIST_FILE));
  const deletes = (allowlist.ok ? allowlist.entries : []).filter(({ cut }) => cut === 'delete').map(({ path }) => path);
  const keep = [];
  const drop = [];
  for (const path of gitFiles(root)) {
    const pack = /^packs\/([^/]+)\//.exec(path)?.[1];
    if (pack && orgPacks.includes(pack)) drop.push({ path, reason: `organisation pack ${pack}` });
    else if (deletes.some((pattern) => pattern === path || globMatch(pattern, path))) drop.push({ path, reason: 'leak-allowlist cut: delete' });
    else keep.push(path);
  }
  return { keep, drop, terms: collectTerms({ packsRoot: join(root, 'packs'), orgPacks }).terms.map(({ term }) => term), allowlistProblems: allowlist.problems ?? [] };
}

/** Copies the kept files into `out`. */
export function exportPublicCut(out, { root = ROOT, plan = publicCutPlan(root) } = {}) {
  if (existsSync(out) && readdirSync(out).length > 0) throw new Error(`${out} is not empty`);
  mkdirSync(out, { recursive: true });
  for (const path of plan.keep) {
    mkdirSync(dirname(join(out, path)), { recursive: true });
    cpSync(join(root, path), join(out, path));
  }
  // The allowlist of the cut keeps only the entries whose files are still there.
  const allowlistPath = join(out, ALLOWLIST_FILE);
  if (existsSync(allowlistPath)) {
    const allowlist = parseJson(readFileSync(allowlistPath, 'utf8'));
    allowlist.entries = (allowlist.entries ?? []).filter(({ cut }) => cut !== 'delete');
    writeFileSync(allowlistPath, `${JSON.stringify(allowlist, null, 2)}\n`);
  }
  return plan;
}

const node = (cwd, args, env = {}) => spawnSync(process.execPath, args, { cwd, encoding: 'utf8', env: { ...process.env, CAIRN_BRAIN: '', ...env } });

/** Runs the checks in an exported cut. Returns [{ name, ok, detail }]. */
export function checkPublicCut(out, { terms = [] } = {}) {
  const results = [];
  const record = (name, ok, detail = '') => results.push({ name, ok, detail: detail.trim().split('\n').slice(-15).join('\n') });
  record('no organisation pack is left', !ORG_PACKS.some((id) => existsSync(join(out, 'packs', id))));
  const lint = node(out, ['cli/bin/cairn.mjs', 'lint']);
  record('cairn lint', lint.status === 0, lint.stdout + lint.stderr);
  const home = mkdtempSync(join(tmpdir(), 'cairn-public-cut-home-'));
  try {
    const check = node(out, ['cli/bin/cairn.mjs', 'check', '--strict', '--home', home]);
    record('cairn check --strict', check.status === 0, check.stdout + check.stderr);
    const packs = node(out, ['cli/bin/cairn.mjs', 'pack', 'list', '--home', home]);
    record('cairn pack list', packs.status === 0, packs.stdout + packs.stderr);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
  const docs = node(out, ['scripts/docs-check.mjs']);
  record('docs:check', docs.status === 0, docs.stdout + docs.stderr);
  const leaks = runLeakGuard({ root: out, orgPacks: [], extraTerms: terms });
  record('leak guard with the organisation terms', leaks.findings.length === 0,
    leaks.findings.slice(0, 10).map(({ path, line, term }) => `${path}:${line} ${term}`).join('\n'));
  return results;
}

function main(argv) {
  const at = argv.indexOf('--out');
  const check = argv.includes('--check');
  if (at < 0 && !check) {
    console.error('Usage: node scripts/public-cut.mjs --out <dir> [--check] | --check');
    return 1;
  }
  const temporary = at < 0;
  const out = temporary ? mkdtempSync(join(tmpdir(), 'cairn-public-cut-')) : resolve(argv[at + 1]);
  try {
    const plan = exportPublicCut(out);
    console.log(`Public cut: ${plan.keep.length} file(s) kept, ${plan.drop.length} dropped, into ${out}.`);
    for (const { path, reason } of plan.drop) console.log(`  dropped ${path} (${reason})`);
    if (!check) return 0;
    const results = checkPublicCut(out, { terms: plan.terms });
    for (const { name, ok, detail } of results) {
      console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}`);
      if (!ok && detail) console.log(detail.replace(/^/gm, '      '));
    }
    return results.every(({ ok }) => ok) ? 0 : 1;
  } finally {
    if (temporary) rmSync(out, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
