import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test, { after } from 'node:test';
import {
  AUTO_REFRESH_MS, fetchGithubQuota, findOnPath, ghToken, GITHUB_API_HOST, GithubQuotaService, githubQuotaPath, httpsGet, parseGithubQuota, proxyFor,
} from '../core/usage/github-quota.mjs';

// Every socket this file opens is recorded and refused at once: no test reaches the network.
const attempts = [];
const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function connect(...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  attempts.push(typeof options === 'object' && options !== null ? String(options.host ?? options.path) : String(args[1]));
  process.nextTick(() => this.destroy(Object.assign(new Error('blocked by test'), { code: 'ECONNREFUSED' })));
  return this;
};
after(() => { net.Socket.prototype.connect = originalConnect; });

const TOKEN = `gho_${'FAKETOKEN0'.repeat(3)}`;
const ANSWER = {
  login: 'someone', copilot_plan: 'business', quota_reset_date_utc: '2027-01-01T00:00:00.000Z',
  quota_snapshots: { premium_interactions: { entitlement: 50000, remaining: 32477, quota_remaining: 32477.3, percent_remaining: 64.95, unlimited: false, overage_permitted: true, overage_count: 0 } },
};

test('the quota is parsed from copilot_internal/user as numbers and dates only', () => {
  const quota = parseGithubQuota(ANSWER);
  assert.equal(quota.entitlement, 50000);
  assert.equal(quota.used, 17522.7);
  assert.equal(quota.reset, '2027-01-01T00:00:00.000Z');
  assert.equal(quota.plan, 'business');
  assert.equal('login' in quota, false);
  assert.throws(() => parseGithubQuota({ quota_snapshots: {} }), /premium_interactions/);
});

test('fetch sends the gh token only to api.github.com, never returns it, and explains each failure', async () => {
  const calls = [];
  const transport = async (request) => { calls.push(request); return { status: 200, body: JSON.stringify(ANSWER) }; };
  const ok = await fetchGithubQuota({ getToken: async () => TOKEN, transport });
  assert.equal(ok.ok, true);
  assert.equal(calls[0].host, GITHUB_API_HOST);
  assert.equal(calls[0].path, '/copilot_internal/user');
  assert.equal(calls[0].headers.authorization, `token ${TOKEN}`);
  assert.equal(JSON.stringify(ok).includes(TOKEN), false);

  const reasons = await Promise.all([
    fetchGithubQuota({ getToken: async () => TOKEN, transport: async () => ({ status: 401, body: '' }) }),
    fetchGithubQuota({ getToken: async () => TOKEN, transport: async () => ({ status: 404, body: '' }) }),
    fetchGithubQuota({ getToken: async () => TOKEN, transport: async () => ({ status: 200, body: 'not json' }) }),
    fetchGithubQuota({ getToken: async () => TOKEN, transport: async () => { throw new Error(`socket hang up near ${TOKEN}`); } }),
    fetchGithubQuota({ getToken: () => ghToken({ resolve: () => null }), transport }),
    fetchGithubQuota({ getToken: () => ghToken({ resolve: () => 'gh.exe', run: (file, args, options, done) => done(Object.assign(new Error('exit 1'), { code: 1 })) }), transport }),
  ]);
  assert.match(reasons[0].error, /refused the gh token \(HTTP 401\)/);
  assert.match(reasons[1].error, /404: the undocumented endpoint may have changed/);
  assert.match(reasons[2].error, /not JSON/);
  assert.match(reasons[3].error, /network error/);
  assert.match(reasons[4].error, /not installed or not on PATH/);
  assert.match(reasons[5].error, /not signed in/);
  for (const reason of reasons) assert.equal(JSON.stringify(reason).includes(TOKEN), false, 'the token never appears in an error');
});

test('revoking while a fetch is in flight leaves no cache behind', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'cairn-gh-quota-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const service = new GithubQuotaService({ home, getToken: async () => TOKEN, transport: async () => { await gate; return { status: 200, body: JSON.stringify(ANSWER) }; } });
  const running = service.refresh();
  const revoked = service.revoke();
  release();
  const [result] = await Promise.all([running, revoked]);
  assert.equal(result.revoked, true);
  assert.equal(existsSync(githubQuotaPath(home)), false, 'the in-flight answer is not written after revoke');
  const again = await service.refresh();
  assert.equal(again.lastAttempt.ok, true, 'a later grant fetches and writes normally');
  assert.equal(existsSync(githubQuotaPath(home)), true);
});

test('the whole fetch (token and request) has one 10 s deadline', { timeout: 3000 }, async () => {
  const started = Date.now();
  const result = await fetchGithubQuota({ getToken: () => new Promise((resolve) => setTimeout(() => resolve(TOKEN), 150)), transport: () => new Promise(() => {}), timeoutMs: 300 });
  assert.equal(result.ok, false);
  assert.match(result.error, /no answer within 0\.3 s/);
  assert.ok(Date.now() - started < 1500);
  const slowToken = await fetchGithubQuota({ getToken: () => new Promise(() => {}), transport: async () => ({ status: 200, body: '{}' }), timeoutMs: 200 });
  assert.match(slowToken.error, /no answer within 0\.2 s/);
});

