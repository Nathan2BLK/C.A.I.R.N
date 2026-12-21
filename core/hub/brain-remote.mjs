// Give a brain kept on this computer a place to be backed up: a git remote named `origin`, the action
// behind the guided setup's "Back it up to GitHub". Cairn creates nothing on the host and holds no account:
// the person makes the (private, empty) repository themselves, git signs in with their credential manager,
// and the first push stays the Backup tab's own checked push (brain-sync). Preview first, as every change.
import { existsSync } from 'node:fs';
import { checkRepoAccess, parseRepoInput } from '../brain/github-brain.mjs';
import { brainGitState, redactUrl, remoteVisibility } from '../brain/sync.mjs';
import { assertNotOption, git as safeGit } from '../security/git.mjs';
import { initBrainRepo } from './vault.mjs';
import { HubError } from './util.mjs';

const refuse = (status, code, message, extra = {}) => { throw new HubError(status, code, message, extra); };

const repoError = (error) => {
  if (error instanceof HubError) return error;
  const code = String(error.code ?? 'repo-failed').replace(/-/g, '_');
  const status = ['repo_auth', 'repo_network', 'repo_failed'].includes(code) ? 502 : 400;
  return new HubError(status, code, String(error.message ?? error), error.hint ? { hint: error.hint } : {});
};

const same = (a, b) => {
  try {
    const x = parseRepoInput(a);
    const y = parseRepoInput(b);
    return x.host === y.host && x.path.toLowerCase() === y.path.toLowerCase();
  } catch {
    return false;
  }
};

/**
 * What setting `repo` as the backup of `brain` changes, without writing anything.
 * @param {{id: string, path: string, managed?: boolean, access?: string, format?: string}} brain
 * @param {string} repo owner/name (GitHub) or an https address, without credentials
 * Seams: `git` (async, as core/brain/github-brain.mjs) for the access check, `visibility` for the anonymous
 * read check, `checkAccess: false` to skip the network (the apply re-plans without it).
 * Refused: a brain that is not an editable folder here, a brain that already has another remote, a
 * repository this account cannot read, one that already holds commits, one anyone can read.
 */
export async function brainRemotePlan(brain, repo, { git, visibility = remoteVisibility, checkAccess = true, state: stateOf = brainGitState, localGit: git0 = safeGit } = {}) {
  if (!brain.path || !existsSync(brain.path)) refuse(409, 'refused', `Refused: ${brain.id} is not on this computer.`);
  if (brain.managed || brain.format === 'foreign' || (brain.access && brain.access !== 'write')) refuse(409, 'refused', `Refused: ${brain.id} is read-only here, so it is not backed up from this computer.`);
  let parsed;
  try {
    parsed = parseRepoInput(repo);
  } catch (error) {
    throw repoError(error);
  }
  const state = stateOf(brain.path);
  // Never git init inside a repository: the brain is already versioned by it, and its remote is that repository's.
  if (state.enclosing) refuse(409, 'refused', `Refused: ${brain.id} sits inside the repository ${state.enclosing.name}, which already versions it. ${state.enclosing.remote ? `Its backup is that repository's remote, ${redactUrl(state.enclosing.remote)}.` : `It has no remote yet: add one to that repository (git -C "${state.enclosing.top}" remote add origin <address>).`}`);
  const label = parsed.host === 'github.com' ? parsed.path : parsed.url;
  const base = { id: brain.id, path: brain.path, repo: { url: parsed.url, path: parsed.path, host: parsed.host }, remoteName: 'origin', init: !state.isRepo };
  if (state.hasRemote) {
    if (state.remote && same(state.remote, parsed.url)) {
      return { ...base, unchanged: true, command: null, writes: [], notes: [`${label} is already where this brain is backed up. Nothing to change.`] };
    }
    refuse(409, 'remote_exists', `This brain is already tied to ${redactUrl(state.remote) ?? 'another repository'}. Back it up there (Brains › Backup), or change the remote yourself: git -C "${brain.path}" remote set-url ${state.remoteName} <address>.`);
  }
  const notes = [];
  let seen = null;
  if (checkAccess) {
    let access;
    try {
      access = await checkRepoAccess({ url: parsed.url, ...(git ? { git } : {}) });
    } catch (error) {
      throw repoError(error);
    }
    if (!access.empty) refuse(409, 'repo_not_empty', `${label} already holds commits, so a first backup cannot go there. Make a new repository with nothing in it (no README, no licence), or connect that one as your brain if your notes are already in it.`);
    seen = visibility(parsed.url);
    if (seen?.visibility === 'public') refuse(409, 'repo_public', `${label} is public: anyone could read your notes. Make it private first (on GitHub: the repository's Settings, General, Change visibility), then try again.`);
    notes.push(seen?.visibility === 'private' ? `${label} is empty and private (checked just now: a stranger cannot read it).`
      : seen?.visibility === 'local' ? `${label} is empty.`
        : `${label} is empty. Cairn could not check that it is private (${seen?.reason ?? 'no answer'}): make sure it is before you back up.`);
  }
  if (!state.isRepo) notes.push('The brain folder is not a git repository yet: Cairn starts one (git init), which also gives your notes a history.');
  // A first commit needs a name and an email: said here, not as a failed backup later.
  let identity = true;
  try { identity = Boolean(String(git0(state.isRepo ? brain.path : null, ['config', '--get', 'user.email'])).trim()); } catch { identity = false; }
  if (!identity) notes.push('Git does not know who you are yet, and a backup is signed with a name. Run these once in a terminal, with your own name and email: git config --global user.name "Your Name" then git config --global user.email you@example.com');
  if (parsed.fromSsh) notes.push('The SSH address was turned into its https form: git signs in with your credential manager, not an SSH key.');
  notes.push('Only the address is recorded, in the brain\'s own git settings. Nothing is sent now: the first backup is a separate step, where you see every file before it leaves.');
  notes.push('Git signs in with the account already set up on this computer (your git credential manager). Cairn never asks for, reads or stores a password or token.');
  return {
    ...base, unchanged: false, identity, visibility: seen ? { visibility: seen.visibility, reason: seen.reason ?? null } : null,
    command: `${state.isRepo ? '' : `git init "${brain.path}" && `}git -C "${brain.path}" remote add origin ${parsed.url}`,
    writes: [`${brain.path}/.git/config (remote origin = ${parsed.url})`],
    notes,
  };
}

/** Do what brainRemotePlan said. Returns the brain's new git state. */
export function applyBrainRemote(plan, { git = safeGit, state: stateOf = brainGitState } = {}) {
  if (!plan.unchanged) {
    try {
      if (plan.init) initBrainRepo(plan.path, { git });
      git(plan.path, ['remote', 'add', '--', plan.remoteName, assertNotOption(plan.repo.url, 'repository address')]);
    } catch (error) {
      throw new HubError(409, 'git_failed', `The remote was not set: ${error.code === 'ENOENT' ? 'git was not found on this computer' : String(error.stderr || error.message).trim().split(/\r?\n/).at(-1)}.`);
    }
  }
  return { id: plan.id, remote: plan.repo.url, changed: !plan.unchanged, initialised: Boolean(plan.init && !plan.unchanged), state: stateOf(plan.path) };
}
