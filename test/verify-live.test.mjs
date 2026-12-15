import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runVerify } from '../cli/commands/verify.mjs';
import {
  LIVE_PROMPT, LIVE_TOOLS, LIVE_TOOL_NAME, estimateCost, liveCommand, parseEvents, readTranscript, verifyLive,
} from '../core/verify/live.mjs';

// The live check never starts a real tool here: every run goes through the `run` seam, fed with
// recorded Claude Code stream-json outputs (test/fixtures/verify-live).
const fixture = (name) => readFileSync(new URL(`./fixtures/verify-live/${name}.jsonl`, import.meta.url), 'utf8');

function home(t, { plugin = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-live-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  if (plugin) {
    mkdirSync(join(root, '.claude', 'skills', 'cairn', '.claude-plugin'), { recursive: true });
    writeFileSync(join(root, '.claude', 'skills', 'cairn', '.claude-plugin', 'plugin.json'), '{"name":"cairn"}');
  }
  return join(root, '.cairn');
}

function seams(output, calls = []) {
  return {
    env: { PATH: '' },
    platform: 'linux',
    which: () => '/usr/local/bin/claude',
    run: (spec) => { calls.push(spec); return typeof output === 'function' ? output(spec) : output; },
  };
}

test('verify --live: without --yes it plans only, prints command, model and cost, and runs nothing', (t) => {
  const calls = [];
  const result = verifyLive({ tool: 'claude-code', home: home(t), ...seams({ status: 0, stdout: fixture('pass') }, calls) });
  assert.equal(calls.length, 0);
  assert.equal(result.status, 'consent-required');
  assert.equal(result.exitCode, 2);
  assert.equal(result.ran, false);
  assert.equal(result.model, 'haiku');
  assert.deepEqual([result.estimate.lowUsd, result.estimate.highUsd, result.estimate.budgetCapUsd], [0.02, 0.1, 0.5]);
  assert.match(result.command.display, /^claude -p "Cairn live check: .*" --allowedTools "mcp__plugin_cairn_cairn__\*" --output-format stream-json --verbose --model haiku --max-turns 4 --max-budget-usd 0.5 --no-session-persistence$/);
});

test('verify --live: refuses in CI even with --yes', (t) => {
  const calls = [];
  const result = verifyLive({ tool: 'claude-code', home: home(t), yes: true, ...seams({ status: 0, stdout: fixture('pass') }, calls), env: { CI: 'true' } });
  assert.equal(result.status, 'refused-in-ci');
  assert.equal(result.exitCode, 2);
  assert.equal(calls.length, 0);
});

test('verify --live: passes only when the transcript shows the cairn brain tool call; reports cost and tokens', (t) => {
  const calls = [];
  const result = verifyLive({ tool: 'claude-code', home: home(t), yes: true, timeoutSeconds: 30, ...seams({ status: 0, stdout: fixture('pass'), stderr: '' }, calls) });
  assert.equal(result.status, 'pass', result.message);
  assert.equal(result.exitCode, 0);
  assert.equal(result.toolCalled, LIVE_TOOL_NAME);
  assert.equal(result.costUsd, 0.0312);
  assert.equal(result.usage.cache_creation_input_tokens, 24310);
  assert.deepEqual(result.mcpServer, { name: 'plugin:cairn:cairn', status: 'connected' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].timeoutMs, 30000);
  assert.equal(calls[0].shell, false);
  assert.deepEqual(calls[0].args, liveCommand('haiku').args);
});

test('verify --live: a result that only names the tool, without a tool call, fails', (t) => {
  const forged = '{"type":"result","subtype":"success","is_error":false,"result":"mcp__plugin_cairn_cairn__brain_search","total_cost_usd":0.01}\n';
  const result = verifyLive({ tool: 'claude-code', home: home(t), yes: true, ...seams({ status: 0, stdout: forged }) });
  assert.equal(result.status, 'tool-not-called');
  assert.equal(result.exitCode, 1);
});

test('verify --live: tool not called, not signed in, permission denied, timeout, no output are named failures', (t) => {
  const cases = [
    [{ status: 0, stdout: fixture('tool-not-called') }, 'tool-not-called', /MCP server plugin:cairn:cairn: failed/],
    [{ status: 1, stdout: fixture('not-signed-in') }, 'not-signed-in', /not signed in/],
    [{ status: 0, stdout: fixture('permission-denied') }, 'permission-denied', /denied mcp__plugin_cairn_cairn__brain_search/],
    [{ status: null, stdout: '', stderr: '', error: 'ETIMEDOUT', timedOut: true }, 'timeout', /within 30 s/],
    [{ status: 1, stdout: '', stderr: 'boom' }, 'error', /boom/],
    [{ status: null, stdout: '', stderr: '', error: 'ENOENT' }, 'error', /could not be started/],
  ];
  for (const [output, status, message] of cases) {
    const result = verifyLive({ tool: 'claude-code', home: home(t), yes: true, timeoutSeconds: 30, ...seams(output) });
    assert.equal(result.status, status, `${status}: ${result.message}`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.ok, false);
    assert.match(result.message, message);
    assert.ok(result.fix, `${status} has a fix`);
  }
});

test('verify --live: not installed and claude missing fail before anything runs', (t) => {
  const calls = [];
  const missing = verifyLive({ tool: 'claude-code', home: home(t, { plugin: false }), yes: true, ...seams({}, calls) });
  assert.equal(missing.status, 'not-installed');
  const absent = verifyLive({ tool: 'claude-code', home: home(t), yes: true, ...seams({}, calls), which: () => null });
  assert.equal(absent.status, 'not-found');
  assert.equal(calls.length, 0);
});

test('verify --live: a Windows npm shim runs through the shell, with plain-character arguments only', (t) => {
  const calls = [];
  const result = verifyLive({ tool: 'claude-code', home: home(t), yes: true, ...seams({ status: 0, stdout: fixture('pass') }, calls), platform: 'win32', which: () => 'C:\\Users\\Me Too\\AppData\\Roaming\\npm\\claude.cmd' });
  assert.equal(result.status, 'pass');
  assert.equal(calls[0].shell, true);
  // Nothing cmd.exe would interpret (quotes, &, |, <, >, ^, %, !) in any argument.
  for (const arg of calls[0].args) assert.doesNotMatch(arg, /["&|<>^%!]/, arg);
  assert.throws(() => liveCommand('haiku & calc'), /characters/);
});

test('verify --live: tools without a provable non-interactive mode say not supported yet', (t) => {
  for (const tool of ['copilot', 'vscode', 'kiro']) {
    const result = verifyLive({ tool, home: home(t), yes: true, ...seams({}) });
    assert.equal(LIVE_TOOLS[tool].supported, false);
    assert.equal(result.status, 'not-supported');
    assert.match(result.message, /not supported yet/);
    assert.equal(result.exitCode, 1);
  }
});

test('verify --live: transcripts parse as stream-json lines or a JSON array', () => {
  const lines = parseEvents(fixture('pass'));
  const array = parseEvents(JSON.stringify(lines));
  assert.equal(lines.length, 5);
  assert.deepEqual(readTranscript(array).called, LIVE_TOOL_NAME);
  assert.deepEqual(parseEvents('not json\n{"type":"result"'), []);
  assert.match(LIVE_PROMPT, /brain_search/);
  assert.equal(estimateCost('some-model').lowUsd, null);
  assert.equal(estimateCost('claude-sonnet-4-6').highUsd, 0.3);
});

test('verify --live: CLI exits 2 without --yes and with --json prints the plan', async (t) => {
  const root = home(t);
  const logs = [];
  const original = console.log;
  console.log = (text) => logs.push(text);
  try {
    assert.equal(await runVerify(['--live', 'claude-code', '--json', '--home', root], { live: seams({}) }), 2);
    assert.equal(await runVerify(['--live', 'claude-code', '--home', root, '--yes', '--timeout', '20'], { live: seams({ status: 0, stdout: fixture('pass') }) }), 0);
  } finally { console.log = original; }
  assert.equal(JSON.parse(logs[0]).status, 'consent-required');
  assert.match(logs[1], /pass: Claude Code called mcp__plugin_cairn_cairn__brain_search/);
  assert.match(logs[1], /Spent: {4}\$0\.03 /);
  const errors = [];
  const originalError = console.error;
  console.error = (text) => errors.push(text);
  try {
    assert.equal(await runVerify(['--live']), 1);
    assert.equal(await runVerify(['claude-code', '--yes']), 1);
  } finally { console.error = originalError; }
  assert.match(errors.join('\n'), /needs a tool[\s\S]*go with --live/);
});
