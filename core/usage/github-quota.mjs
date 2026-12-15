// Opt-in Copilot quota from GitHub (copilot_internal/user, an undocumented API). Off by default:
// the hub calls it only after the user granted access in the hub (usage-quota-access action), on an
// explicit refresh or at most every 15 minutes. The token of the signed-in GitHub CLI is read with
// `gh auth token` at call time, sent only to api.github.com over HTTPS, and never stored or logged.
// Only the quota numbers are cached, in ~/.cairn/usage/github-quota.json.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import tls from 'node:tls';
import { safeHomePath } from '../security/home-path.mjs';

export const GITHUB_API_HOST = 'api.github.com';
export const GITHUB_QUOTA_PATH = '/copilot_internal/user';
export const GITHUB_QUOTA_SCHEMA = 'cairn.github-quota/1';
export const AUTO_REFRESH_MS = 15 * 60000;
export const TIMEOUT_MS = 10000;
const MAX_BODY = 1024 * 1024;

export const githubQuotaPath = (home) => join(resolve(home), 'usage', 'github-quota.json');

class QuotaError extends Error {}

/**
 * The absolute path of an executable found on PATH, or null. Relative PATH entries ('.', '') and the
 * current directory are skipped, so a planted gh.exe in the project folder is never run. On Windows
 * only .exe and .com are accepted (a .cmd or .bat would need a shell).
 */
export function findOnPath(name, { env = process.env, cwd = process.cwd(), platform = process.platform } = {}) {
  const here = resolve(cwd).toLowerCase();
  const dirs = String(env.PATH ?? env.Path ?? '').split(delimiter).filter((dir) => dir && isAbsolute(dir) && resolve(dir).toLowerCase() !== here);
  const names = platform === 'win32' ? ['.exe', '.com'].map((ext) => `${name}${ext}`) : [name];
  for (const dir of dirs) {
    for (const file of names) {
      const path = join(dir, file);
      try {
        if (statSync(path).isFile()) return path;
      } catch {
        // not here
      }
    }
  }
  return null;
}

/** The gh CLI token, read at call time from the gh found on PATH. Errors never carry the command output. */
export function ghToken({ timeoutMs = 5000, run = execFile, resolve: locate = () => findOnPath('gh') } = {}) {
  const gh = locate();
  if (!gh) return Promise.reject(new QuotaError('the GitHub CLI (gh) is not installed or not on PATH'));
  return new Promise((resolvePromise, reject) => {
    run(gh, ['auth', 'token', '--hostname', 'github.com'], { timeout: timeoutMs, windowsHide: true, encoding: 'utf8' }, (error, stdout) => {
      if (error) {
        reject(new QuotaError(error.code === 'ENOENT' ? 'the GitHub CLI (gh) is not installed or not on PATH'
          : error.killed ? 'gh auth token timed out' : 'gh is not signed in to github.com (run gh auth login)'));
        return;
      }
      const token = String(stdout ?? '').trim();
      if (!token || /\s/.test(token)) reject(new QuotaError('gh returned no token (run gh auth login)'));
      else resolvePromise(token);
    });
  });
}

