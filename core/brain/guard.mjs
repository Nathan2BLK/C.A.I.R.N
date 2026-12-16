// `cairn brain guard`: a git pre-commit hook in a brain repository that stops a secret before it is
// committed (a secret pushed once stays in the history). It reads only the staged files, from the index
// (what is committed, not what is on disk), with two git calls in all, so a commit stays fast.
// Lint findings on staged notes warn, or block when the hook was installed with --strict.
//
// The hook is a POSIX sh script, the form Git runs on every platform (Git for Windows runs it with its
// own sh). It calls the Node that runs this install and the Cairn CLI by absolute paths with forward
// slashes, like the Claude Code adapter's `cairnLauncher`: a bare `cairn` would not start from Git Bash
// on Windows. An existing hook that is not Cairn's is kept: it is moved aside and run first, and
// uninstall puts it back.
import {
  chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { conformance, lintNoteText } from './lint.mjs';
import { isRiskyFile } from './sync.mjs';
import { loadVaultZones } from './templates/zones.mjs';
import { isListedNotePath } from './vault.mjs';
import { git as safeGit } from '../security/git.mjs';
import { scanText } from '../security/scan.mjs';

export const GUARD_MARKER = '# cairn-brain-guard v1';
export const CHAINED_HOOK = 'pre-commit.before-cairn';
const HOOK = 'pre-commit';
const MAX_SCANNED_BYTES = 5 * 1024 * 1024;
const CLI_FILE = fileURLToPath(new URL('../../cli/bin/cairn.mjs', import.meta.url));
const slashes = (path) => path.replaceAll('\\', '/');
// A path a shell could expand or that would break the quoting is refused rather than half-quoted.
const UNSAFE = /["$`\\\n\r]/;

// The person's own repository, read only (rev-parse, the staged list, staged blobs): absolute git, no
// pager or prompt. The hooks folder is left alone (hooks: true): the guard asks git where hooks live.
function git(cwd, args, { input } = {}) {
  return safeGit(cwd, args, {
    input, encoding: input === undefined ? 'utf8' : 'buffer', maxBuffer: 256 * 1024 * 1024, hooks: true, check: false,
  });
}

/** The repository that holds the vault: its top folder, hooks folder, and where the vault sits in it. */
export function guardRepository(vault) {
  if (!existsSync(resolve(vault))) throw new Error(`No such folder: ${vault}`);
  // Real long paths on both sides: on Windows a temp or profile folder can be given in its 8.3 short form
  // (C:\Users\RUNNER~1\...) while git reports the long one, and relative() between them would be wrong.
  const real = (path) => (existsSync(path) ? realpathSync.native(path) : path);
  const root = real(resolve(vault));
  // Inside a hook Git may export GIT_DIR relative to the repository top, where the hook runs.
  const cwd = process.env.GIT_DIR ? process.cwd() : root;
  let top;
  try {
    top = git(cwd, ['rev-parse', '--show-toplevel']).trim();
  } catch {
    throw new Error(`${vault} is not in a git repository: the guard is a git hook (run git init there first).`);
  }
  const hooks = real(resolve(cwd, git(cwd, ['rev-parse', '--git-path', 'hooks']).trim()));
  top = real(resolve(top));
  const inside = slashes(relative(top, root)) || '.';
  return { top, hooks, hook: join(hooks, HOOK), chained: join(hooks, CHAINED_HOOK), vault: inside };
}

/** The sh text of the hook. Paths are absolute with forward slashes; `vault` is relative to the repository top. */
export function hookScript({ node = process.execPath, cli = CLI_FILE, vault = '.', strict = false } = {}) {
  const [nodePath, cliPath] = [slashes(node), slashes(cli)];
  for (const path of [nodePath, cliPath, vault]) {
    if (UNSAFE.test(slashes(path))) throw new Error(`Cannot write a safe hook: the path ${path} holds a quote, $, backtick or line break. Move Cairn or the brain to a plain path.`);
  }
  return [
    '#!/bin/sh',
    `${GUARD_MARKER}: installed by \`cairn brain guard install\`; remove it with \`cairn brain guard uninstall\`.`,
    '# Blocks a commit that stages a secret; reports lint findings on staged notes.',
    `cairn_node="${nodePath}"`,
    `cairn_cli="${cliPath}"`,
    'hook_dir=$(dirname "$0")',
    `chained="$hook_dir/${CHAINED_HOOK}"`,
    'if [ -x "$chained" ]; then',
    '  "$chained" "$@" || exit $?',
    'elif [ -f "$chained" ]; then',
    '  sh "$chained" "$@" || exit $?',
    'fi',
    'if [ ! -f "$cairn_cli" ] || [ ! -f "$cairn_node" ]; then',
    '  echo "cairn brain guard: Cairn is not at $cairn_cli any more. Run cairn brain guard install again (or commit with --no-verify to skip the check once)." >&2',
    '  exit 1',
    'fi',
    `exec "$cairn_node" "$cairn_cli" brain guard run --vault "${slashes(vault)}"${strict ? ' --strict' : ''}`,
    '',
  ].join('\n');
}

function readHook(path) {
  try {
    if (!lstatSync(path).isFile()) return { exists: true, ours: false, text: null };
  } catch {
    return { exists: false, ours: false, text: null };
  }
  const text = readFileSync(path, 'utf8');
  return { exists: true, ours: text.includes(GUARD_MARKER), text };
}

function described(text) {
  const strict = / --strict\s*$/m.test(text ?? '');
  const node = text?.match(/^cairn_node="(.*)"$/m)?.[1] ?? null;
  const cli = text?.match(/^cairn_cli="(.*)"$/m)?.[1] ?? null;
  return { strict, node, cli };
}

/** What is installed in the repository holding `vault`. Read-only. */
export function guardStatus(vault) {
  const repo = guardRepository(vault);
  const hook = readHook(repo.hook);
  const chained = existsSync(repo.chained);
  const info = hook.ours ? described(hook.text) : { strict: false, node: null, cli: null };
  return {
    schemaVersion: 1,
    installed: hook.ours,
    foreignHook: hook.exists && !hook.ours,
    chained,
    strict: info.strict,
    hook: slashes(relative(repo.top, repo.hook)) || HOOK,
    launcher: hook.ours ? { node: info.node, cli: info.cli, found: Boolean(info.node && info.cli && existsSync(info.node) && existsSync(info.cli)) } : null,
  };
}

/**
 * Install (or refresh) the hook. An existing hook that is not Cairn's is moved to `pre-commit.before-cairn`
 * and run first; with `chain: false` it is left alone and install refuses.
 */
export function installGuard(vault, { strict = false, chain = true, node, cli } = {}) {
  const repo = guardRepository(vault);
  const hook = readHook(repo.hook);
  // Built first: an unsafe path refuses before anything is moved.
  const script = hookScript({ node, cli, vault: repo.vault, strict });
  const actions = [];
  if (hook.exists && !hook.ours) {
    if (hook.text === null) throw new Error(`${repo.hook} is not a regular file (a link or folder): Cairn leaves it alone. Remove it or install the guard by hand.`);
    if (!chain) throw new Error(`A pre-commit hook that is not Cairn's is already installed (${slashes(relative(repo.top, repo.hook))}). Nothing changed. Run again without --no-chain to keep it and run it before the guard.`);
    if (existsSync(repo.chained)) throw new Error(`Both a foreign pre-commit hook and ${CHAINED_HOOK} exist: Cairn will not overwrite either. Merge them by hand, then run install again.`);
    renameSync(repo.hook, repo.chained);
    actions.push(`kept your existing hook as ${CHAINED_HOOK}; it runs first`);
  }
  mkdirSync(repo.hooks, { recursive: true });
  writeFileSync(repo.hook, script);
  try {
    chmodSync(repo.hook, 0o755);
  } catch {
    // Windows has no execute bit; Git for Windows runs the hook anyway.
  }
  actions.push(`${hook.ours ? 'refreshed' : 'installed'} ${slashes(relative(repo.top, repo.hook))}${strict ? ' (strict: lint findings block too)' : ''}`);
  return { ...guardStatus(vault), actions };
}

/** Remove Cairn's hook and put back the hook it chained. A hook that is not Cairn's is never removed. */
export function uninstallGuard(vault) {
  const repo = guardRepository(vault);
  const hook = readHook(repo.hook);
  const actions = [];
  if (hook.exists && !hook.ours) throw new Error(`The pre-commit hook is not Cairn's: left as it is (${slashes(relative(repo.top, repo.hook))}).`);
  if (hook.ours) {
    rmSync(repo.hook);
    actions.push('removed the guard');
  }
  if (existsSync(repo.chained)) {
    renameSync(repo.chained, repo.hook);
    actions.push(`restored your earlier hook from ${CHAINED_HOOK}`);
  }
  if (!actions.length) actions.push('nothing to remove: the guard was not installed');
  return { ...guardStatus(vault), actions };
}

function stagedFiles(cwd) {
  const raw = git(cwd, ['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR', '--no-renames']);
  return raw.split('\0').filter(Boolean);
}

/** Staged blobs, read in one `git cat-file --batch` call. */
function stagedContents(cwd, files) {
  if (!files.length) return new Map();
  const output = git(cwd, ['cat-file', '--batch'], { input: files.map((file) => `:${file}\n`).join('') });
  const contents = new Map();
  let offset = 0;
  for (const file of files) {
    const end = output.indexOf(0x0a, offset);
    const header = output.subarray(offset, end).toString('utf8');
    offset = end + 1;
    const size = Number(header.split(' ')[2]);
    if (/ missing$/.test(header) || !Number.isFinite(size)) continue;
    contents.set(file, output.subarray(offset, offset + size));
    offset += size + 1;
  }
  return contents;
}

/**
 * The check the hook runs: secrets and key files in the staged files block; lint findings on staged notes
 * of the vault warn (block with `strict`). Lines are named by number and category, never repeated.
 */
export function runGuard(vault, { strict = false, cwd } = {}) {
  const repo = guardRepository(vault);
  // Inside a hook Git may point GIT_DIR and GIT_INDEX_FILE at the commit being made (`git commit -a`
  // uses a temporary index): they are kept, and git runs from the repository top they are relative to.
  const where = cwd ?? (process.env.GIT_DIR ? process.cwd() : repo.top);
  const files = stagedFiles(where);
  const contents = stagedContents(where, files);
  const secrets = [];
  const lint = [];
  const skipped = [];
  const zones = loadVaultZones(resolve(repo.top, repo.vault));
  const tolerant = conformance(resolve(repo.top, repo.vault)) === 'tolerant';
  const prefix = repo.vault === '.' ? '' : `${repo.vault}/`;
  for (const file of files) {
    if (isRiskyFile(file)) {
      secrets.push({ file, rule: 'risky-file', message: `${file} is a key, password or .env file: keep it out of the brain (add it to .gitignore)` });
      continue;
    }
    const bytes = contents.get(file);
    if (!bytes) {
      skipped.push({ file, reason: 'not in the index (a submodule or a link)' });
      continue;
    }
    if (bytes.length > MAX_SCANNED_BYTES) {
      skipped.push({ file, reason: 'larger than 5 MB' });
      continue;
    }
    if (bytes.includes(0)) {
      skipped.push({ file, reason: 'binary' });
      continue;
    }
    const text = bytes.toString('utf8');
    for (const { line, category } of scanText(text)) {
      secrets.push({ file, line, rule: 'secret', message: `${file}:${line} looks like a ${category}` });
    }
    if (!file.startsWith(prefix) || isAbsolute(file)) continue;
    const inVault = file.slice(prefix.length);
    if (!isListedNotePath(inVault)) continue;
    for (const finding of lintNoteText(inVault, text, zones, { tolerant }) ?? []) if (finding.code !== 'LEGACY_NOTE') lint.push({ ...finding, file });
  }
  const blocked = secrets.length > 0 || (strict && lint.length > 0);
  return { schemaVersion: 1, staged: files.length, strict, secrets, lint, skipped, blocked };
}
