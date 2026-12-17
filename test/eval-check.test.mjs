// `cairn eval check`: the per-tool smoke test (core/eval/check.mjs). No tool is started and no model is called:
// tools are rows made up here, the sign-in command is a stub, the profiles are built by a fast fake render, and the
// one live session runs the scripted fake agent (test/fixtures/eval/fake-agent.mjs) through the real WorkspaceManager.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CHECK_SCHEMA, NOT_DATA, checkMachinery, runCheck } from '../core/eval/check.mjs';
import { isolatedProfiles, profilePaths } from '../core/eval/profile.mjs';
import { WorkspaceManager } from '../core/workspace/manager.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FAKE = join(ROOT, 'test', 'fixtures', 'eval', 'fake-agent.mjs');
const BRAIN = join(ROOT, 'test', 'fixtures', 'eval-vault');
const CLI = join(ROOT, 'cli', 'bin', 'cairn.mjs');

function box(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cairn-evalcheck-')));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const home = join(root, 'cairn-home');
  mkdirSync(home, { recursive: true });
  return { root, home, log: join(root, 'agent.log') };
}

const ROWS = {
  kiro: { id: 'kiro', name: 'Kiro CLI', protocol: 'acp', found: true, command: 'kiro-cli', version: '2.37.1', unit: 'credits', supports: { cost: false }, install: 'Install Kiro CLI: https://kiro.dev/cli', launch: { ok: true, file: 'kiro-cli-fake', prefix: [] } },
  copilot: { id: 'copilot', name: 'GitHub Copilot CLI', protocol: 'acp', found: true, command: 'copilot', version: '1.2.3', unit: 'premium-requests', supports: { cost: false }, install: 'Install Copilot CLI', launch: { ok: true, file: 'copilot-fake', prefix: [] } },
  'claude-code': { id: 'claude-code', name: 'Claude Code', protocol: 'claude-stream', found: true, command: 'claude', version: '2.0.0', unit: 'usd-estimate', supports: { cost: true }, install: 'Install Claude Code', launch: { ok: true, file: 'claude-fake', prefix: [] } },
  codex: { id: 'codex', name: 'Codex (ACP adapter)', protocol: 'acp', found: true, command: 'codex-acp', version: null, unit: 'tokens', supports: { cost: false }, install: 'Install codex-acp', launch: { ok: true, file: 'codex-fake', prefix: [] } },
};
const rowsOf = (...ids) => ids.map((id) => ROWS[id]);
const missing = (id) => ({ ...ROWS[id], found: false, version: null, launch: null });

/** A render that builds in milliseconds: the baseline is empty, the other arms hold one agent file. */
const fastRender = async ({ spec, arm, buildRoot }) => {
  const toolDir = join(buildRoot, spec.dir);
  mkdirSync(join(toolDir, 'agents'), { recursive: true });
  if (arm !== 'baseline') writeFileSync(join(toolDir, 'agents', 'cairn-coordinator.json'), '{"name":"cairn-coordinator"}\n');
  return { toolDir, installed: null };
};

function setup(b, { rows = rowsOf('kiro'), answer = { status: 0, stdout: 'Logged in', stderr: '' }, env = {}, agent = { turns: [[{ say: 'ok' }]] }, render = fastRender } = {}) {
  const out = [];
  const errors = [];
  const calls = { run: [], managers: 0 };
  return {
    out, errors, calls,
    seams: {
      env: { ...process.env, FAKE_AGENT: JSON.stringify(agent), FAKE_AGENT_LOG: b.log, ...env },
      write: (text) => out.push(text), writeErr: (text) => errors.push(text),
      tools: async () => rows,
      profiles: isolatedProfiles({ home: b.home, brainFixture: BRAIN, render }),
      run: (file, args, input) => { calls.run.push({ file, args, env: input.env }); return typeof answer === 'function' ? answer(file, args) : answer; },
      makeManager: (input) => {
        calls.managers += 1;
        return new WorkspaceManager({ ...input, userHome: join(b.root, 'user'), resolve: () => ({ ok: true, file: process.execPath, prefix: [FAKE, '--cairn-fake'], path: FAKE, via: 'exe' }), titleOf: () => null, titleDelays: [] });
      },
    },
  };
}
const byId = (report, tool, id) => report.tools.find((entry) => entry.id === tool).checks.find((item) => item.id === id);
const statuses = (report, tool) => Object.fromEntries(report.tools.find((entry) => entry.id === tool).checks.map((item) => [item.id, item.status]));

