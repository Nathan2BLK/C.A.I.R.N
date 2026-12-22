// Is each agent CLI signed in, and "sign in again" from Cairn when it is not.
//
// The sign-in stays the tool's own. Cairn starts the tool's login command (`kiro-cli login`, `copilot login`,
// `claude auth login`, `codex login`); the tool opens the person's browser and keeps what comes back in its own
// store. Cairn never opens a credential file, never asks for a password, token or code, and returns no account
// name. From the tool's output it keeps two things, in memory while the sign-in runs: the web address and the
// short code to type there, for when the browser did not open. Neither is logged or written to disk.
//
// How each tool says whether it is signed in (checked 2026-12-22 on the real CLIs, signed out):
//   Claude Code 2.1  `claude auth status`            JSON `loggedIn`; exit 1 when signed out
//   Kiro CLI 3.13    `kiro-cli whoami --format json` exit 1 and {"account":null} when signed out
//   Codex 0.179      `codex login status`            exit 1 and "Not logged in"
//   Copilot 1.0.129  no command says it: ACP `session/new` answers "Authentication required" when signed out
// Copilot's answer needs an empty session, so it is only asked when the person presses Check. Otherwise Cairn
// goes by the last thing it saw (a session that opened or was refused, a check, a sign-in).
// "Signed out" is only said when the tool says so: a timeout or an answer Cairn cannot read is "unknown".
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseJson } from '../fs/json.mjs';
import { scrub } from '../github/gh.mjs';
import { readLines, resolveLaunch, spawnLaunch, stopTree } from './launch.mjs';
import { isSignedOutError } from './signed-out.mjs';
import { listWorkspaceTools, toolById } from './tools.mjs';

export const CHECK_TIMEOUT_MS = 12_000;
export const LOGIN_TIMEOUT_MS = 10 * 60_000;
const CACHE_MS = { in: 60_000, out: 4_000 }; // a sign-in made in a terminal shows soon
const OUTPUT_CAP = 16_000;

const json = (text) => { try { return parseJson(text); } catch { return null; } };

/** Per tool: the program, how to ask it, how to sign in, `code` for a sign-in with a code instead of a browser on this computer. */
export const SIGN_IN = Object.freeze({
  'claude-code': {
    commands: ['claude'], status: ['auth', 'status'], login: ['auth', 'login'],
    read: ({ stdout }) => { const seen = json(stdout)?.loggedIn; return seen === true ? 'in' : seen === false ? 'out' : 'unknown'; },
  },
  copilot: { commands: ['copilot'], status: null, login: ['login'], code: ['login', '--device-code'] },
  kiro: {
    commands: ['kiro-cli'], status: ['whoami', '--format', 'json'], login: ['login'], code: ['login', '--use-device-flow'], logout: ['logout'],
    read: ({ code, stdout, stderr }) => (code === 0 ? 'in' : json(stdout)?.account === null || /not logged in/i.test(`${stdout}\n${stderr}`) ? 'out' : 'unknown'),
  },
  codex: {
    // The workspace drives codex-acp, which uses the Codex CLI's sign-in or an API key of the environment.
    commands: ['codex'], status: ['login', 'status'], login: ['login'], code: ['login', '--device-auth'], keys: ['CODEX_API_KEY', 'OPENAI_API_KEY'],
    read: ({ code, stdout, stderr }) => (code === 0 ? 'in' : /not logged in/i.test(`${stdout}\n${stderr}`) ? 'out' : 'unknown'),
  },
});

export class SignInError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g;