/** The HTTPS proxy to use for `host` from HTTPS_PROXY / ALL_PROXY, honouring NO_PROXY; null for direct. */
export function proxyFor(env, host) {
  const raw = env.HTTPS_PROXY ?? env.https_proxy ?? env.ALL_PROXY ?? env.all_proxy;
  if (!raw) return null;
  const skip = String(env.NO_PROXY ?? env.no_proxy ?? '').split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
  if (skip.some((item) => item === '*' || host === item.replace(/^\./, '') || host.endsWith(`.${item.replace(/^\./, '')}`))) return null;
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`);
  } catch {
    throw new QuotaError('HTTPS_PROXY is not a valid URL');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new QuotaError(`HTTPS_PROXY protocol ${url.protocol} is not supported (use http or https)`);
  return url;
}

/**
 * GET over HTTPS to api.github.com only (any other host is refused), through the proxy when one is
 * set (CONNECT tunnel; the request and its headers travel inside TLS to api.github.com). No redirect
 * is followed. Resolves { status, body }.
 */
export function httpsGet({ host, path, headers, timeoutMs = TIMEOUT_MS, env = process.env }) {
  if (host !== GITHUB_API_HOST) return Promise.reject(new QuotaError(`refused: only ${GITHUB_API_HOST} may be called`));
  const get = (extra = {}) => new Promise((resolvePromise, reject) => {
    const req = https.request({ host, port: 443, path, method: 'GET', headers, agent: false, servername: host, timeout: timeoutMs, ...extra }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY) req.destroy(new QuotaError('response too large'));
        else chunks.push(chunk);
      });
      res.on('end', () => resolvePromise({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new QuotaError(`no answer within ${timeoutMs / 1000} s`)));
    req.on('error', reject);
    req.end();
  });
  let proxy;
  try {
    proxy = proxyFor(env, host);
  } catch (error) {
    return Promise.reject(error);
  }
  if (!proxy) return get();
  return new Promise((resolvePromise, reject) => {
    const client = proxy.protocol === 'https:' ? https : http;
    const auth = proxy.username ? { 'proxy-authorization': `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}` } : {};
    const connect = client.request({
      host: proxy.hostname, port: proxy.port || (proxy.protocol === 'https:' ? 443 : 80), method: 'CONNECT',
      path: `${host}:443`, headers: { host: `${host}:443`, ...auth }, agent: false, timeout: timeoutMs,
    });
    connect.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new QuotaError(`the proxy refused the tunnel (HTTP ${res.statusCode})`));
        return;
      }
      get({ createConnection: () => tls.connect({ socket, servername: host }) }).then(resolvePromise, reject);
    });
    connect.on('timeout', () => connect.destroy(new QuotaError(`the proxy did not answer within ${timeoutMs / 1000} s`)));
    connect.on('error', reject);
    connect.end();
  });
}

const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** The premium_interactions quota from a copilot_internal/user answer (numbers and dates only). */
export function parseGithubQuota(json) {
  const premium = json?.quota_snapshots?.premium_interactions;
  if (!premium || typeof premium !== 'object') throw new QuotaError('the answer has no premium_interactions quota (the undocumented API may have changed)');
  const entitlement = finite(premium.entitlement);
  const remaining = finite(premium.quota_remaining) ?? finite(premium.remaining);
  const overage = finite(premium.overage_count) ?? 0;
  const reset = typeof json.quota_reset_date_utc === 'string' ? json.quota_reset_date_utc
    : typeof json.quota_reset_date === 'string' ? `${json.quota_reset_date}T00:00:00.000Z` : null;
  return {
    entitlement,
    remaining,
    used: entitlement !== null && remaining !== null ? Math.max(0, entitlement - Math.max(remaining, 0)) + overage : null,
    percentRemaining: finite(premium.percent_remaining),
    unlimited: premium.unlimited === true,
    overagePermitted: premium.overage_permitted === true,
    overageCount: overage,
    reset: reset && Number.isFinite(new Date(reset).getTime()) ? new Date(reset).toISOString() : null,
    plan: typeof json.copilot_plan === 'string' && /^[\w-]{1,40}$/.test(json.copilot_plan) ? json.copilot_plan : null,
  };
}

function scrub(message, token) {
  const text = String(message ?? 'unknown error');
  return token ? text.split(token).join('<token>') : text;
}

/**
 * One fetch. Never throws; returns { ok, at, quota? , error? }. The token lives only in this call.
 * One deadline (timeoutMs, 10 s) covers reading the token and the request, proxy tunnel included.
 */
export async function fetchGithubQuota({ getToken = ghToken, transport = httpsGet, env = process.env, now = () => new Date(), timeoutMs = TIMEOUT_MS } = {}) {
  const at = now().toISOString();
  const deadline = Date.now() + timeoutMs;
  const left = () => Math.max(1, deadline - Date.now());
  const within = (promise) => new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => reject(new QuotaError(`no answer within ${timeoutMs / 1000} s`)), left());
    promise.then((value) => { clearTimeout(timer); resolvePromise(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
  let token = null;
  try {
    token = await within(Promise.resolve().then(() => getToken()));
    const response = await within(Promise.resolve().then(() => transport({
      host: GITHUB_API_HOST,
      path: GITHUB_QUOTA_PATH,
      headers: { authorization: `token ${token}`, accept: 'application/json', 'user-agent': 'cairn-hub' },
      timeoutMs: left(),
      env,
    })));
    if (response.status === 401 || response.status === 403) throw new QuotaError(`GitHub refused the gh token (HTTP ${response.status}); run gh auth login`);
    if (response.status === 404) throw new QuotaError('GitHub answered 404: the undocumented endpoint may have changed');
    if (response.status < 200 || response.status >= 300) throw new QuotaError(`GitHub answered HTTP ${response.status}`);
    let json;
    try {
      json = JSON.parse(response.body);
    } catch {
      throw new QuotaError('GitHub answered with something that is not JSON');
    }
    return { ok: true, at, quota: parseGithubQuota(json) };
  } catch (error) {
    const known = error instanceof QuotaError;
    return { ok: false, at, error: scrub(known ? error.message : `network error: ${error.code ?? error.message}`, token) };
  } finally {
    token = null;
  }
}

/** Last attempt and last success, numbers only. */
export function readGithubQuota(home) {
  const path = githubQuotaPath(home);
  if (!existsSync(path)) return null;
  try {
    const value = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
    return value?.schema === GITHUB_QUOTA_SCHEMA ? value : null;
  } catch {
    return null;
  }
}

function writeGithubQuota(home, value) {
  const path = safeHomePath(home, githubQuotaPath(home));
  mkdirSync(dirname(path), { recursive: true });
  const temporary = safeHomePath(home, `${path}.tmp-${process.pid}`);
  try {
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

export function clearGithubQuota(home) {
  rmSync(safeHomePath(home, githubQuotaPath(home)), { force: true });
}

/**
 * The hub's GitHub quota reader: one fetch at a time, automatic refresh at most every 15 minutes
 * (failures included), explicit refresh on demand. Reads and writes only the numbers cache.
 */
export class GithubQuotaService {
  constructor({ home, now = () => new Date(), fetch = fetchGithubQuota, getToken, transport, env } = {}) {
    this.home = home;
    this.now = now;
    this.fetch = () => fetch({ now, ...(getToken ? { getToken } : {}), ...(transport ? { transport } : {}), ...(env ? { env } : {}) });
    this.running = null;
    // Bumped by revoke(): a fetch that started before it never writes its answer.
    this.generation = 0;
  }

  read() {
    return readGithubQuota(this.home);
  }

  refresh() {
    if (this.running) return this.running;
    const generation = this.generation;
    this.running = (async () => {
      const result = await this.fetch();
      if (generation !== this.generation) return { revoked: true, lastAttempt: { at: result.at, ok: false, error: 'access was revoked during the fetch' }, lastSuccess: null };
      const previous = this.read();
      const value = {
        schema: GITHUB_QUOTA_SCHEMA,
        lastAttempt: { at: result.at, ok: result.ok, error: result.ok ? null : result.error },
        lastSuccess: result.ok ? { at: result.at, quota: result.quota } : previous?.lastSuccess ?? null,
      };
      writeGithubQuota(this.home, value);
      return value;
    })().finally(() => { this.running = null; });
    return this.running;
  }

  /** Turns access off: no running fetch can write any more, then the cache is deleted. */
  async revoke() {
    this.generation += 1;
    if (this.running) await this.running.catch(() => {});
    clearGithubQuota(this.home);
  }

  // Called on GET: refreshes in the background when allowed and the last attempt is 15 minutes old.
  schedule(enabled) {
    if (!enabled || this.running) return false;
    const last = this.read()?.lastAttempt?.at;
    if (last && this.now().getTime() - new Date(last).getTime() < AUTO_REFRESH_MS) return false;
    setImmediate(() => { this.refresh().catch(() => {}); });
    return true;
  }
}
