// The GitHub account Cairn borrows: the one already signed in to the GitHub CLI (`gh`) on this computer.
//
// Cairn holds no GitHub account, no OAuth app and no token. `gh` keeps its own sign-in in the system's
// credential store and Cairn only asks it to do things: who is signed in, make a private repository. The
// token never passes through Cairn: it runs `gh api` with fixed arguments and reads the JSON that comes
// back. Without `gh` (or signed out) every caller falls back to a link opened in the person's browser.
//
// Security (docs/SECURITY-STANDARDS.md): no shell (SEC-01), the environment of childEnv() (SEC-06), the
// absolute path of gh found on PATH with the working folder skipped, github.com only, a timeout, no
// terminal prompt, and an error text that never carries a token.
import { execFile } from 'node:child_process';
import { parseJson } from '../fs/json.mjs';
import { childEnv } from '../security/child-env.mjs';
import { resolveExecutable } from '../security/executable.mjs';
import { noteEgress } from '../guarantees/egress.mjs';

export const GITHUB_HOST = 'github.com';
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_NAME = /^[A-Za-z0-9._-]{1,100}$/;

export class GithubError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'GithubError';
    this.code = code;
    Object.assign(this, details);
  }
}

/** Nothing that looks like a token or a credential header survives in a message shown or logged. */
export function scrub(text) {
  return String(text ?? '')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[token]')
    .replace(/(authorization|token)\s*[:=]\s*\S+/gi, '$1: [removed]');
}

const lastLine = (text) => scrub(String(text ?? '')).trim().split(/\r?\n/).filter(Boolean).at(-1)?.slice(0, 240) ?? '';

/** The environment `gh` runs with: no prompt, no colour, no update notice, no pager, and no Cairn secret. */
export function ghEnv(env = process.env) {
  return { ...childEnv(env), GH_PROMPT_DISABLED: '1', NO_COLOR: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_SPINNER_DISABLED: '1', GH_PAGER: 'cat' };
}

/** A GitHub login or organisation name, or null. */
export const cleanLogin = (value) => (typeof value === 'string' && LOGIN.test(value.trim()) ? value.trim() : null);

/** A repository name GitHub accepts, or a thrown GithubError('gh-name'). */
export function checkRepoName(name) {
  const value = String(name ?? '').trim();
  if (!REPO_NAME.test(value) || value === '.' || value === '..' || value.startsWith('-') || /\.git$/i.test(value)) {
    throw new GithubError('gh-name', `“${value.slice(0, 60)}” cannot be a repository name: use letters, digits, dashes, dots and underscores (for example my-brain).`);
  }
  return value;
}

export const MISSING = 'The GitHub CLI (gh) is not installed on this computer. It is optional: install it from https://cli.github.com so Cairn can make the repository for you, or make it yourself on GitHub.';
const SIGNED_OUT = 'The GitHub CLI is installed but not signed in. Run gh auth login in a terminal (choose GitHub.com, HTTPS, and sign in with your browser), then try again.';

function classify(error, stderr = '') {
  const text = `${stderr}\n${error?.message ?? ''}`;
  if (error?.code === 'ENOENT') return new GithubError('gh-missing', MISSING);
  if (error?.killed || error?.signal === 'SIGTERM' || error?.code === 'ETIMEDOUT') return new GithubError('gh-timeout', 'GitHub did not answer in time. Check your connection and try again.');
  if (/gh auth login|not logged in|authentication required|HTTP 401|bad credentials|requires authentication/i.test(text)) return new GithubError('gh-signed-out', SIGNED_OUT);
  if (/name already exists|already exists on this account|HTTP 422/i.test(text)) return new GithubError('gh-exists', 'A repository with this name already exists in your GitHub account.');
  if (/rate limit/i.test(text)) return new GithubError('gh-rate', 'GitHub says too many requests were made. Wait a few minutes and try again.');
  if (/HTTP 403|HTTP 404|resource not accessible|saml|scope|must have admin|forbidden/i.test(text)) {
    return new GithubError('gh-denied', 'GitHub refused: the GitHub CLI sign-in cannot create repositories here (a token without the repo permission, or an organisation rule). Run gh auth refresh -s repo in a terminal, then try again.');
  }
  if (/could not resolve|getaddrinfo|dial tcp|network|connection (?:refused|reset)|timed out|EAI_AGAIN/i.test(text)) return new GithubError('gh-network', 'GitHub could not be reached. Check your connection and try again.');
  const detail = lastLine(stderr);
  return new GithubError('gh-failed', `The GitHub CLI failed${detail ? ` (${detail})` : ''}.`);
}

/**
 * Run `gh <args>` and return its stdout. Seams: `run` (execFile-shaped), `locate` (where gh is), `env`.
 * Only github.com is ever used: callers pass --hostname for `gh api`.
 */
export function runGh(args, { run = execFile, locate = () => resolveExecutable('gh'), env = process.env, timeout = 30_000 } = {}) {
  const gh = locate();
  if (!gh) return Promise.reject(new GithubError('gh-missing', MISSING));
  if (args[0] === 'api') noteEgress({ via: 'gh', verb: 'api', host: GITHUB_HOST }, { env });
  return new Promise((resolve, reject) => {
    run(gh, args, { timeout, windowsHide: true, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, env: ghEnv(env) }, (error, stdout, stderr) => {
      if (error) reject(classify(error, stderr));
      else resolve(String(stdout ?? ''));
    });
  });
}