test('check machinery: the approvals and the oracle behave on the built-in task, with no tool and no model', async () => {
  assert.deepEqual(await checkMachinery(), []);
});

test('check: a Kiro-only user, signed in, sees what is ok and what stays unverified without --live (exit 2)', async (t) => {
  const b = box(t);
  const { seams, out, calls } = setup(b);
  const { code, report } = await runCheck({ tool: 'kiro', home: b.home }, seams);
  assert.equal(code, 2, out.join(''));
  assert.equal(report.schema, CHECK_SCHEMA);
  assert.deepEqual(statuses(report, 'kiro'), { found: 'ok', isolation: 'ok', 'signed-in': 'ok', machinery: 'ok', cost: 'unverified', live: 'unverified' });
  assert.match(byId(report, 'kiro', 'found').detail, /version 2\.37\.1/);
  assert.match(byId(report, 'kiro', 'cost').detail, /afterwards, from the tool's own session file, in credits/);
  assert.match(byId(report, 'kiro', 'cost').fix, /cairn eval check --tool kiro --live --yes --max-sessions 1/);
  assert.equal(calls.managers, 0, 'no session was started');
  // the sign-in was asked with the no-cost command, inside the isolated profile
  assert.equal(calls.run.length, 1);
  assert.deepEqual(calls.run[0].args, ['whoami']);
  const paths = profilePaths({ home: b.home, toolId: 'kiro' });
  const env = calls.run[0].env;
  for (const name of ['HOME', 'USERPROFILE', 'KIRO_HOME', 'LOCALAPPDATA', 'APPDATA']) assert.ok(String(env[name]).startsWith(paths.base), `${name} is inside the profile`);
  // the text says it is not data, and what to do next
  const text = out.join('');
  assert.ok(text.includes(NOT_DATA));
  assert.match(text, /Kiro CLI \(kiro\) 2\.37\.1, counts in credits/);
  assert.match(text, /1 .*unverified|unverified/);
  assert.equal(report.notData, NOT_DATA);
  // nothing from a check reaches the experiment results
  assert.equal(existsSync(join(b.home, 'evals', 'results')), false);
});

test('check: signed out inside the profile is a failing check with the sign-in command as the fix (exit 1)', async (t) => {
  const b = box(t);
  const { seams } = setup(b, { answer: { status: 1, stdout: '', stderr: 'Not logged in\n' } });
  const { code, report } = await runCheck({ tool: 'kiro', home: b.home, json: true }, seams);
  assert.equal(code, 1);
  const signed = byId(report, 'kiro', 'signed-in');
  assert.equal(signed.status, 'failing');
  assert.match(signed.fix, /cairn eval profile --tool kiro/);
  assert.match(signed.fix, /kiro-cli login/);
  assert.match(signed.fix, /\$env:KIRO_HOME|KIRO_HOME=/);
});

test('check: a sign-in answer Cairn does not recognise, a tool that cannot answer, and a tool with no such command are unverified, not ok', async (t) => {
  const b = box(t);
  const odd = await runCheck({ tool: 'kiro', home: b.home }, setup(b, { answer: { status: 3, stdout: 'something new', stderr: '' } }).seams);
  assert.equal(byId(odd.report, 'kiro', 'signed-in').status, 'unverified');
  assert.match(byId(odd.report, 'kiro', 'signed-in').detail, /exited 3 with an answer Cairn does not recognise/);
  const timeout = await runCheck({ tool: 'kiro', home: b.home }, setup(b, { answer: { status: null, stdout: '', stderr: '', error: 'spawnSync kiro-cli ETIMEDOUT', signal: 'SIGTERM' } }).seams);
  assert.equal(byId(timeout.report, 'kiro', 'signed-in').status, 'unverified');
  const none = setup(b, { rows: rowsOf('copilot') });
  const copilot = await runCheck({ tool: 'copilot', home: b.home }, none.seams);
  assert.equal(byId(copilot.report, 'copilot', 'signed-in').status, 'unverified');
  assert.match(byId(copilot.report, 'copilot', 'signed-in').detail, /offers no no-cost command/);
  assert.equal(none.calls.run.length, 0, 'a command that is not no-cost is never run');
  assert.equal(copilot.code, 2);
});

test('check: Claude Code reports its cost while it runs and says so; its signed-out answer is recognised', async (t) => {
  const b = box(t);
  const ok = await runCheck({ tool: 'claude-code', home: b.home }, setup(b, { rows: rowsOf('claude-code'), answer: { status: 0, stdout: '{"loggedIn": true}', stderr: '' } }).seams);
  assert.equal(byId(ok.report, 'claude-code', 'cost').status, 'ok');
  assert.match(byId(ok.report, 'claude-code', 'cost').detail, /--cap works/);
  const out = await runCheck({ tool: 'claude-code', home: b.home }, setup(b, { rows: rowsOf('claude-code'), answer: { status: 1, stdout: '{"loggedIn": false}', stderr: '' } }).seams);
  assert.equal(byId(out.report, 'claude-code', 'signed-in').status, 'failing');
});

test('check: a tool that is not found fails with its install command; --tool all skips it and lists why', async (t) => {
  const b = box(t);
  const gone = setup(b, { rows: [missing('kiro'), ...rowsOf('copilot')] });
  const single = await runCheck({ tool: 'kiro', home: b.home }, gone.seams);
  assert.equal(single.code, 1);
  assert.deepEqual(single.report.tools[0].checks.map((item) => item.id), ['found']);
  assert.equal(single.report.tools[0].checks[0].fix, 'Install Kiro CLI: https://kiro.dev/cli');
  const all = await runCheck({ home: b.home }, setup(b, { rows: [missing('kiro'), ...rowsOf('copilot', 'codex')] }).seams);
  assert.deepEqual(all.report.tools.map((entry) => entry.id), ['copilot']);
  assert.deepEqual(all.report.skipped.map((item) => `${item.id}: ${item.why.split(':')[0]}`), ['kiro: not found on this computer', 'codex: cannot be isolated']);
  const none = setup(b, { rows: [missing('kiro')] });
  assert.equal((await runCheck({ home: b.home }, none.seams)).code, 1);
  assert.match(none.errors.join(''), /No tool that Cairn can isolate was found/);
});

test('check: a tool that cannot be isolated, and an unknown tool, are refused with the reason', async (t) => {
  const b = box(t);
  const codex = await runCheck({ tool: 'codex', home: b.home }, setup(b, { rows: rowsOf('codex') }).seams);
  assert.equal(codex.code, 1);
  assert.equal(byId(codex.report, 'codex', 'isolation').status, 'failing');
  assert.match(byId(codex.report, 'codex', 'isolation').detail, /has no Cairn render/);
  const unknown = setup(b);
  assert.equal((await runCheck({ tool: 'vim', home: b.home }, unknown.seams)).code, 1);
  assert.match(unknown.errors.join(''), /Unknown tool "vim"/);
});

test('check: an isolation that does not hold is failing: the arms built identically, or a profile that cannot be built', async (t) => {
  const b = box(t);
  const same = await runCheck({ tool: 'kiro', home: b.home }, setup(b, { render: async ({ spec, buildRoot }) => { mkdirSync(join(buildRoot, spec.dir, 'agents'), { recursive: true }); return { toolDir: join(buildRoot, spec.dir), installed: null }; } }).seams);
  assert.equal(byId(same.report, 'kiro', 'isolation').status, 'failing');
  assert.match(byId(same.report, 'kiro', 'isolation').detail, /built identically/);
  const broken = await runCheck({ tool: 'kiro', home: b.home }, setup(b, { render: async () => { throw new Error('install failed'); } }).seams);
  assert.equal(byId(broken.report, 'kiro', 'isolation').status, 'failing');
  assert.match(byId(broken.report, 'kiro', 'isolation').detail, /could not be built: install failed/);
  assert.equal(byId(broken.report, 'kiro', 'signed-in').status, 'unverified', 'nothing to ask in');
});

test('check --live: one trivial session in the cairn arm through the tool: lands, usage captured, oracle judged, cost afterwards (exit 0)', async (t) => {
  const b = box(t);
  const agent = { turns: [[{ write: { path: 'hello.txt', content: 'ok\n' } }, { tokens: { inputTokens: 120, outputTokens: 30 } }]] };
  const { seams, out, calls } = setup(b, { agent, env: { FAKE_KIRO_CREDITS: '0.5' } });
  const { code, report } = await runCheck({ tool: 'kiro', home: b.home, live: true, yes: true, 'max-sessions': '1' }, seams);
  assert.equal(code, 0, out.join(''));
  assert.equal(calls.managers, 1, 'exactly one session');
  assert.deepEqual(statuses(report, 'kiro'), { found: 'ok', isolation: 'ok', 'signed-in': 'ok', machinery: 'ok', cost: 'ok', 'live-session': 'ok', 'live-usage': 'ok', 'live-oracle': 'ok' });
  assert.match(byId(report, 'kiro', 'live-usage').detail, /120 in \/ 30 out tokens; 0\.5 credits \(tool-session-file\)/);
  assert.match(byId(report, 'kiro', 'live-oracle').detail, /the trivial task passed \(shown, not a conformance criterion\)/);
  assert.match(byId(report, 'kiro', 'cost').detail, /0\.5 credits for the check session/);
  assert.ok(out.join('').includes('One live session was run in the cairn arm only.'));
  assert.ok(out.join('').includes(NOT_DATA));
  // the prompt was the trivial task, and nothing was saved as an experiment
  const prompts = readFileSync(b.log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((line) => line.event === 'prompt');
  assert.equal(prompts.length, 1);
  assert.match(prompts[0].text, /Create a file named hello\.txt/);
  assert.equal(existsSync(join(b.home, 'evals', 'results')), false, 'never in the experiment results');
  assert.equal(existsSync(join(b.home, 'evals', 'runs')), false);
});

test('check --live: a model that does not solve the task is not a conformance failure, and a tool with no metering leaves the cost unverified', async (t) => {
  const b = box(t);
  const { seams } = setup(b);
  const { code, report } = await runCheck({ tool: 'kiro', home: b.home, live: true, yes: true, 'max-sessions': '1' }, seams);
  assert.equal(statuses(report, 'kiro')['live-oracle'], 'ok');
  assert.match(byId(report, 'kiro', 'live-oracle').detail, /the trivial task failed/);
  assert.equal(statuses(report, 'kiro')['live-usage'], 'unverified');
  assert.equal(statuses(report, 'kiro').cost, 'unverified');
  assert.match(byId(report, 'kiro', 'cost').detail, /recorded no cost for the check session/);
  assert.equal(code, 2);
});

test('check --live: a session that left no trace in the isolated profile is failing (the tool would have used your own profile)', async (t) => {
  const b = box(t);
  const { seams } = setup(b, { env: { FAKE_NO_SESSION_STATE: '1' } });
  const { code, report } = await runCheck({ tool: 'kiro', home: b.home, live: true, yes: true, 'max-sessions': '1' }, seams);
  assert.equal(code, 1);
  assert.equal(byId(report, 'kiro', 'live-session').status, 'failing');
  assert.match(byId(report, 'kiro', 'live-session').detail, /no sessions\/cli\/fake-session-0001\.json/);
});

test('check --live: nothing is spent while a free check fails', async (t) => {
  const b = box(t);
  const { seams, calls } = setup(b, { answer: { status: 1, stdout: 'Not logged in', stderr: '' } });
  const { code, report } = await runCheck({ tool: 'kiro', home: b.home, live: true, yes: true, 'max-sessions': '1' }, seams);
  assert.equal(code, 1);
  assert.equal(calls.managers, 0);
  assert.equal(byId(report, 'kiro', 'live').status, 'unverified');
  assert.match(byId(report, 'kiro', 'live').detail, /not run: fix the failing checks above first \(nothing was spent\)/);
});

test('check --live: it needs --yes, one tool and a cap the tool can enforce; the flags mean nothing without --live', async (t) => {
  const b = box(t);
  const attempt = async (options, rows) => {
    const made = setup(b, rows ? { rows } : {});
    const result = await runCheck({ home: b.home, ...options }, made.seams);
    return { ...result, errors: made.errors.join(''), calls: made.calls };
  };
  const noYes = await attempt({ tool: 'kiro', live: true, 'max-sessions': '1' });
  assert.equal(noYes.code, 1);
  assert.match(noYes.errors, /pass --yes to start/);
  const all = await attempt({ live: true, yes: true, 'max-sessions': '1' });
  assert.match(all.errors, /needs one tool: --tool <id>/);
  const noCap = await attempt({ tool: 'kiro', live: true, yes: true });
  assert.match(noCap.errors, /A real run needs --max-sessions N/);
  const wrongCap = await attempt({ tool: 'kiro', live: true, yes: true, cap: '5usd' });
  assert.match(wrongCap.errors, /cannot report its cost while a session runs/);
  const noLive = await attempt({ tool: 'kiro', yes: true });
  assert.match(noLive.errors, /only go with --live/);
  for (const result of [noYes, all, noCap, wrongCap, noLive]) { assert.equal(result.code, 1); assert.equal(result.calls.managers, 0); assert.equal(result.calls.run.length, 0, 'nothing ran'); }
  // a tool that reports cost live takes a cap in its own unit
  const costly = { ...ROWS.copilot, name: 'Fake live-cost tool', unit: 'usd-estimate', supports: { cost: true } };
  const live = await attempt({ tool: 'copilot', live: true, yes: true, cap: '1usd' }, [costly]);
  assert.equal(live.errors, '');
  assert.equal(live.calls.managers, 1);
});

test('cli: `cairn eval check` is behind the experiments switch and refuses a tool that cannot be isolated', (t) => {
  const b = box(t);
  const run = (env, ...args) => spawnSync(process.execPath, [CLI, 'eval', 'check', '--home', b.home, ...args], { encoding: 'utf8', env: { ...process.env, CAIRN_HOME: '', ...env }, timeout: 120_000 });
  const off = run({ CAIRN_FEATURES: '' }, '--tool', 'kiro');
  assert.equal(off.status, 1);
  assert.match(off.stderr, /arrives in Cairn 1\.1\.0/);
  const codex = run({ CAIRN_FEATURES: 'experiments' }, '--tool', 'codex', '--json');
  assert.equal(codex.status, 1, codex.stderr);
  assert.match(codex.stderr + codex.stdout, /Codex|has no Cairn render|not found/);
  const flag = run({ CAIRN_FEATURES: 'experiments' }, '--nope');
  assert.equal(flag.status, 1);
  assert.match(flag.stderr, /Unknown eval option: --nope/);
});
