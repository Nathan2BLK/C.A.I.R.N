// Signing the GitHub CLI in from Cairn. The sign-in is gh's own (`gh auth login --web`): Cairn starts it, shows
// the one-time code gh prints and GitHub's page to type it on, and gh keeps what comes back in its own store.
// Cairn asks for no password or token and reads none. The code is kept in memory while the sign-in runs, never
// logged or written; the page is always GitHub's own, whatever the program printed.
import { homedir } from 'node:os';
import { noteEgress } from '../guarantees/egress.mjs';
import { resolveExecutable } from '../security/executable.mjs';
import { spawnLaunch, stopTree } from '../workspace/launch.mjs';
import { lastWords, readPrompt } from '../workspace/signin.mjs';
import { GITHUB_HOST, GithubError, ghEnv, MISSING } from './gh.mjs';

export const DEVICE_PAGE = `https://${GITHUB_HOST}/login/device`;
export const LOGIN_ARGS = Object.freeze(['auth', 'login', '--hostname', GITHUB_HOST, '--git-protocol', 'https', '--web']);
const TIMEOUT_MS = 10 * 60_000; // GitHub's code lasts 15 minutes
const OUTPUT_CAP = 16_000;
const CODE = /\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/gi; // a one-time code, wherever gh repeats it
const failure = (output) => lastWords(output).replace(CODE, '(code)') || 'The GitHub CLI ended without signing in.';

/** One sign-in at a time per hub. `view()`: null, or { state: waiting|done|failed|cancelled, url, code, message }. */
export class GithubSignIn {
  #job = null;

  constructor({ locate = () => resolveExecutable('gh'), env = process.env, cwd = homedir(), spawnImpl, timeoutMs = TIMEOUT_MS } = {}) {
    Object.assign(this, { locate, env, cwd, spawnImpl, timeoutMs });
  }

  view() {
    if (!this.#job) return null;
    const { state, url, code, message } = this.#job;
    return { state, url, code, message };
  }

  start() {
    if (this.#job?.state === 'waiting') return this.view();
    const file = this.locate();
    if (!file) throw new GithubError('gh-missing', MISSING);
    const token = ['GH_TOKEN', 'GITHUB_TOKEN'].find((name) => this.env[name]);
    if (token) throw new GithubError('gh-env-token', `The GitHub CLI uses the ${token} variable of this computer instead of a sign-in. Remove or renew that variable, restart Cairn, then try again.`);
    const job = { state: 'waiting', url: null, code: null, message: null, child: null, timer: null, output: '' };
    this.#job = job;
    try {
      // The sign-in goes to github.com: one line in the list of outbound calls (host only), before gh starts.
      noteEgress({ via: 'gh', verb: 'auth-login', host: GITHUB_HOST }, { env: this.env });
      job.child = spawnLaunch({ file, prefix: [] }, LOGIN_ARGS, { cwd: this.cwd, env: ghEnv(this.env), spawnImpl: this.spawnImpl });
    } catch (error) {
      this.#end(job, 'failed', `The GitHub CLI could not start (${error.code ?? 'error'}).`);
      return this.view();
    }
    job.timer = setTimeout(() => { this.#end(job, 'failed', 'The sign-in was not finished within 10 minutes.'); stopTree(job.child); }, this.timeoutMs);
    job.timer.unref?.();
    const hear = (text) => {
      if (job.state !== 'waiting') return;
      job.output = (job.output + text).slice(-OUTPUT_CAP);
      job.code ??= readPrompt(job.output).code;
      if (job.code) job.url = DEVICE_PAGE;
    };
    for (const stream of [job.child.stdout, job.child.stderr]) { stream.setEncoding('utf8'); stream.on('data', hear); }
    job.child.stdin.on('error', () => {});
    job.child.stdin.end();
    job.child.on('error', (error) => this.#end(job, 'failed', `The GitHub CLI could not start (${error.code ?? 'error'}).`));
    job.child.on('close', (code) => this.#end(job, code === 0 ? 'done' : 'failed', code === 0 ? null : failure(job.output)));
    return this.view();
  }

  cancel() {
    const job = this.#job;
    if (job?.state === 'waiting') { this.#end(job, 'cancelled'); stopTree(job.child); }
    return this.view();
  }

  stop() { this.cancel(); }

  #end(job, state, message = null) {
    if (job.state !== 'waiting') return;
    clearTimeout(job.timer);
    Object.assign(job, { state, message, url: null, code: null, output: '' });
  }
}