test('gh is found on PATH, never in the current directory', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-gh-path-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const exe = process.platform === 'win32' ? 'gh.exe' : 'gh';
  const cwd = join(root, 'project');
  const bin = join(root, 'bin');
  mkdirSync(cwd);
  mkdirSync(bin);
  writeFileSync(join(cwd, exe), 'planted');
  writeFileSync(join(bin, exe), 'real', { mode: 0o755 });
  const env = { PATH: ['.', '', cwd, bin].join(delimiter), PATHEXT: '.COM;.EXE;.BAT;.CMD' };
  assert.equal(findOnPath('gh', { env, cwd }), join(bin, exe));
  assert.equal(findOnPath('gh', { env: { PATH: ['.', cwd].join(delimiter) }, cwd }), null);
});

test('gh auth token runs the gh found on PATH, without a shell', async () => {
  let seen;
  const token = await ghToken({ resolve: () => 'C:\\Tools\\gh.exe', run: (file, args, options, done) => { seen = { file, args, options }; done(null, `${TOKEN}\n`); } });
  assert.equal(token, TOKEN);
  assert.equal(seen.file, 'C:\\Tools\\gh.exe');
  assert.deepEqual(seen.args, ['auth', 'token', '--hostname', 'github.com']);
  assert.equal(seen.options.shell, undefined);
  await assert.rejects(ghToken({ resolve: () => null, run: () => { throw new Error('must not run'); } }), /not installed or not on PATH/);
});

test('HTTPS_PROXY is honoured, NO_PROXY bypasses it, other hosts are refused', async () => {
  assert.equal(proxyFor({}, GITHUB_API_HOST), null);
  assert.equal(proxyFor({ HTTPS_PROXY: 'http://proxy.corp:8080' }, GITHUB_API_HOST).host, 'proxy.corp:8080');
  assert.equal(proxyFor({ https_proxy: 'proxy.corp:3128' }, GITHUB_API_HOST).port, '3128');
  assert.equal(proxyFor({ HTTPS_PROXY: 'http://proxy.corp:8080', NO_PROXY: 'localhost,.github.com' }, GITHUB_API_HOST), null);
  assert.equal(proxyFor({ HTTPS_PROXY: 'http://proxy.corp:8080', NO_PROXY: '*' }, GITHUB_API_HOST), null);
  assert.throws(() => proxyFor({ HTTPS_PROXY: 'socks5://proxy:1080' }, GITHUB_API_HOST), /not supported/);
  await assert.rejects(httpsGet({ host: 'example.com', path: '/', headers: {} }), /only api\.github\.com/);
});

test('the real HTTPS transport opens a connection to api.github.com only (or to the proxy)', async () => {
  attempts.length = 0;
  const direct = await fetchGithubQuota({ getToken: async () => TOKEN, env: {}, timeoutMs: 2000 });
  assert.equal(direct.ok, false);
  assert.match(direct.error, /network error/);
  assert.deepEqual([...new Set(attempts)], [GITHUB_API_HOST]);
  attempts.length = 0;
  const proxied = await fetchGithubQuota({ getToken: async () => TOKEN, env: { HTTPS_PROXY: 'http://127.0.0.1:9' }, timeoutMs: 2000 });
  assert.equal(proxied.ok, false);
  assert.deepEqual([...new Set(attempts)], ['127.0.0.1'], 'only the proxy is dialled; api.github.com goes through the tunnel');
});

test('the service caches numbers only, keeps the last good quota on failure, and refreshes on GET at most every 15 minutes', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'cairn-gh-quota-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let clock = new Date('2026-12-08T12:00:00Z');
  let answer = { status: 200, body: JSON.stringify(ANSWER) };
  let calls = 0;
  const service = new GithubQuotaService({ home, now: () => clock, getToken: async () => TOKEN, transport: async () => { calls += 1; return answer; } });
  assert.equal(service.read(), null);
  const first = await service.refresh();
  assert.equal(first.lastSuccess.quota.entitlement, 50000);
  const cached = readFileSync(githubQuotaPath(home), 'utf8');
  assert.equal(cached.includes(TOKEN) || cached.includes('someone'), false, 'no token, no login in the cache');

  answer = { status: 500, body: '' };
  clock = new Date(clock.getTime() + 60000);
  const second = await service.refresh();
  assert.equal(second.lastAttempt.ok, false);
  assert.equal(second.lastSuccess.at, first.lastSuccess.at, 'the last good quota is kept');

  assert.equal(service.schedule(false), false, 'never when not opted in');
  assert.equal(service.schedule(true), false, 'not within 15 minutes of the last attempt');
  clock = new Date(clock.getTime() + AUTO_REFRESH_MS);
  assert.equal(service.schedule(true), true);
  await new Promise((resolve) => setImmediate(resolve));
  await service.running;
  assert.equal(calls, 3);
});
