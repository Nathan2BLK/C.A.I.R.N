// How the people of a brain work on it: `collaboration` in _brain/config.json, so it travels with the brain.
//   solo     (default, and every brain made before this setting) one person: nothing changes
//   shared   several people: one journal per day and per person, and the background job `brains-share`
//            saves, merges and pushes on every computer where its owner turned that job on
// The brain only says that it is shared. Whether this computer sends anything by itself is a choice made on
// this computer (hub/maintenance.json), never by a file that came with a cloned repository.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { COLLABORATIONS, loadVaultConfig } from './config.mjs';
import { applyPull, applyPush, brainGitState, pushAllowed } from './sync.mjs';
import { withBrainWriteLock } from './write.mjs';
import { parseJson } from '../fs/json.mjs';
import { writeFileAtomic } from '../fs/atomic.mjs';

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

/**
 * Save, merge and push one shared brain, unattended. The checks are those of a push someone starts: a secret,
 * a key file or a private note that may not leave stops it, and nothing is ever forced. Returns
 *   { status: 'shared' | 'unchanged' | 'skipped' | 'needs-you', reason?, sent?, received?, conflicts? }
 */
export function shareBrain(brain, { push = applyPush, pull = applyPull, state: readState = brainGitState, visibility = null } = {}) {
  const refused = sharedRefusal(brain);
  if (refused) return { status: 'skipped', reason: refused };
  const state = readState(brain.path);
  if (state.unsafe) return { status: 'skipped', reason: state.reason };
  if (!state.isRepo || !state.hasRemote) return { status: 'skipped', reason: 'no remote to share it through yet' };
  // The first push sends the whole history: a person starts that one, and sees where it goes.
  if (!state.upstream) return { status: 'needs-you', reason: 'it was never pushed: push it once from its Backup tab' };
  if (state.conflicts) return { status: 'needs-you', reason: 'a merge started in a terminal is not finished' };
  try {
    const behind = () => { const result = pull(brain); return { status: result.pulled ? 'shared' : 'unchanged', sent: 0, received: result.pulled, conflicts: result.merge?.conflicts ?? [] }; };
    if (!state.changeCount && !state.ahead) return behind();
    let result;
    try {
      result = push(brain, { message: 'Notes saved by Cairn (shared brain)', visibility });
    } catch (error) {
      // Only private notes that stay here changed: the others' work still comes in when it can.
      if (/^nothing to push/.test(error.plan?.blocked ?? '')) return { status: 'unchanged', reason: 'only private notes changed; they stay on this computer' };
      throw error;
    }
    return { status: 'shared', sent: result.commits, received: result.merge?.files ?? 0, conflicts: result.merge?.conflicts ?? [] };
  } catch (error) {
    const reason = String(error.message ?? error);
    // Offline or a busy remote settles itself at the next run; a refusal waits for a person.
    const offline = /resolve host|network is unreachable|timed out|failed to connect|connection refused/i.test(reason);
    const waits = !offline && (error.code === 'refused' || /Refused|merge this brain in a terminal|nothing in common|user\.name|Sign in/.test(reason));
    return { status: waits ? 'needs-you' : 'skipped', reason };
  }
}
