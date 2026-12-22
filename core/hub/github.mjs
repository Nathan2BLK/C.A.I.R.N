// GET /api/github: which GitHub account (if any) this computer's GitHub CLI is signed in to, so a screen can
// offer "make it for me" or fall back to a link. Read-only; no token is read, stored or returned
// (core/github/gh.mjs). Each call asks the CLI once (`gh api user`), so "Check again" sees a new sign-in.
import { ghStatus, newRepoUrl } from '../github/gh.mjs';

/** { notes, data: { gh: { installed, signedIn, login, host, hint }, links: { newRepo, install } } }. */
export async function githubView({ seams = {} } = {}) {
  const gh = await (seams.status ?? ghStatus)();
  return { notes: gh.signedIn ? [] : [gh.hint].filter(Boolean), data: { gh, links: { newRepo: newRepoUrl({ name: 'my-brain' }), install: 'https://cli.github.com' } } };
}
