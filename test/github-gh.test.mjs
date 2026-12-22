// The GitHub CLI connection: Cairn borrows the sign-in already on the computer and never holds a token.
// Every call is a seam (no real gh, no network): what is asked, what is refused, what is never said.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createPrivateRepo, checkRepoName, ghEnv, ghStatus, newRepoUrl, runGh, scrub } from '../core/github/gh.mjs';
import { applyBrainRepoCreate, brainRepoCreatePlan } from '../core/hub/brain-remote.mjs';
import { githubView } from '../core/hub/github.mjs';

// A fake execFile: records [program, args, options] and answers from `reply(args)` ({ out } or { err, stderr }).
const fake = (reply) => {
  const calls = [];
  const run = (program, args, options, done) => {
    calls.push({ program, args, options });
    const r = reply(args);
    queueMicrotask(() => (r.err ? done(Object.assign(new Error(r.err), r.props ?? {}), '', r.stderr ?? '') : done(null, r.out ?? '', '')));
  };
  return { run, calls, locate: () => '/usr/bin/gh' };
};
const refusedWith = async (fn) => { try { await fn(); } catch (error) { return error; } return null; };

test('runGh: absolute program, no shell, childEnv without Cairn secrets, no prompt, github.com only', async () => {
  const seam = fake(() => ({ out: '{"login":"ada"}' }));
  const env = { PATH: '/bin', CAIRN_HUB_TOKEN: 'secret-run-token', GH_TOKEN: 'user-own' };
  await runGh(['api', '--hostname', 'github.com', 'user'], { run: seam.run, locate: seam.locate, env });
  const [call] = seam.calls;
  assert.equal(call.program, '/usr/bin/gh');
  assert.equal(call.options.shell, undefined, 'never a shell');
  assert.equal(call.options.env.CAIRN_HUB_TOKEN, undefined, 'a child never gets the hub token');
  assert.equal(call.options.env.GH_PROMPT_DISABLED, '1');
  assert.ok(call.options.timeout > 0);
  assert.equal(ghEnv({ CAIRN_HUB_TOKEN: 'x' }).CAIRN_HUB_TOKEN, undefined);
  const missing = await refusedWith(() => runGh(['api', 'user'], { locate: () => null }));
  assert.equal(missing.code, 'gh-missing');
});

test('ghStatus: missing, signed out, unreachable and signed in are answers, not crashes', async () => {
  assert.deepEqual(await ghStatus({ locate: () => null }).then(({ installed, signedIn }) => ({ installed, signedIn })), { installed: false, signedIn: false });
  const out = fake(() => ({ err: 'exit 4', stderr: 'To get started with GitHub CLI, please run:  gh auth login' }));
  const signedOut = await ghStatus({ run: out.run, locate: out.locate });
  assert.equal(signedOut.installed, true);
  assert.equal(signedOut.signedIn, false);
  assert.match(signedOut.hint, /gh auth login/);
  const offline = fake(() => ({ err: 'x', stderr: 'dial tcp: lookup api.github.com: no such host' }));
  const down = await ghStatus({ run: offline.run, locate: offline.locate });
  assert.equal(down.unreachable, true);
  assert.equal(down.signedIn, false);
  const ok = fake(() => ({ out: '{"login":"ada","id":1}' }));
  const me = await ghStatus({ run: ok.run, locate: ok.locate });
  assert.deepEqual({ signedIn: me.signedIn, login: me.login, host: me.host }, { signedIn: true, login: 'ada', host: 'github.com' });
  assert.deepEqual(ok.calls[0].args, ['api', '--hostname', 'github.com', 'user']);
  const odd = fake(() => ({ out: '{"login":"-bad login"}' }));
  assert.equal((await ghStatus({ run: odd.run, locate: odd.locate })).signedIn, false, 'a login that is not a login is not trusted');
});

test('createPrivateRepo: private, empty, fixed arguments; a public answer is a hard failure; names are checked first', async () => {
  const seam = fake(() => ({ out: JSON.stringify({ full_name: 'ada/my-brain', private: true, html_url: 'https://github.com/ada/my-brain' }) }));
  const made = await createPrivateRepo({ name: 'my-brain', description: 'Private backup\nof a brain' }, { run: seam.run, locate: seam.locate });
  assert.equal(made.url, 'https://github.com/ada/my-brain.git');
  const args = seam.calls[0].args;
  assert.deepEqual(args.slice(0, 5), ['api', '--hostname', 'github.com', '-X', 'POST']);
  assert.ok(args.includes('private=true') && args.includes('auto_init=false'));
  assert.ok(args.includes('description=Private backup of a brain'), 'control characters are folded');
  const loose = fake(() => ({ out: JSON.stringify({ full_name: 'ada/my-brain', private: false }) }));
  assert.equal((await refusedWith(() => createPrivateRepo({ name: 'my-brain' }, { run: loose.run, locate: loose.locate }))).code, 'gh-public');
  for (const bad of ['', '-x', '..', 'a b', 'x.git', 'a/b', '--flag']) {
    assert.equal(await refusedWith(() => checkRepoName(bad)).then((e) => e.code), 'gh-name', `${JSON.stringify(bad)} is refused`);
  }
  const taken = fake(() => ({ err: 'x', stderr: 'gh: Repository creation failed. (HTTP 422) name already exists on this account' }));
  assert.equal((await refusedWith(() => createPrivateRepo({ name: 'my-brain' }, { run: taken.run, locate: taken.locate }))).code, 'gh-exists');
  const noScope = fake(() => ({ err: 'x', stderr: 'HTTP 403: Resource not accessible by personal access token' }));
  assert.equal((await refusedWith(() => createPrivateRepo({ name: 'my-brain' }, { run: noScope.run, locate: noScope.locate }))).code, 'gh-denied');
});

