// How the people of a brain work on it: `collaboration` in _brain/config.json, so it travels with the brain.
//   solo     (default, and every brain made before this setting) one person: nothing changes
//   shared   several people: one journal per day and per person, and the background job `brains-share`
//            saves, merges and pushes on every computer where its owner turned that job on
// The brain only says that it is shared. Whether this computer sends it by itself is a choice made here, brain
// by brain (~/.cairn/hub/shared-brains.json). Everyone who writes in a brain can change every file in it, so
// nothing in the brain may widen what leaves this computer unattended: not its mode, not its card, not its
// .gitattributes, not its .gitignore.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { COLLABORATIONS, loadVaultConfig } from './config.mjs';
import { applyPush, brainGitState, parseStatus, pushAllowed, receive } from './sync.mjs';
import { withBrainWriteLock } from './write.mjs';
import { parseJson } from '../fs/json.mjs';
import { withFileLock, writeFileAtomic } from '../fs/atomic.mjs';
import { git as safeGit } from '../security/git.mjs';
import { safeHomePath } from '../security/home-path.mjs';
import { realPathOf, samePlace } from '../security/real-path.mjs';

const configFile = (vault) => join(vault, '_brain', 'config.json');

/** 'solo' or 'shared'; 'solo' for a brain whose config cannot be read. */
export function collaborationOf(vault) {
  try { return loadVaultConfig(vault).collaboration; } catch { return 'solo'; }
}

/** Why this brain cannot be set to shared here, or null. `brain` is a registry entry or the main vault. */
export function sharedRefusal(brain) {
  const allowed = pushAllowed(brain);
  if (!allowed.ok) return allowed.reason;
  if (!brain.path || !existsSync(configFile(brain.path))) return 'this folder has no _brain/config.json: it is not a Cairn brain yet';
  return null;
}

/** Write the setting, every other key of the config kept as it is. Returns false when it already had that value. */
export function setCollaboration(vault, mode) {
  if (!COLLABORATIONS.includes(mode)) throw new Error(`collaboration must be one of ${COLLABORATIONS.join(', ')}.`);
  return withBrainWriteLock(vault, () => {
    const config = parseJson(readFileSync(configFile(vault), 'utf8'));
    if ((config.collaboration ?? 'solo') === mode) return false;
    writeFileAtomic(configFile(vault), `${JSON.stringify({ ...config, collaboration: mode }, null, 2)}\n`);
    return true;
  });
}

/* ---------- The brains this computer shares by itself ---------- */

const sharedFile = (home) => join(home, 'hub', 'shared-brains.json');

// A list that cannot be read is an empty one: nothing is sent.
function sharedList(home) {
  try {
    const { brains } = parseJson(readFileSync(sharedFile(home), 'utf8'));
    return Array.isArray(brains) ? brains.filter((entry) => entry && typeof entry.path === 'string' && entry.ignore && typeof entry.ignore === 'object') : [];
  } catch { return []; }
}

function changeSharedList(home, change) {
  const file = safeHomePath(home, sharedFile(home));
  mkdirSync(dirname(file), { recursive: true });
  withFileLock(file, () => writeFileAtomic(file, `${JSON.stringify({ schema: 'cairn.hub-shared-brains/1', brains: change(sharedList(home)) }, null, 2)}\n`));
}

const entryFor = (home, path) => (home && path ? sharedList(home).find((entry) => samePlace(entry.path, path)) ?? null : null);

/** Did the person choose, on this computer, to share this brain by itself? */
export const sharedHere = (home, path) => entryFor(home, path) !== null;

/** Choose it (the ignore rules of now are remembered as the accepted ones), or stop. */
export function shareHere(home, path, on) {
  const entry = on ? { path: realPathOf(path), since: new Date().toISOString(), ignore: ignoreRules(path) } : null;
  changeSharedList(home, (list) => [...list.filter((item) => !samePlace(item.path, path)), ...(entry ? [entry] : [])]);
}

/* ---------- Files a changed .gitignore uncovers ---------- */

/** Every .gitignore of a commit: { path: text }. */
function ignoreRules(path, commit = 'HEAD') {
  let listing;
  try { listing = String(safeGit(path, ['ls-tree', '-r', '-z', '--name-only', commit])); } catch { return {}; }
  const files = listing.split('\0').filter((file) => /(^|\/)\.gitignore$/i.test(file)).sort();
  return Object.fromEntries(files.map((file) => [file, String(safeGit(path, ['cat-file', 'blob', `${commit}:${file}`]))]));
}

const sameRules = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