/** The address to open and the code to type there, from what a login command printed. https only, no user info. */
export function readPrompt(output) {
  const text = String(output ?? '').replace(ANSI, '');
  let url = null;
  for (const [found] of text.matchAll(/https:\/\/[^\s"'<>]+/g)) {
    try {
      const parsed = new URL(found.replace(/[.,;:)\]]+$/, ''));
      if (!parsed.username && !parsed.password) { url = parsed.href; break; }
    } catch { /* not an address */ }
  }
  const code = /\b[Cc]ode\b[^\n]{0,24}?\b([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\b/.exec(text)?.[1] ?? /^\s*([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\s*$/m.exec(text)?.[1] ?? null;
  return { url, code };
}

/** The tool's last words when a sign-in failed: one line, no address, nothing that looks like a token. */
export function lastWords(output) {
  const lines = String(output ?? '').replace(ANSI, '').split(/[\r\n]+/).map((line) => line.trim()).filter((line) => /[a-z]{3}/i.test(line) && !/https?:\/\//.test(line) && !/^(warning|hide this)/i.test(line));
  return scrub(lines.at(-1) ?? '').slice(0, 240);
}

const fileOf = (cairnHome) => join(cairnHome, 'workspace', 'signin.json');

/** What Cairn last saw, per tool: { <tool>: { state: 'in'|'out', at } }. No account, no address. */
function readSeen(cairnHome) {
  try {
    const tools = parseJson(readFileSync(fileOf(cairnHome), 'utf8'))?.tools ?? {};
    return Object.fromEntries(Object.entries(tools).filter(([id, row]) => SIGN_IN[id] && ['in', 'out'].includes(row?.state) && typeof row.at === 'string').map(([id, row]) => [id, { state: row.state, at: row.at }]));
  } catch { return {}; }
}

/**
 * The sign-ins of this computer. One instance per hub. Seams: resolve, spawnImpl, tools, now, sessions
 * (a function returning the workspace's session summaries, newest first).
 */
export class SignInService {
  constructor({ cairnHome, userHome = homedir(), env = process.env, platform = process.platform, resolve, spawnImpl, tools, sessions = () => [], now = () => new Date(), checkTimeoutMs = CHECK_TIMEOUT_MS, loginTimeoutMs = LOGIN_TIMEOUT_MS } = {}) {
    Object.assign(this, { cairnHome, env, platform, spawnImpl, sessions, now, checkTimeoutMs, loginTimeoutMs });
    this.resolve = resolve ?? ((name, options) => resolveLaunch(name, { platform, env, ...options }));
    this.tools = tools ?? (() => listWorkspaceTools({ home: userHome, cairnHome, env, platform, probe: false }));
    this.cache = new Map(); // tool -> { until, row }
    this.asking = new Map(); // tool -> promise
    this.jobs = new Map(); // tool -> job
    this.children = new Set();
  }

  #launch(id) {
    for (const name of SIGN_IN[id].commands) {
      const launch = this.resolve(name, { skip: toolById(id)?.skip ?? null });
      if (launch.ok) return launch;
    }
    return null;
  }

  #remember(id, state) {
    try {
      const tools = { ...readSeen(this.cairnHome), [id]: { state, at: this.now().toISOString() } };
      const file = fileOf(this.cairnHome);
      mkdirSync(join(this.cairnHome, 'workspace'), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ schema: 'cairn.workspace.signin/1', tools }, null, 1)}\n`);
      renameSync(tmp, file);
    } catch { /* a read-only home: asked again next time */ }
  }

  /** The newest of: what Cairn last saw, and the last session that opened or was refused. */
  #lastSeen(id) {
    const seen = readSeen(this.cairnHome)[id] ?? null;
    const session = this.sessions().filter((row) => row.tool === id && (row.signedOut || row.toolSessionId)).sort((a, b) => String(b.updatedAt ?? b.startedAt).localeCompare(String(a.updatedAt ?? a.startedAt)))[0];
    const from = session ? { state: session.signedOut ? 'out' : 'in', at: session.updatedAt ?? session.startedAt ?? '' } : null;
    return !seen ? from : !from ? seen : seen.at >= from.at ? seen : from;
  }

  /** Run a short command of the tool: { code, stdout, stderr }, code null when it did not finish. */
  #run(launch, args, timeoutMs = this.checkTimeoutMs) {
    return new Promise((done) => {
      const out = { code: null, stdout: '', stderr: '' };
      let child;
      try { child = spawnLaunch(launch, args, { cwd: this.#folder(), env: { ...this.env, NO_COLOR: '1' }, spawnImpl: this.spawnImpl }); } catch { done(out); return; }
      this.children.add(child);
      const timer = setTimeout(() => { stopTree(child); finish(null); }, timeoutMs);
      const finish = (code) => { clearTimeout(timer); this.children.delete(child); out.code = code; done(out); };
      for (const name of ['stdout', 'stderr']) { child[name].setEncoding('utf8'); child[name].on('data', (text) => { out[name] = (out[name] + text).slice(-OUTPUT_CAP); }); }
      child.stdin.on('error', () => {});
      child.stdin.end();
      child.on('error', () => finish(null));
      child.on('close', (code) => finish(code));
    });
  }

  /** An empty folder of Cairn's own, so no project's settings or hooks are read by a check. */
  #folder() {
    const dir = join(this.cairnHome, 'workspace', 'signin');
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  /** ACP: ask for an empty session, close it. 'out' only on the protocol's own "sign in" answer. No model runs. */
  #askAcp(launch, tool) {
    return new Promise((done) => {
      let child;
      const cwd = this.#folder();
      try { child = spawnLaunch(launch, tool.args ?? [], { cwd, env: this.env, spawnImpl: this.spawnImpl }); } catch { done('unknown'); return; }
      this.children.add(child);
      let settled = false;
      const finish = (state) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { child.stdin.end(); } catch { /* closed */ }
        const stop = setTimeout(() => stopTree(child), 1500);
        child.once('close', () => { clearTimeout(stop); this.children.delete(child); });
        done(state);
      };
      const timer = setTimeout(() => finish('unknown'), this.checkTimeoutMs * 2);
      const send = (value) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...value })}\n`);
      child.stdin.on('error', () => {});
      child.stderr.resume();
      child.on('error', () => finish('unknown'));
      child.on('close', () => finish('unknown'));
      let canClose = false;
      readLines(child.stdout, (line) => {
        const msg = json(line);
        if (msg?.id === 1 && !msg.method) {
          if (msg.error) { finish('unknown'); return; }
          canClose = Boolean(msg.result?.agentCapabilities?.sessionCapabilities?.close);
          send({ id: 2, method: 'session/new', params: { cwd, mcpServers: [] } });
        } else if (msg?.id === 2 && !msg.method) {
          if (msg.error) { finish(isSignedOutError(msg.error.message) ? 'out' : 'unknown'); return; }
          if (canClose && msg.result?.sessionId) send({ id: 3, method: 'session/close', params: { sessionId: msg.result.sessionId } });
          finish('in');
        }
      });
      send({ id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } } });
    });
  }

  async #state(id, { press = false } = {}) {
    const spec = SIGN_IN[id];
    if (spec.keys?.some((name) => this.env[name])) return { state: 'in', at: this.now().toISOString() };
    const launch = this.#launch(id);
    if (launch && spec.status) {
      const state = spec.read(await this.#run(launch, spec.status));
      return { state, at: this.now().toISOString() };
    }
    if (launch && press) {
      const state = await this.#askAcp(launch, toolById(id));
      if (state !== 'unknown') this.#remember(id, state);
      return { state, at: this.now().toISOString() };
    }
    return this.#lastSeen(id) ?? { state: 'unknown', at: null };
  }

  #row(tool, { state, at }) {
    const spec = SIGN_IN[tool.id];
    const launch = this.#launch(tool.id);
    return { id: tool.id, name: tool.name, state, at, asks: Boolean(spec.status), canSignIn: Boolean(launch), canUseCode: Boolean(launch && spec.code), command: [spec.commands[0], ...spec.login].join(' '), job: this.#jobView(tool.id) };
  }

  /** One tool. `press`: the person asked (a cached answer is not used, and Copilot is asked for real). */
  async check(id, { press = false } = {}) {
    const tool = this.#tool(id);
    const cached = this.cache.get(id);
    if (!press && cached && cached.until > this.now().getTime()) return this.#row(tool, cached.found);
    if (!this.asking.has(id)) {
      this.asking.set(id, this.#state(id, { press }).then((found) => {
        // What Cairn saw in a session can change at any time, so only an answer of the tool is kept for a moment.
        if (SIGN_IN[id].status && found.state !== 'unknown') this.cache.set(id, { until: this.now().getTime() + CACHE_MS[found.state], found }); else this.cache.delete(id);
        return found;
      }).finally(() => this.asking.delete(id)));
    }
    return this.#row(tool, await this.asking.get(id));
  }

  /** Every tool found on this computer and used with Cairn, asked at the same time. */
  async list() {
    const found = this.tools().filter((tool) => tool.found && SIGN_IN[tool.id]);
    return Promise.all(found.map((tool) => this.check(tool.id)));
  }

  #tool(id) {
    if (!Object.hasOwn(SIGN_IN, id)) throw new SignInError(404, 'unknown_tool', `Unknown tool ${String(id).slice(0, 40)}.`);
    return toolById(id);
  }

  #jobView(id) {
    const job = this.jobs.get(id);
    if (!job) return null;
    const { child, timer, output, ...view } = job;
    return view;
  }

  /**
   * Start the tool's own sign-in. `useCode`: with a code to type on any device. `again`: sign out first, for a tool
   * that refuses because it believes it is still signed in. Returns at once; the row's `job` says how it goes.
   */
  async start(id, { useCode = false, again = false } = {}) {
    const tool = this.#tool(id);
    const spec = SIGN_IN[id];
    const running = this.jobs.get(id);
    if (running?.state === 'waiting') {
      if (running.useCode === useCode) return this.#row(tool, { state: 'out', at: null });
      this.cancel(id); // the browser way did not work out: on to the code
    }
    const launch = this.#launch(id);
    if (!launch) throw new SignInError(409, 'tool_not_found', id === 'codex' ? 'The Codex CLI (`codex`) was not found on this computer; it holds the sign-in the adapter uses. Install it, then try again.' : `${tool.name} was not found on this computer. ${tool.install}`);
    if (useCode && !spec.code) throw new SignInError(400, 'no_code', `${tool.name} has no sign-in with a code.`);
    const args = useCode ? spec.code : spec.login;
    const job = { state: 'waiting', useCode, url: null, code: null, message: null, stillIn: false, command: [spec.commands[0], ...args].join(' '), startedAt: this.now().toISOString(), endedAt: null, child: null, timer: null, output: '' };
    this.jobs.set(id, job);
    this.cache.delete(id);
    if (again && spec.logout) await this.#run(launch, spec.logout);
    if (job.state !== 'waiting') return this.#row(tool, { state: 'out', at: null }); // cancelled meanwhile
    const end = (state, message = null) => {
      if (job.state !== 'waiting') return;
      clearTimeout(job.timer);
      Object.assign(job, { state, message, url: null, code: null, output: '', endedAt: this.now().toISOString() });
      this.cache.delete(id);
    };
    let child;
    try { child = spawnLaunch(launch, args, { cwd: this.#folder(), env: { ...this.env, NO_COLOR: '1' }, spawnImpl: this.spawnImpl }); } catch (error) { end('failed', `${tool.name} could not start (${error.code ?? 'error'}).`); return this.#row(tool, { state: 'out', at: null }); }
    job.child = child;
    this.children.add(child);
    job.timer = setTimeout(() => { end('failed', 'The sign-in was not finished within 10 minutes.'); stopTree(child); }, this.loginTimeoutMs);
    job.timer.unref?.();
    const hear = (text) => {
      if (job.state !== 'waiting') return;
      job.output = (job.output + text).slice(-OUTPUT_CAP);
      const seen = readPrompt(job.output);
      job.url ??= seen.url;
      job.code ??= seen.code;
    };
    for (const stream of [child.stdout, child.stderr]) { stream.setEncoding('utf8'); stream.on('data', hear); }
    // stdin stays open and unused: a tool that would ask something there waits for its browser instead.
    child.stdin.on('error', () => {});
    child.on('error', (error) => { this.children.delete(child); end('failed', `${tool.name} could not start (${error.code ?? 'error'}).`); });
    child.on('close', async (code) => {
      this.children.delete(child);
      if (job.state !== 'waiting') return;
      const words = lastWords(job.output);
      if (code !== 0) {
        job.stillIn = Boolean(spec.logout) && /already (?:logged|signed) in/i.test(job.output);
        end('failed', job.stillIn ? `${tool.name} says it is already signed in.` : words || `${tool.name} ended without signing in.`);
        return;
      }
      if (spec.status && spec.read(await this.#run(launch, spec.status)) === 'out') { end('failed', `${tool.name} finished, but still says it is signed out.`); return; }
      this.#remember(id, 'in');
      end('done');
    });
    return this.#row(tool, { state: 'out', at: null });
  }

  /** How a sign-in goes, without asking the tool anything while it waits for the browser. */
  async status(id) {
    const tool = this.#tool(id);
    return this.jobs.get(id)?.state === 'waiting' ? this.#row(tool, { state: 'out', at: null }) : this.check(id);
  }

  cancel(id) {
    const tool = this.#tool(id);
    const job = this.jobs.get(id);
    if (job?.state === 'waiting') {
      clearTimeout(job.timer);
      Object.assign(job, { state: 'cancelled', url: null, code: null, output: '', endedAt: this.now().toISOString() });
      if (job.child) stopTree(job.child);
    }
    return this.#row(tool, { state: 'unknown', at: null });
  }

  stopAll() {
    for (const id of this.jobs.keys()) this.cancel(id);
    for (const child of this.children) stopTree(child);
  }
}

/** The program and arguments of a tool's sign-in, for a terminal (`cairn workspace signin <tool>`). */
export function signInLaunch(id, { useCode = false, resolve = resolveLaunch } = {}) {
  const spec = Object.hasOwn(SIGN_IN, id) ? SIGN_IN[id] : null;
  if (!spec) throw new SignInError(404, 'unknown_tool', `Unknown tool ${id}. Use one of: ${Object.keys(SIGN_IN).join(', ')}.`);
  if (useCode && !spec.code) throw new SignInError(400, 'no_code', `${toolById(id).name} has no sign-in with a code.`);
  const launch = resolve(spec.commands[0], { skip: toolById(id).skip ?? null });
  if (!launch.ok) throw new SignInError(409, 'tool_not_found', `${spec.commands[0]} was not found on this computer. ${toolById(id).install}`);
  const args = useCode ? spec.code : spec.login;
  return { file: launch.file, args: [...launch.prefix, ...args], command: [spec.commands[0], ...args].join(' ') };
}