test('a token never reaches a message', async () => {
  const token = ['ghp', 'A'.repeat(36)].join('_');
  assert.doesNotMatch(scrub(`failed with ${token} and Authorization: Bearer ${token}`), /ghp_/);
  const leaky = fake(() => ({ err: 'x', stderr: `weird failure for ${token}` }));
  const error = await refusedWith(() => runGh(['api', 'user'], { run: leaky.run, locate: leaky.locate }));
  assert.equal(error.code, 'gh-failed');
  assert.doesNotMatch(error.message, /ghp_/);
});

test('newRepoUrl: a prefilled private repository page, only a clean name', () => {
  const url = new URL(newRepoUrl({ name: 'my-brain', description: 'Private backup' }));
  assert.equal(url.origin + url.pathname, 'https://github.com/new');
  assert.equal(url.searchParams.get('visibility'), 'private');
  assert.equal(url.searchParams.get('name'), 'my-brain');
  assert.equal(new URL(newRepoUrl({ name: '../evil' })).searchParams.get('name'), null);
});

test('githubView answers for the screen without a token and says what to do when signed out', async () => {
  const signedIn = await githubView({ seams: { status: async () => ({ installed: true, signedIn: true, login: 'ada', host: 'github.com', hint: null }) } });
  assert.equal(signedIn.data.gh.login, 'ada');
  assert.deepEqual(signedIn.notes, []);
  const out = await githubView({ seams: { status: async () => ({ installed: false, signedIn: false, login: null, host: 'github.com', hint: 'not installed' }) } });
  assert.deepEqual(out.notes, ['not installed']);
  assert.equal(out.data.links.install, 'https://cli.github.com');
  assert.doesNotMatch(JSON.stringify(out), /token/i);
});

