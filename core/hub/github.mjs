// GET /api/github: which GitHub account (if any) this computer's GitHub CLI is signed in to, so a screen can
// offer "make it for me" or fall back to a link. Read-only; no token is read, stored or returned
// (core/github/gh.mjs). Each call asks the CLI once (`gh api user`), so "Check again" sees a new sign-in.
//
// GET /api/github/repos: the repositories that account can use, to choose a brain from. Asked when the person
// opens the list, never in the background; not cached, logged or written.
// GET|POST /api/github/signin (+ /cancel): the GitHub CLI's own sign-in, started from here (core/github/signin.mjs).
import { GithubError, ghStatus, listRepos, newRepoUrl } from '../github/gh.mjs';
import { HubError } from './util.mjs';

/** A GithubError as the hub answers it (502: GitHub or its CLI did not answer; 409: something to do first). */
export function githubError(error) {
  if (!(error instanceof GithubError)) return error;
  const status = ['gh-network', 'gh-timeout', 'gh-failed', 'gh-rate'].includes(error.code) ? 502 : 409;
  return new HubError(status, error.code.replace(/-/g, '_'), error.message, error.fullName ? { fullName: error.fullName } : {});
}

/** { notes, data: { gh: { installed, signedIn, login, host, hint }, links: { newRepo, install } } }. */
export async function githubView({ seams = {} } = {}) {
  const gh = await (seams.status ?? ghStatus)();
  return { notes: gh.signedIn ? [] : [gh.hint].filter(Boolean), data: { gh, links: { newRepo: newRepoUrl({ name: 'my-brain' }), install: 'https://cli.github.com' } } };
}

/** { notes, data: { repos: [{ name, private, pushedAt, canPush, archived }], more } }. */
export async function githubReposView({ seams = {} } = {}) {
  try {
    return { notes: [], data: await (seams.listRepos ?? listRepos)() };
  } catch (error) { throw githubError(error); }
}

/** The sign-in after `verb` (start, cancel or view): { notes, data: { signin } }. */
export function githubSignInView(signin, verb = 'view') {
  try {
    return { notes: [], data: { signin: signin[verb]() } };
  } catch (error) { throw githubError(error); }
}