/** Which of `files` these rules ignore, asked to git in an empty repository that holds nothing but the rules. */
function ignoredBy(rules, files) {
  if (!files.length || !Object.keys(rules).length) return [];
  const folder = mkdtempSync(join(tmpdir(), 'cairn-ignore-'));
  try {
    safeGit(null, ['init', '--quiet', '--', folder]);
    for (const [file, text] of Object.entries(rules)) {
      mkdirSync(dirname(join(folder, file)), { recursive: true });
      writeFileSync(join(folder, file), text);
    }
    return String(safeGit(folder, ['check-ignore', '--no-index', '-z', '--stdin'], { input: `${files.join('\0')}\0` })).split('\0').filter(Boolean);
  } catch (error) {
    if (error.status === 1) return []; // none is ignored
    throw error;
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

const listed = (files) => `${files.slice(0, 5).join(', ')}${files.length > 5 ? `, and ${files.length - 5} more` : ''}`;

/**
 * Save, merge and push one shared brain, unattended, when the person chose it for this computer (`home`). The
 * checks are those of a push someone starts, and stricter ones: a privacy-red note never leaves, a file ignored
 * until someone changed .gitignore stays here, and nothing is ever forced. Returns
 *   { status: 'shared' | 'unchanged' | 'skipped' | 'needs-you', reason?, sent?, received?, conflicts?, heldBack? }
 */
export function shareBrain(brain, { home = null, push = applyPush, bring = receive, state: readState = brainGitState, visibility = null } = {}) {
  const refused = sharedRefusal(brain);
  if (refused) return { status: 'skipped', reason: refused };
  const entry = entryFor(home, brain.path);
  if (!entry) return { status: 'skipped', reason: 'it is shared, but not by itself from this computer: turn it on in its Settings tab' };
  const state = readState(brain.path);
  if (state.unsafe) return { status: 'skipped', reason: state.reason };
  if (!state.isRepo || !state.hasRemote) return { status: 'skipped', reason: 'no remote to share it through yet' };
  // The first push sends the whole history: a person starts that one, and sees where it goes.
  if (!state.upstream) return { status: 'needs-you', reason: 'it was never pushed: push it once from its Backup tab' };
  if (state.conflicts) return { status: 'needs-you', reason: 'a merge started in a terminal is not finished' };
  try {
    const now = ignoreRules(brain.path);
    const accepted = sameRules(entry.ignore, now);
    const added = accepted ? [] : parseStatus(safeGit(brain.path, ['status', '--porcelain=v1', '-z', '--untracked-files=all']))
      .filter((change) => change.op === 'add').map((change) => change.path);
    const heldBack = ignoredBy(entry.ignore, added);
    // Rules this person changed are in the commit this very run makes, before anything comes in: they become the
    // accepted ones. Rules that came in never do; the person turns the switch off and on to accept them.
    const saved = (commit) => {
      const rules = accepted && commit ? ignoreRules(brain.path, commit) : entry.ignore;
      if (!sameRules(rules, entry.ignore)) changeSharedList(home, (list) => list.map((item) => (samePlace(item.path, brain.path) ? { ...item, ignore: rules } : item)));
    };
    const outcome = exchange(brain, state, { push, bring, visibility, leaveOut: heldBack, saved });
    if (!heldBack.length) return outcome;
    return { ...outcome, status: 'needs-you', heldBack, reason: `someone changed .gitignore, and ${heldBack.length === 1 ? 'a file it kept out' : `${heldBack.length} files it kept out`} would now leave: ${listed(heldBack)}. Nothing of ${heldBack.length === 1 ? 'it' : 'them'} was sent. Push the brain yourself if the team should have ${heldBack.length === 1 ? 'it' : 'them'}, or add ${heldBack.length === 1 ? 'it' : 'them'} to .gitignore again` };
  } catch (error) {
    const reason = String(error.message ?? error);
    // Offline or a busy remote settles itself at the next run; a refusal waits for a person.
    const offline = /resolve host|network is unreachable|timed out|failed to connect|connection refused/i.test(reason);
    const waits = !offline && (error.code === 'refused' || /Refused|merge this brain in a terminal|nothing in common|user\.name|Sign in|overwritten/.test(reason));
    return { status: waits ? 'needs-you' : 'skipped', reason };
  }
}

function exchange(brain, state, { push, bring, visibility, leaveOut, saved }) {
  const brought = (reason) => {
    const { behind, merge } = bring(brain);
    return { status: behind ? 'shared' : 'unchanged', ...(reason ? { reason } : {}), sent: 0, received: behind, conflicts: merge?.conflicts ?? [] };
  };
  if (!state.changeCount && !state.ahead) return brought();
  try {
    const result = push(brain, { message: 'Notes saved by Cairn (shared brain)', visibility, unattended: true, leaveOut });
    saved(result.committed);
    const reason = result.keptLocal?.length ? `${result.keptLocal.length === 1 ? '1 private note stays' : `${result.keptLocal.length} private notes stay`} on this computer` : null;
    return { status: 'shared', ...(reason ? { reason } : {}), sent: result.commits, received: result.merge?.files ?? 0, conflicts: result.merge?.conflicts ?? [] };
  } catch (error) {
    saved(error.committed);
    // Nothing here may leave, and the work of the others still comes in.
    const blocked = error.plan?.blocked ?? '';
    if (!/^nothing to push/.test(blocked)) throw error;
    return brought(/only private notes/.test(blocked) ? 'only private notes changed; they stay on this computer' : null);
  }
}
