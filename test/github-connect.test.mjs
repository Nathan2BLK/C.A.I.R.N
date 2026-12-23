// GitHub from the Brains screen: the list of repositories to choose from, and signing the GitHub CLI in.
// No real gh and no network: the list runs through a fake execFile, the sign-in through a small Node script
// that prints what `gh auth login --web` prints when it has no terminal (checked with gh 2.89).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { listRepos } from '../core/github/gh.mjs';
import { GithubSignIn } from '../core/github/signin.mjs';
import { canMakeBackup, connectModel, repoChoices } from '../hub/ui/lib/model-github.mjs';

const refusedWith = async (fn) => { try { await fn(); } catch (error) { return error; } return null; };
const until = async (check, what) => {
  for (let i = 0; i < 200; i += 1) { if (await check()) return; await new Promise((done) => setTimeout(done, 25)); }
  assert.fail(`timed out: ${what}`);
};
const fakeRun = (reply) => {
  const calls = [];
  return { calls, locate: () => '/usr/bin/gh', run: (program, args, options, done) => { calls.push({ program, args, options }); const r = reply(args); queueMicrotask(() => (r.err ? done(new Error(r.err), '', r.stderr ?? '') : done(null, r.out, ''))); } };
};
const repo = (full, more = {}) => ({ full_name: full, private: true, pushed_at: '2026-12-01T10:00:00Z', description: 'words nobody asked for', permissions: { push: true }, archived: false, ...more });

const PROMPT = '! First copy your one-time code: ABCD-1234\\nOpen this URL to continue in your web browser: https://github.com/login/device\\n';
/** A stand-in for gh: the script runs in a real child process, the asked program and arguments are kept. */
const fakeLogin = (script) => {
  const calls = [];
  return { calls, spawnImpl: (file, args, options) => { calls.push({ file, args, options }); return spawn(process.execPath, ['-e', script], options); } };
};
const service = (t, script, more = {}) => {
  const seam = fakeLogin(script);
  const login = new GithubSignIn({ locate: () => '/usr/bin/gh', env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, CAIRN_HUB_TOKEN: 'run-secret' }, cwd: tmpdir(), spawnImpl: seam.spawnImpl, ...more });
  t.after(() => login.stop());
  return { login, calls: seam.calls };
};

test('listRepos: newest first, only what the list shows, and it says when GitHub holds more', async () => {
  const seam = fakeRun(() => ({ out: JSON.stringify([
    repo('ada/life-brain'),
    repo('team/wiki', { private: false, permissions: { push: false } }),
    repo('ada/old', { archived: true }),
    { full_name: '../../evil', private: true },
    { full_name: 'ada/odd', private: 'yes', pushed_at: 'yesterday', permissions: null },
  ]) }));
  const { repos, more } = await listRepos({ run: seam.run, locate: seam.locate });
  assert.deepEqual(repos, [
    { name: 'ada/life-brain', private: true, pushedAt: '2026-12-01T10:00:00Z', canPush: true, archived: false },
    { name: 'team/wiki', private: false, pushedAt: '2026-12-01T10:00:00Z', canPush: false, archived: false },
    { name: 'ada/old', private: true, pushedAt: '2026-12-01T10:00:00Z', canPush: false, archived: true },
    { name: 'ada/odd', private: false, pushedAt: null, canPush: false, archived: false },
  ]);
  assert.equal(more, false);
  const { args } = seam.calls[0];
  assert.deepEqual(args.slice(0, 3), ['api', '--hostname', 'github.com']);
  assert.match(args.at(-1), /^user\/repos\?.*sort=pushed.*per_page=100/);
  assert.ok(!args.includes('-X'), 'a read, nothing else');
  const full = fakeRun(() => ({ out: JSON.stringify(Array.from({ length: 100 }, (_, i) => repo(`ada/r${i}`))) }));
  assert.equal((await listRepos({ run: full.run, locate: full.locate })).more, true);
  const out = fakeRun(() => ({ err: 'x', stderr: 'HTTP 401: Bad credentials' }));
  assert.equal((await refusedWith(() => listRepos({ run: out.run, locate: out.locate }))).code, 'gh-signed-out');
  const odd = fakeRun(() => ({ out: '{"message":"hello"}' }));
  assert.equal((await refusedWith(() => listRepos({ run: odd.run, locate: odd.locate }))).code, 'gh-failed');
});

