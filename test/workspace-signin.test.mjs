// Sign-in of the agent CLIs (core/workspace/signin.mjs): what each tool says, the tool's own login run from Cairn,
// and what the screens say about it. The CLIs are replaced by test/fixtures/workspace/fake-login.mjs.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runWorkspace } from '../cli/commands/workspace.mjs';
import { createWorkspaceRoutes } from '../core/hub/workspace-routes.mjs';
import { isSignedOutError } from '../core/workspace/signed-out.mjs';
import { lastWords, readPrompt, SIGN_IN, SignInService, signInLaunch } from '../core/workspace/signin.mjs';
import { signedOutTools, signInRow, signInSummary } from '../hub/ui/lib/model-signin.mjs';
import { emptySession, reduceEvents, sessionSummary } from '../hub/ui/lib/workspace-events.mjs';

const FAKE = resolve(fileURLToPath(new URL('.', import.meta.url)), 'fixtures', 'workspace', 'fake-login.mjs');
const launch = { ok: true, file: process.execPath, prefix: [FAKE, '--cairn-fake'], path: FAKE, via: 'exe' };
const TOOLS = ['claude-code', 'copilot', 'kiro'].map((id) => ({ id, found: true }));

function service(t, { env = {}, ...options } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-signin-'));
  const state = join(root, 'state');
  const s = new SignInService({ cairnHome: join(root, '.cairn'), env: { ...process.env, CODEX_API_KEY: '', OPENAI_API_KEY: '', FAKE_SIGNIN: state, ...env }, resolve: () => launch, tools: () => TOOLS, ...options });
  t.after(async () => {
    s.stopAll();
    for (let i = 0; i < 100 && s.children.size; i += 1) await new Promise((done) => setTimeout(done, 50));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  return { s, root, set: (value) => writeFileSync(state, value) };
}
async function until(read, check, label) {
  const end = Date.now() + 15_000;
  for (;;) {
    const value = await read();
    if (check(value)) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(value)}`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

test('sign-in: the words tools use when signed out are recognised, other failures are not', () => {
  for (const text of ['Authentication required', 'Not logged in · Please run /login', "Authentication required. Not logged in. Set the KIRO_API_KEY environment variable or run `kiro-cli login` first.", 'OAuth token has expired']) assert.ok(isSignedOutError(text), text);
  for (const text of ['Rate limit reached', 'The author field is missing', 'No such session', 'Kiro CLI did not answer initialize in 30 s.', null]) assert.ok(!isSignedOutError(text), String(text));
});

test('sign-in: each tool\'s own answer is read; what is not clear is never "signed out"', () => {
  const { read: claude } = SIGN_IN['claude-code'];
  assert.equal(claude({ stdout: '{"loggedIn": false}' }), 'out');
  assert.equal(claude({ stdout: '{"loggedIn": true}' }), 'in');
  assert.equal(claude({ stdout: 'error: unknown command auth' }), 'unknown');
  const { read: kiro } = SIGN_IN.kiro;
  assert.equal(kiro({ code: 1, stdout: '{"account":null}', stderr: '' }), 'out');
  assert.equal(kiro({ code: 0, stdout: '{}', stderr: '' }), 'in');
  assert.equal(kiro({ code: null, stdout: '', stderr: '' }), 'unknown', 'a timeout');
  const { read: codex } = SIGN_IN.codex;
  assert.equal(codex({ code: 1, stdout: '', stderr: 'Not logged in' }), 'out');
  assert.equal(codex({ code: 2, stdout: '', stderr: 'broken config' }), 'unknown');
});

test('sign-in: the address and code are read from real login outputs; the last words carry no address or token', () => {
  assert.deepEqual(readPrompt('\u001b[?25l\nConfirm the following code in the browser\nCode: RQXM-VBSD\n\nOpen this URL: https://view.awsapps.com/start/#/device?user_code=RQXM-VBSD\n'), { url: 'https://view.awsapps.com/start/#/device?user_code=RQXM-VBSD', code: 'RQXM-VBSD' });
  assert.deepEqual(readPrompt('To authenticate, visit https://github.com/login/device and enter code 1234-5678.'), { url: 'https://github.com/login/device', code: '1234-5678' });
  assert.equal(readPrompt('Opening browser to sign in…\nIf the browser didn\'t open, visit:\nhttps://claude.ai/oauth/authorize?x=1\nPaste code here if prompted >').code, null);
  assert.equal(readPrompt(`http://localhost:1455 https://${['user', 'pass'].join(':')}@example.com/`).url, null, 'https only, no user info');
  assert.equal(lastWords(`Warning: x\nerror: no luck ${['gho', 'x'.repeat(30)].join('_')}\nhttps://example.com/?state=1\n`), 'error: no luck [token]');
});

test('sign-in: Kiro signed out is found, its own login runs, and the state follows', async (t) => {
  const { s, root } = service(t);
  assert.equal((await s.check('kiro')).state, 'out');
  const started = await s.start('kiro', { useCode: true });
  assert.equal(started.job.state, 'waiting');
  const prompted = await until(() => s.status('kiro'), (row) => row.job.url || row.job.state !== 'waiting', 'the address');
  assert.equal(prompted.job.code, 'ABCD-EFGH');
  const done = await until(() => s.status('kiro'), (row) => row.job.state !== 'waiting', 'the end');
  assert.equal(done.job.state, 'done');
  assert.equal(done.state, 'in');
  assert.equal(done.job.url, null, 'nothing of the sign-in is kept');
  assert.ok(!JSON.stringify(done).includes('someone@example.com'), 'the account name is not returned');
  assert.doesNotMatch(readFileSync(join(root, '.cairn', 'workspace', 'signin.json'), 'utf8'), /https|ABCD|@/);
});

test('sign-in: a failure says why, a login that changes nothing is a failure, cancelling stops it', async (t) => {
  const bad = service(t, { env: { FAKE_LOGIN: 'fail' } });
  await bad.s.start('kiro');
  const failed = await until(() => bad.s.status('kiro'), (row) => row.job.state !== 'waiting', 'the failure');
  assert.equal(failed.job.state, 'failed');
  assert.match(failed.job.message, /Failed to open browser \[token\]/);
  assert.equal(failed.state, 'out');

  const same = service(t, { env: { FAKE_LOGIN: 'stay' } });
  await same.s.start('claude-code');
  const still = await until(() => same.s.status('claude-code'), (row) => row.job.state !== 'waiting', 'the end');
  assert.match(still.job.message, /still says it is signed out/);

  const slow = service(t, { env: { FAKE_LOGIN: 'wait' } });
  await slow.s.start('kiro');
  assert.equal((await slow.s.start('kiro', { useCode: true })).job.useCode, true, 'the code way replaces the browser way');
  assert.equal(slow.s.cancel('kiro').job.state, 'cancelled');
  await until(() => slow.s.children.size, (n) => n === 0, 'the login to stop');
  assert.equal((await slow.s.status('kiro')).job.state, 'cancelled');
});

test('sign-in: a tool that believes it is still signed in is signed out first, when asked', async (t) => {
  const { s, set } = service(t);
  set('in');
  await s.start('kiro');
  const refused = await until(() => s.status('kiro'), (row) => row.job.state !== 'waiting', 'the refusal');
  assert.equal(refused.job.stillIn, true);
  assert.equal(signInRow(refused).again, true);
  await s.start('kiro', { again: true });
  assert.equal((await until(() => s.status('kiro'), (row) => row.job.state !== 'waiting', 'the end')).job.state, 'done');
});

test('sign-in: Copilot is only asked on request; otherwise its last session speaks, until a newer sign-in', async (t) => {
  const sessions = [];
  const { s, set } = service(t, { sessions: () => sessions });
  assert.equal((await s.check('copilot')).state, 'unknown');
  assert.equal((await s.check('copilot', { press: true })).state, 'out');
  assert.equal((await s.check('copilot')).state, 'out', 'remembered');
  set('in');
  assert.equal((await s.check('copilot', { press: true })).state, 'in');
  sessions.push({ tool: 'copilot', signedOut: true, updatedAt: new Date(Date.now() + 1000).toISOString() });
  assert.equal((await s.check('copilot')).state, 'out', 'a newer refusal wins');
});

test('sign-in: an unclear answer is "unknown"; an API key counts for Codex; a missing program is said', async (t) => {
  const odd = service(t, { env: { FAKE_STATUS: 'odd' } });
  assert.equal((await odd.s.check('kiro')).state, 'unknown');
  const key = service(t, { env: { OPENAI_API_KEY: 'x' } });
  assert.equal((await key.s.check('codex')).state, 'in');
  const none = service(t, { resolve: () => ({ ok: false, reason: 'not-found' }) });
  assert.equal((await none.s.check('kiro')).canSignIn, false);
  await assert.rejects(none.s.start('kiro'), { code: 'tool_not_found' });
  await assert.rejects(none.s.start('constructor'), { code: 'unknown_tool' });
  await assert.rejects(odd.s.start('claude-code', { useCode: true }), { code: 'no_code' });
});

test('sign-in: the hub routes list, start and cancel; the wrong method is refused', async (t) => {
  const { s } = service(t, { env: { FAKE_LOGIN: 'wait' } });
  const routes = createWorkspaceRoutes({ home: s.cairnHome, signin: s, manager: { list: () => [], stopAll() {} } });
  const call = async (method, path, body = {}) => {
    let data;
    await routes.handle({ path, method, params: new URLSearchParams(), req: null, res: null, readBody: async () => body, envelope: (_res, _name, value) => { data = value.data; } });
    return data;
  };
  assert.deepEqual((await call('GET', '/api/workspace/signin')).tools.map((row) => [row.id, row.state]), [['claude-code', 'out'], ['copilot', 'unknown'], ['kiro', 'out']]);
  assert.equal((await call('POST', '/api/workspace/signin/kiro/start')).tool.job.state, 'waiting');
  assert.equal((await call('GET', '/api/workspace/signin/kiro')).tool.job.state, 'waiting');
  assert.equal((await call('POST', '/api/workspace/signin/kiro/cancel')).tool.job.state, 'cancelled');
  await assert.rejects(call('GET', '/api/workspace/signin/kiro/start'), { status: 405 });
  await assert.rejects(call('POST', '/api/workspace/signin/nope/start'), { status: 404 });
});

test('sign-in: a refused session is marked, and a new turn clears it', () => {
  const at = '2026-12-22T10:00:00.000Z';
  const events = [{ seq: 1, at, type: 'turn.started', turn: 1, text: 'hi' }, { seq: 2, at, type: 'turn.ended', turn: 1, stop: 'error', error: 'x', signedOut: true }];
  const meta = { id: 'ws-test', tool: 'kiro' };
  assert.equal(sessionSummary(reduceEvents(events, meta)).signedOut, true);
  assert.equal(sessionSummary(reduceEvents([...events, { seq: 3, at, type: 'turn.ended', turn: 2, stop: 'end_turn' }], meta)).signedOut, false);
  assert.equal(emptySession(meta).signedOut, false);
});

test('sign-in: the screens say what to do, and only name tools that said they are signed out', () => {
  const row = { id: 'kiro', name: 'Kiro CLI', state: 'out', asks: true, canSignIn: true, canUseCode: true, command: 'kiro-cli login', job: null };
  assert.equal(signInRow(row).act, 'signin');
  assert.equal(signInRow({ ...row, state: 'in' }).act, null);
  assert.equal(signInRow({ ...row, id: 'copilot', state: 'unknown', asks: false }).act, 'check');
  assert.equal(signInRow({ ...row, canSignIn: false }).act, null);
  assert.equal(signInRow({ ...row, job: { state: 'waiting', url: 'https://example.com/' } }).url, 'https://example.com/');
  assert.deepEqual(signedOutTools([row, { ...row, id: 'copilot', state: 'unknown' }]).map((r) => r.id), ['kiro']);
  assert.equal(signInSummary([row]).text, 'Kiro CLI is signed out');
  assert.equal(signInSummary([{ ...row, state: 'unknown' }]), null);
});

test('cairn workspace signin: lists the tools, and runs one tool\'s own login', async () => {
  const io = { out: '', err: '' };
  const seams = { env: {}, write: (x) => { io.out += x; }, writeErr: (x) => { io.err += x; }, manager: () => ({ list: () => [] }) };
  const rows = [{ id: 'kiro', name: 'Kiro CLI', state: 'out' }, { id: 'copilot', name: 'GitHub Copilot CLI', state: 'unknown' }];
  assert.equal(await runWorkspace(['signin'], { ...seams, signins: () => ({ list: async () => rows }) }), 0);
  assert.match(io.out, /Kiro CLI +signed out: run `cairn workspace signin kiro`/);
  assert.match(io.out, /Copilot CLI +not known/);
  assert.equal(await runWorkspace(['signin', 'nope'], seams), 1);
  assert.match(io.err, /Unknown tool nope/);
  assert.deepEqual(signInLaunch('kiro', { useCode: true, resolve: () => launch }).args.slice(-2), ['login', '--use-device-flow']);
});