test('brain-remote create: preview writes nothing; apply makes the repository, then ties the brain', async (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-gh-create-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const path = join(sandbox, 'my-brain');
  mkdirSync(join(path, '_brain'), { recursive: true });
  writeFileSync(join(path, '_brain', 'config.json'), '{}');
  execFileSync('git', ['init', '-q', path]);
  const brain = { id: 'own', path, access: 'write' };
  const calls = [];
  const gh = {
    status: async () => ({ installed: true, signedIn: true, login: 'ada', host: 'github.com' }),
    repoInfo: async () => null,
    createRepo: async (input) => { calls.push(input); return { owner: 'ada', name: input.name, path: `ada/${input.name}`, url: `https://github.com/ada/${input.name}.git`, htmlUrl: `https://github.com/ada/${input.name}`, private: true }; },
  };
  const plan = await brainRepoCreatePlan(brain, {}, { gh });
  assert.deepEqual(plan.create, { owner: 'ada', name: 'my-brain', private: true, description: 'Private backup of a Cairn brain' });
  assert.equal(plan.repo.url, 'https://github.com/ada/my-brain.git');
  assert.equal(calls.length, 0, 'a preview creates nothing on GitHub');
  assert.ok(plan.notes.some((note) => /never sees or keeps your GitHub token/.test(note)));
  assert.match(plan.command, /^gh api .*private=true/);
  const result = await applyBrainRepoCreate(plan, { gh });
  assert.equal(result.created, true);
  assert.equal(result.repository, 'ada/my-brain');
  assert.deepEqual(calls.map((c) => c.name), ['my-brain']);
  assert.equal(execFileSync('git', ['-C', path, 'remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim(), 'https://github.com/ada/my-brain.git');
  assert.equal(existsSync(join(path, '.git')), true);

  // Refusals come before anything is made.
  const code = async (fn) => (await refusedWith(fn)).code;
  const other = join(sandbox, 'other');
  mkdirSync(join(other, '_brain'), { recursive: true });
  const fresh = { id: 'own', path: other, access: 'write' };
  assert.equal(await code(() => brainRepoCreatePlan(fresh, {}, { gh: { ...gh, status: async () => ({ installed: false, signedIn: false, hint: 'no gh' }) } })), 'gh_missing');
  assert.equal(await code(() => brainRepoCreatePlan(fresh, {}, { gh: { ...gh, status: async () => ({ installed: true, signedIn: false, hint: 'sign in' }) } })), 'gh_signed_out');
  assert.equal(await code(() => brainRepoCreatePlan(fresh, {}, { gh: { ...gh, repoInfo: async () => ({ fullName: 'ada/other', private: true, empty: true }) } })), 'repo_exists');
  assert.equal(await code(() => brainRepoCreatePlan({ ...fresh, access: 'read' }, {}, { gh })), 'refused');
  assert.equal(await code(() => brainRepoCreatePlan(brain, { name: 'another' }, { gh })), 'remote_exists', 'a brain already tied to a remote keeps it');
  assert.equal((await brainRepoCreatePlan(brain, {}, { gh })).unchanged, true, 'the same repository again changes nothing');
  assert.equal(calls.length, 1, 'nothing more was made');

  // The repository was made but the remote could not be set: the message says where it is.
  const broken = await brainRepoCreatePlan(fresh, { name: 'second' }, { gh });
  const failing = await refusedWith(() => applyBrainRepoCreate(broken, { gh, git: () => { throw new Error('boom'); } }));
  assert.equal(failing.code, 'git_failed');
  assert.match(failing.message, /ada\/second was made on GitHub/);
});

test('hub: GET /api/github and brain-remote create (preview, refusals, apply) go through the guarded routes', async (t) => {
  const { createHub } = await import('../core/hub/server.mjs');
  const { request } = await import('node:http');
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-gh-hub-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const home = join(sandbox, '.cairn');
  const vault = join(sandbox, 'my-brain');
  mkdirSync(home, { recursive: true });
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), '{"vault_id":"life","owner":"t","schema_version":2}');
  execFileSync('git', ['init', '-q', vault]);
  const ui = join(sandbox, 'ui');
  mkdirSync(ui, { recursive: true });
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
  const roots = { copilot: join(sandbox, 'no-copilot'), kiro: join(sandbox, 'no-kiro'), vscode: join(sandbox, 'no-vscode') };
  const made = [];
  const gh = {
    status: async () => ({ installed: true, signedIn: true, login: 'ada', host: 'github.com', hint: null }),
    repoInfo: async () => null,
    createRepo: async ({ name }) => { made.push(name); return { owner: 'ada', name, path: `ada/${name}`, url: `https://github.com/ada/${name}.git`, htmlUrl: `https://github.com/ada/${name}`, private: true }; },
  };
  const hub = createHub({ home, vault, roots, uiDir: ui, ledgerPath: join(home, 'usage', 'ledger.jsonl'), brainRepos: { gh } });
  await hub.warm();
  const { port } = await hub.listen(0);
  const call = (method, path, body, token = hub.token) => new Promise((resolvePromise, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...(token ? { 'x-cairn-token': token } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolvePromise({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
  try {
    assert.equal((await call('GET', '/api/github', undefined, null)).status, 403, 'the account name needs the hub token');
    const view = await call('GET', '/api/github');
    assert.equal(view.status, 200);
    assert.equal(view.json.data.gh.login, 'ada');
    assert.equal((await call('POST', '/api/actions/brain-remote', { id: 'own', create: true, repo: 'ada/x', preview: true })).status, 400, 'create and repo are exclusive');
    assert.equal((await call('POST', '/api/actions/brain-remote', { id: 'own', name: 'x', repo: 'ada/x', preview: true })).status, 400, 'name goes with create');
    assert.equal((await call('POST', '/api/actions/brain-remote', { id: 'own', create: 'yes', preview: true })).status, 400);
    const preview = await call('POST', '/api/actions/brain-remote', { id: 'own', create: true, name: 'my-brain', preview: true });
    assert.equal(preview.status, 200, JSON.stringify(preview.json));
    assert.equal(preview.json.data.plan.create.owner, 'ada');
    assert.deepEqual(made, [], 'the preview made nothing');
    const applied = await call('POST', '/api/actions/brain-remote', { id: 'own', create: true, name: 'my-brain' });
    assert.equal(applied.status, 200, JSON.stringify(applied.json));
    assert.equal(applied.json.data.result.created, true);
    assert.deepEqual(made, ['my-brain']);
    assert.equal(execFileSync('git', ['-C', vault, 'remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim(), 'https://github.com/ada/my-brain.git');
    const again = await call('POST', '/api/actions/brain-remote', { id: 'own', create: true, name: 'another' });
    assert.equal(again.status, 409);
    assert.equal(again.json.error.code, 'remote_exists');
    assert.deepEqual(made, ['my-brain'], 'nothing more was made');
  } finally {
    await hub.close();
  }
});