const apiArgs = (path, extra = []) => ['api', '--hostname', GITHUB_HOST, ...extra, path];
const parse = (text) => { try { return parseJson(text); } catch { throw new GithubError('gh-failed', 'The GitHub CLI answered something Cairn could not read.'); } };

/**
 * Who is signed in to the GitHub CLI: { installed, signedIn, login, host, hint }. Never throws for the usual
 * states (missing, signed out): they are the answer. `hint` says what to do next, in plain words.
 */
export async function ghStatus(seams = {}) {
  try {
    const out = await runGh(apiArgs('user'), { ...seams, timeout: 15_000 });
    const login = cleanLogin(parse(out).login);
    if (!login) return { installed: true, signedIn: false, login: null, host: GITHUB_HOST, hint: SIGNED_OUT };
    return { installed: true, signedIn: true, login, host: GITHUB_HOST, hint: null };
  } catch (error) {
    if (error.code === 'gh-missing') return { installed: false, signedIn: false, login: null, host: GITHUB_HOST, hint: MISSING };
    if (error.code === 'gh-signed-out') return { installed: true, signedIn: false, login: null, host: GITHUB_HOST, hint: SIGNED_OUT };
    // Installed, but GitHub could not be asked right now (offline, timeout): not "signed out".
    return { installed: true, signedIn: false, login: null, host: GITHUB_HOST, hint: error.message, unreachable: true };
  }
}

const FULL_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
const REPOS_PAGE = 100;

/**
 * The repositories the signed-in account can use, last changed first, to choose one from: one read of
 * GET /user/repos. Only what a list shows comes back: { repos: [{ name: 'owner/name', private, pushedAt,
 * canPush, archived }], more } (`more`: GitHub holds older ones than these).
 */
export async function listRepos(seams = {}) {
  const rows = parse(await runGh(apiArgs(`user/repos?affiliation=owner,collaborator,organization_member&sort=pushed&per_page=${REPOS_PAGE}`), seams));
  if (!Array.isArray(rows)) throw new GithubError('gh-failed', 'The GitHub CLI answered something Cairn could not read.');
  const repos = rows.filter((row) => FULL_NAME.test(row?.full_name)).map((row) => ({
    name: row.full_name, private: row.private === true,
    pushedAt: Number.isNaN(Date.parse(row.pushed_at)) ? null : row.pushed_at,
    canPush: row.permissions?.push === true && row.archived !== true, archived: row.archived === true,
  }));
  return { repos, more: rows.length >= REPOS_PAGE };
}

/** The repository `owner/name`, or null when it does not exist (or is not visible to this account). */
export async function ghRepoInfo(owner, name, seams = {}) {
  const path = `repos/${cleanLogin(owner) ?? ''}/${checkRepoName(name)}`;
  if (path.startsWith('repos//')) throw new GithubError('gh-name', 'The GitHub account name is not valid.');
  try {
    const repo = parse(await runGh(apiArgs(path), seams));
    return { fullName: String(repo.full_name ?? ''), private: repo.private === true, empty: (repo.size ?? 0) === 0, htmlUrl: String(repo.html_url ?? '') };
  } catch (error) {
    if (error.code === 'gh-denied' || /HTTP 404|Not Found/i.test(error.message)) return null;
    throw error;
  }
}

/**
 * Make an empty, private repository in the signed-in account (no README, no licence): POST /user/repos.
 * Returns { owner, name, path, url (https clone address), htmlUrl, private: true }. A repository that comes
 * back public is a hard failure (it should never happen for private: true).
 */
export async function createPrivateRepo({ name, description = '' }, seams = {}) {
  const repoName = checkRepoName(name);
  const text = String(description ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
  const out = await runGh(apiArgs('user/repos', ['-X', 'POST', '-f', `name=${repoName}`, '-f', `description=${text}`, '-F', 'private=true', '-F', 'auto_init=false']), seams);
  const repo = parse(out);
  const full = String(repo.full_name ?? '');
  const [owner, made] = full.split('/');
  if (!cleanLogin(owner) || made !== repoName) throw new GithubError('gh-failed', 'GitHub made a repository, but the answer was not what Cairn expected. Check your GitHub account.');
  if (repo.private !== true) throw new GithubError('gh-public', `${full} was made PUBLIC by mistake. Make it private now (its Settings, General, Change visibility) before anything is saved there.`, { fullName: full });
  return { owner, name: made, path: full, url: `https://${GITHUB_HOST}/${full}.git`, htmlUrl: String(repo.html_url ?? `https://${GITHUB_HOST}/${full}`), private: true };
}

/** A prefilled "new repository" page for the browser (no sign-in is needed on Cairn's side). */
export function newRepoUrl({ name, description = '' } = {}) {
  const url = new URL(`https://${GITHUB_HOST}/new`);
  const clean = (() => { try { return checkRepoName(name); } catch { return null; } })();
  if (clean) url.searchParams.set('name', clean);
  if (description) url.searchParams.set('description', String(description).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200));
  url.searchParams.set('visibility', 'private');
  return url.toString();
}
