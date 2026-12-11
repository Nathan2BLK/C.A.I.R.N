// Brains fetched from a git repository (`cairn brain add <id> --git <url> [--ref R]`, and the hub's
// "From a git repository"): cloned into the Cairn home (<home>/brains/<id>), pinned at the commit that
// was read, never pushed, never edited by Cairn. The same fetch as `cairn pack add`: https only, no
// password in the address (git and its credential manager sign in), no hooks, links or submodules.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { cairnHome } from '../install/state.mjs';
import { fetchGitPack, gitEnv, parsePackSource } from '../pack-source/add.mjs';
import { safeHomePath } from '../security/home-path.mjs';

const defaultGit = (args, options = {}) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: gitEnv(), timeout: 300_000, ...options });

/** The https address of a brain repository, or a thrown "Refused: ..." that says why not. */
export function parseBrainRepo(text) {
  if (typeof text !== 'string' || !/^([a-z][a-z0-9+.-]*:\/\/|git@)/i.test(text.trim())) {
    throw new Error('Refused: --git needs a repository address over https (https://host/owner/repository).');
  }
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/@\s]+@/i.test(text.trim())) {
    throw new Error('Refused: the repository address holds credentials. Give it without them; git signs in with your credential manager.');
  }
  try {
    return parsePackSource(text.trim()).url;
  } catch (error) {
    throw new Error(String(error.message).replace(/a pack is added over https/, 'a brain is cloned over https').replace(/the pack source/g, 'the repository address').replace(/pack add/, 'brain add --git'));
  }
}

/** Where Cairn keeps the clone of a git brain: <home>/brains/<id>, a real folder inside the Cairn home. */
export function managedBrainPath(id, { home = cairnHome() } = {}) {
  return safeHomePath(home, join('brains', id));
}

/**
 * Clone `url` at `ref` (default branch when absent) into <home>/brains/<id>. Refuses when that folder
 * exists (an earlier clone: use `cairn brain brains update`). Returns { path, commit }.
 */
export function cloneBrain({ id, url, ref, home = cairnHome(), git = defaultGit }) {
  const target = managedBrainPath(id, { home });
  if (existsSync(target)) throw new Error(`Refused: ${target} already exists. Update that clone with \`cairn brain brains update ${id}\`, or remove the brain first.`);
  mkdirSync(join(home, 'brains'), { recursive: true });
  const work = `${target}.cloning-${process.pid}`;
  rmSync(work, { recursive: true, force: true });
  try {
    const { commit } = fetchGitPack({ url, ref, target: work, git, what: 'brain' });
    renameSync(work, target);
    return { path: target, commit };
  } catch (error) {
    rmSync(work, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Move a Cairn-managed clone to the newest commit of `ref` (or its pinned ref, or the default branch).
 * Refuses when files were changed in it: Cairn never edits a cloned brain, so a change there is someone
 * else's and is not overwritten. Returns { commit, previous, changed }.
 */
export function updateBrainClone({ brain, ref, git = defaultGit }) {
  if (!brain.managed || !brain.repo || !brain.path) {
    throw new Error(`Brain ${brain.id} was not cloned by Cairn: update its folder with git yourself.`);
  }
  if (!existsSync(brain.path)) throw new Error(`Brain ${brain.id} is not on this machine any more: remove it and add it again with --git.`);
  const safe = ['-c', 'core.symlinks=false', '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.ext.allow=never', '-c', 'core.fsmonitor=false'];
  const status = git([...safe, '-C', brain.path, 'status', '--porcelain']).trim();
  if (status) throw new Error(`Refused: files were changed in the clone of ${brain.id}; Cairn does not overwrite them. Put them back (git -C <folder> checkout .) or remove the brain and add it again.`);
  const previous = git([...safe, '-C', brain.path, 'rev-parse', 'HEAD']).trim();
  const wanted = ref ?? brain.ref;
  const { commit } = fetchGitPack({ url: brain.repo, ref: wanted, target: brain.path, git, what: 'brain' });
  return { commit, previous, changed: commit !== previous, ref: wanted };
}
