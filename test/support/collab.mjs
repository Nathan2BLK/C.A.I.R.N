// A team for the "collab" tests: a brain on a bare remote and one real clone per person.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lintVaultNotes } from '../../core/brain/lint.mjs';
import { applyPull, applyPush, brainGitState, syncSummary } from '../../core/brain/sync.mjs';
import { composeTemplate } from '../../core/brain/templates/compose.mjs';
import { materializeTemplate } from '../../core/brain/templates/materialize.mjs';
import { createBrainNote } from '../../core/brain/write.mjs';

export const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
export const DAY = new Date(2026, 11, 23, 9, 30);
export const GOTCHA = 'Knowledge/Shared gotcha.md';

export const push = (brain, message) => applyPush(brain, { message });
export const read = (brain, file) => readFileSync(join(brain.path, file), 'utf8');
export const write = (brain, title, summary, options = {}, now = DAY) => createBrainNote(brain.path, {
  type: 'gotcha', title, summary, source: ['a test'], privacy: 'orange', classification: 'internal', ...options,
}, now);

const temporary = (name) => mkdtempSync(join(tmpdir(), name));
const remove = (path) => rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });

function clone(remote, sandbox, name) {
  const path = join(sandbox, name);
  execFileSync('git', ['-c', 'core.autocrlf=false', 'clone', '--quiet', remote, path], { stdio: 'ignore' });
  git(path, 'config', 'user.name', name[0].toUpperCase() + name.slice(1));
  git(path, 'config', 'user.email', `${name}@example.invalid`);
  git(path, 'config', 'core.autocrlf', 'false');
  return { id: 'team', kind: 'team', access: 'write', path };
}

// The team's first push, made once and copied for each test.
let seed = null;
function seedRemote() {
  if (seed) return seed;
  const sandbox = temporary('cairn-collab-seed-');
  process.once('exit', () => remove(sandbox));
  const remote = join(sandbox, 'remote.git');
  execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', remote]);
  const first = clone(remote, sandbox, 'first');
  git(first.path, 'checkout', '--quiet', '-B', 'main');
  materializeTemplate(composeTemplate('work'), first.path, { owner: 'the-team', vaultId: 'team-brain' });
  write(first, 'Shared gotcha', 'The first gotcha of the team, that everyone reads and changes.', {}, new Date(2026, 11, 1, 9));
  push(first);
  seed = remote;
  return seed;
}

/** { ana: { id, path, … }, bo: …, sandbox, remote }: every clone up to date. */
export function team(t, names = ['ana', 'bo']) {
  const sandbox = temporary('cairn-collab-');
  t.after(() => remove(sandbox));
  const remote = join(sandbox, 'remote.git');
  cpSync(seedRemote(), remote, { recursive: true });
  return { sandbox, remote, ...Object.fromEntries(names.map((name) => [name, clone(remote, sandbox, name)])) };
}

/** Every file of a brain but git's, the caches and Obsidian's window layout (never shared). */
export function files(root, folder = '') {
  return readdirSync(join(root, folder), { withFileTypes: true }).flatMap((entry) => {
    const path = folder ? `${folder}/${entry.name}` : entry.name;
    if (['.git', '_brain/cache', '.obsidian/workspace.json'].includes(path)) return [];
    return entry.isDirectory() ? files(root, path) : [path];
  }).sort();
}

/** Everyone pulls, then every clone holds the same files and each is a sound brain. */
export function settled(...brains) {
  for (const brain of brains) {
    applyPull(brain);
    assert.equal(syncSummary(brainGitState(brain.path)), 'clean');
  }
  const [first, ...rest] = brains;
  // log.md is a plain list, not a note.
  assert.deepEqual(lintVaultNotes(first.path, { includeRaw: true }).filter((finding) => finding.severity === 'error' && finding.path !== 'log.md'), []);
  for (const file of files(first.path)) assert.doesNotMatch(read(first, file), /^(<{7} |={7}$|>{7} )/m, file);
  for (const brain of rest) {
    assert.equal(git(brain.path, 'rev-parse', 'HEAD'), git(first.path, 'rev-parse', 'HEAD'));
    assert.deepEqual(files(brain.path), files(first.path));
  }
}