test('GitHub sign-in: fixed command, the code and GitHub’s own page are shown, both gone once it is done', async (t) => {
  const { login, calls } = service(t, `process.stderr.write('${PROMPT}'); setTimeout(() => process.exit(0), 400)`);
  assert.equal(login.view(), null);
  assert.equal(login.start().state, 'waiting');
  assert.equal(calls[0].file, '/usr/bin/gh');
  assert.deepEqual(calls[0].args, ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web']);
  assert.ok(!calls[0].options.shell);
  assert.equal(calls[0].options.env.CAIRN_HUB_TOKEN, undefined);
  await until(() => login.view().code, 'the code');
  assert.deepEqual({ url: login.view().url, code: login.view().code }, { url: 'https://github.com/login/device', code: 'ABCD-1234' });
  assert.equal(login.start().state, 'waiting', 'a second press joins the sign-in under way');
  assert.equal(calls.length, 1);
  await until(() => login.view().state !== 'waiting', 'the end');
  assert.deepEqual(login.view(), { state: 'done', url: null, code: null, message: null });
});

test('GitHub sign-in: only GitHub’s device page is ever offered', async (t) => {
  const { login } = service(t, `process.stderr.write('Your code: ABCD-1234\\nOpen https://evil.example/login/device\\n'); setTimeout(() => {}, 5000)`);
  login.start();
  await until(() => login.view().code, 'the code');
  assert.equal(login.view().url, 'https://github.com/login/device');
});

test('GitHub sign-in: a failure is said without any token, a cancel stops the program', async (t) => {
  const token = ['gho', 'B'.repeat(36)].join('_');
  const failing = service(t, `process.stderr.write('${PROMPT}error: ${token} was refused\\n'); process.exit(1)`).login;
  failing.start();
  await until(() => failing.view().state === 'failed', 'the failure');
  assert.match(failing.view().message, /was refused/);
  assert.ok(!JSON.stringify(failing.view()).includes(token));
  const waiting = service(t, `process.stderr.write('${PROMPT}'); setTimeout(() => {}, 60000)`);
  waiting.login.start();
  await until(() => waiting.login.view().code, 'the code');
  assert.deepEqual(waiting.login.cancel(), { state: 'cancelled', url: null, code: null, message: null });
  assert.equal(waiting.login.start().state, 'waiting', 'it can start again');
  assert.equal(waiting.calls.length, 2);
  const slow = service(t, `setTimeout(() => {}, 60000)`, { timeoutMs: 60 }).login;
  slow.start();
  await until(() => slow.view().state === 'failed', 'the time limit');
  assert.match(slow.view().message, /not finished/);
});

test('GitHub sign-in: the last words of a failed sign-in never carry the one-time code', async (t) => {
  const { login } = service(t, "process.stderr.write('error: code ABCD-1234 has expired'); process.exitCode = 1");
  login.start();
  await until(() => login.view().state === 'failed', 'the failure');
  assert.match(login.view().message, /has expired/);
  assert.doesNotMatch(login.view().message, /ABCD|1234/);
});

test('GitHub sign-in: refused when gh is missing, or when a token of the environment decides', async (t) => {
  assert.equal((await refusedWith(() => new GithubSignIn({ locate: () => null }).start())).code, 'gh-missing');
  const { login, calls } = service(t, '', { env: { GH_TOKEN: 'x' } });
  const refused = await refusedWith(() => login.start());
  assert.equal(refused.code, 'gh-env-token');
  assert.match(refused.message, /GH_TOKEN/);
  assert.equal(calls.length, 0);
});

test('hub: repositories and the sign-in need the token, and nothing of them is written to disk', async (t) => {
  const { createHub } = await import('../core/hub/server.mjs');
  const { request } = await import('node:http');
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-gh-connect-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const home = join(sandbox, '.cairn');
  const ui = join(sandbox, 'ui');
  mkdirSync(home); mkdirSync(ui);
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
  const roots = { copilot: join(sandbox, 'no-copilot'), kiro: join(sandbox, 'no-kiro'), vscode: join(sandbox, 'no-vscode') };
  const { spawnImpl } = fakeLogin(`process.stderr.write('${PROMPT}'); setTimeout(() => {}, 60000)`);
  let asked = 0;
  const gh = { locate: () => '/usr/bin/gh', spawnImpl, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }, listRepos: async () => { asked += 1; return { repos: [{ name: 'ada/private-thing', private: true, pushedAt: null, canPush: true, archived: false }], more: false }; } };
  const hub = createHub({ home, vault: null, roots, uiDir: ui, ledgerPath: join(home, 'usage', 'ledger.jsonl'), brainRepos: { gh } });
  const { port } = await hub.listen(0);
  const call = (method, path, body, token = hub.token) => new Promise((done, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...(token ? { 'x-cairn-token': token } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => done({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  try {
    for (const [method, path] of [['GET', '/api/github/repos'], ['GET', '/api/github/signin'], ['POST', '/api/github/signin'], ['POST', '/api/github/signin/cancel']]) {
      assert.equal((await call(method, path, method === 'POST' ? {} : undefined, null)).status, 403, `${method} ${path}`);
    }
    assert.equal(asked, 0);
    const list = await call('GET', '/api/github/repos');
    assert.equal(list.status, 200, JSON.stringify(list.json));
    assert.equal(list.json.data.repos[0].name, 'ada/private-thing');
    assert.equal((await call('GET', '/api/github/signin')).json.data.signin, null);
    assert.equal((await call('POST', '/api/github/signin', { command: 'x' })).status, 400, 'the command is Cairn’s: nothing can be passed');
    assert.equal((await call('POST', '/api/github/signin', {})).json.data.signin.state, 'waiting');
    await until(async () => (await call('GET', '/api/github/signin')).json.data.signin.code === 'ABCD-1234', 'the code');
    const kept = readdirSync(home, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => readFileSync(join(e.parentPath ?? e.path, e.name), 'utf8')).join('\n');
    assert.doesNotMatch(kept, /ABCD-1234|private-thing/);
    assert.equal((await call('POST', '/api/github/signin/cancel', {})).json.data.signin.state, 'cancelled');
  } finally { await hub.close(); }
});

test('screen: the list is filtered by every word, says what each one allows, and names what it does not show', () => {
  const env = { data: { more: true, repos: [
    { name: 'ada/life-brain', private: true, pushedAt: '2026-12-20T10:00:00Z', canPush: true, archived: false },
    { name: 'team/wiki', private: false, pushedAt: null, canPush: false, archived: false },
    { name: 'ada/old-brain', private: true, pushedAt: '2020-01-01T10:00:00Z', canPush: false, archived: true },
  ] } };
  const all = repoChoices(env, '', { now: new Date('2026-12-23T10:00:00Z') });
  assert.deepEqual(all.rows.map((r) => [r.name, r.tags]), [['ada/life-brain', ['Private']], ['team/wiki', ['Public', 'Read only']], ['ada/old-brain', ['Private', 'Archived']]]);
  assert.equal(all.rows[0].when, '3\u00a0d ago');
  assert.equal(all.rows[1].when, null);
  assert.match(all.note, /100 .*type the name/i);
  assert.deepEqual(repoChoices(env, 'BRAIN ada').rows.map((r) => r.name), ['ada/life-brain', 'ada/old-brain']);
  const none = repoChoices(env, 'nothing');
  assert.equal(none.rows.length, 0);
  assert.match(none.empty, /nothing/);
  assert.match(repoChoices({ data: { repos: [], more: false } }, '').empty, /no repository/i);
  const many = repoChoices({ data: { more: false, repos: Array.from({ length: 60 }, (_, i) => ({ name: `ada/r${i}`, private: true })) } }, '');
  assert.equal(many.rows.length, 30);
  assert.match(many.note, /30 more/);
});

test('screen: signed in, signing in, signed out, missing and unreachable are five different states', () => {
  const env = (gh) => ({ data: { gh } });
  assert.equal(connectModel(null, null).state, 'loading');
  assert.deepEqual(connectModel(env({ installed: true, signedIn: true, login: 'ada' }), null), { state: 'in', login: 'ada', text: 'Signed in to GitHub as ada, through the GitHub CLI on this computer.' });
  assert.equal(connectModel(env({ installed: false, signedIn: false, hint: 'x' }), null).state, 'missing');
  const down = connectModel(env({ installed: true, signedIn: false, unreachable: true, hint: 'GitHub could not be reached.' }), null);
  assert.deepEqual([down.state, down.text], ['unreachable', 'GitHub could not be reached.']);
  assert.equal(connectModel(env({ installed: true, signedIn: false }), null).state, 'out');
  const waiting = connectModel(env({ installed: true, signedIn: false }), { state: 'waiting', code: 'ABCD-1234', url: 'https://github.com/login/device', message: null });
  assert.deepEqual([waiting.state, waiting.code, waiting.url], ['waiting', 'ABCD-1234', 'https://github.com/login/device']);
  const failed = connectModel(env({ installed: true, signedIn: false }), { state: 'failed', message: 'It was refused.' });
  assert.equal(failed.state, 'out');
  assert.match(failed.text, /It was refused\./);
});

test('screen: "make it for me" is offered only for a brain you edit here that has no repository yet', () => {
  const brain = { reachable: true, editable: { card: true }, sync: { remote: null, repository: null } };
  assert.equal(canMakeBackup(brain), true);
  for (const change of [{ reachable: false }, { editable: { card: false } }, { sync: null }, { sync: { remote: 'https://x/y', repository: null } }, { sync: { remote: null, repository: { name: 'big' } } }]) {
    assert.equal(canMakeBackup({ ...brain, ...change }), false, JSON.stringify(change));
  }
});
