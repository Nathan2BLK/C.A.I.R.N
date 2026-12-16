import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pluginDirectory } from '../../adapters/claude-code/index.mjs';
import { claudeCodeModel } from '../../adapters/claude-code/tools.mjs';
import { readModelsConfig, resolveModel } from '../config/models.mjs';
import { cairnHome } from '../install/state.mjs';
import { findOnPath } from '../tools/presence.mjs';
import { parseJson } from '../fs/json.mjs';

// `cairn verify --live <tool>`: the one verify that starts the tool and spends model credits. It asks
// the tool, in its non-interactive mode, to call Cairn's brain_search once, and passes only when the
// transcript shows that call. Owner rule: anything that spends credits states its cost first and runs
// only with explicit consent (`--yes`), never in CI. Without `--yes` it prints the exact command, the
// model and the cost range, and exits 2. Every outcome (not installed, not signed in, timeout, tool not
// called...) is a named status in the output and in `--json`; nothing is skipped silently.

export const LIVE_TOOLS = Object.freeze({
  'claude-code': { supported: true },
  copilot: {
    supported: false,
    reason: 'Copilot CLI has a non-interactive mode (copilot -p ... --output-format json), but the JSONL events it prints are not documented (no tool-call event schema on docs.github.com, checked 2026-12-15), so a call to the cairn tool cannot be proven from its output yet.',
  },
  vscode: { supported: false, reason: 'VS Code has no documented command-line mode that runs a chat prompt and prints its tool calls.' },
  kiro: { supported: false, reason: 'Kiro has no documented non-interactive mode that prints its tool calls.' },
});

export const LIVE_TIMEOUT_SECONDS = 180;
export const LIVE_BUDGET_USD = 0.5;
export const LIVE_SEARCH_TERM = 'cairn-live-check';
// Fixed text: plain characters only (a test pins this), so it survives a Windows npm-shim shell unchanged.
export const LIVE_PROMPT = `Cairn live check: call the cairn brain_search tool exactly once with the query ${LIVE_SEARCH_TERM}, then reply with only the full name of the tool you called.`;
const SERVER_PREFIX = 'mcp__plugin_cairn_cairn__';
export const LIVE_TOOL_NAME = `${SERVER_PREFIX}brain_search`;
const ALLOWED_TOOLS = `${SERVER_PREFIX}*`;
const SAFE_ARG = /^[A-Za-z0-9 _.,:*\-[\]/]*$/;

// Estimated cost of one run, in USD, by model family. Basis: one session start (system prompt, tool
// and agent lists written to the prompt cache, roughly 20k to 40k tokens), two or three turns read
// from the cache, a few hundred output tokens; list prices per million tokens (Haiku 4.5 $1 in / $5
// out, Sonnet $3 / $15, Opus $5 / $25), cache writes at 1.25x. A Claude subscription counts it against
// the plan's usage instead. `--max-budget-usd` caps the run whatever the estimate says.
const ESTIMATES = [
  { match: /haiku/i, low: 0.02, high: 0.1 },
  { match: /sonnet/i, low: 0.06, high: 0.3 },
  { match: /opus|fable/i, low: 0.1, high: 0.5 },
];

export function estimateCost(model) {
  const known = ESTIMATES.find(({ match }) => match.test(String(model ?? '')));
  const basis = 'one session start (20k-40k prompt tokens, cached), 2-3 turns, a few hundred output tokens, at list API prices; on a Claude plan it counts against plan usage instead';
  if (!known) return { lowUsd: null, highUsd: null, budgetCapUsd: LIVE_BUDGET_USD, basis: `unknown model family, no estimate; the run stops at the budget cap. ${basis}` };
  return { lowUsd: known.low, highUsd: known.high, budgetCapUsd: LIVE_BUDGET_USD, basis };
}

/** The light-tier model Cairn renders for Claude Code (user mapping first, else the shipped alias). */
export function liveModel({ home, env } = {}) {
  const models = readModelsConfig({ home: cairnHome(home, env), env });
  const resolved = resolveModel('claude-code', null, 'light', models);
  return claudeCodeModel('light', resolved.model);
}

/** The exact program and arguments of the live run. Throws on a model id that is not plain characters. */
export function liveCommand(model) {
  if (!SAFE_ARG.test(model) || !model) throw new Error(`Model id "${model}" has characters the live check does not pass to a command line; map the light tier to a plain id (cairn config models).`);
  const args = ['-p', LIVE_PROMPT, '--allowedTools', ALLOWED_TOOLS, '--output-format', 'stream-json', '--verbose', '--model', model,
    '--max-turns', '4', '--max-budget-usd', String(LIVE_BUDGET_USD), '--no-session-persistence'];
  return { program: 'claude', args };
}

const quote = (arg) => (/^[A-Za-z0-9_.,:/=-]+$/.test(arg) ? arg : `"${arg}"`);
export const displayCommand = ({ program, args }) => [program, ...args.map(quote)].join(' ');

/** Default runner seam: one process, no shell unless the found program is a Windows npm shim (.cmd/.bat). */
export function runLiveProcess({ program, args, cwd, timeoutMs, shell }) {
  const options = { cwd, encoding: 'utf8', timeout: timeoutMs, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 };
  // Through a shell the line is one string; every argument is a constant or a SAFE_ARG model id.
  const result = shell ? spawnSync([`"${program}"`, ...args.map((arg) => `"${arg}"`)].join(' '), { ...options, shell: true }) : spawnSync(program, args, options);
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    ...(result.error ? { error: result.error.code ?? result.error.message, timedOut: result.error.code === 'ETIMEDOUT' } : {}),
  };
}

/** JSON events of a run: a stream-json transcript (one object per line), a JSON array, or one object. */
export function parseEvents(text) {
  const trimmed = String(text ?? '').replace(/^﻿/, '').trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    try { const value = parseJson(trimmed); if (Array.isArray(value)) return value.filter((item) => item && typeof item === 'object'); } catch { /* fall through to lines */ }
  }
  const events = [];
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.trim().startsWith('{')) continue;
    try { events.push(parseJson(line)); } catch { /* a partial line is not an event */ }
  }
  return events;
}

const SIGN_IN = /not logged in|please run \/login|invalid api key|authentication[_ ]failed|oauth token|\/login/i;

/** Reads one run's events into { called, toolError, result, cost, usage, mcp }. */
export function readTranscript(events) {
  const calls = [];
  const results = new Map();
  let result = null;
  let init = null;
  let authRetry = false;
  for (const event of events) {
    if (event.type === 'system' && event.subtype === 'init') init = event;
    if (event.type === 'system' && event.subtype === 'api_retry' && /authentication|oauth/.test(String(event.error))) authRetry = true;
    if (event.type === 'result') result = event;
    const content = Array.isArray(event.message?.content) ? event.message.content : [];
    for (const block of content) {
      if (block?.type === 'tool_use' && typeof block.name === 'string') calls.push({ id: block.id, name: block.name });
      if (block?.type === 'tool_result' && block.tool_use_id) results.set(block.tool_use_id, block);
    }
  }
  const denials = Array.isArray(result?.permission_denials) ? result.permission_denials.filter((entry) => entry && typeof entry === 'object') : [];
  const deniedIds = new Set(denials.map((entry) => entry.tool_use_id).filter(Boolean));
  const denied = denials.map((entry) => entry.tool_name).filter(Boolean);
  // A call the permission layer denied never reached the server: it does not count as called.
  const brainCalls = calls.filter(({ id, name }) => name.startsWith(`${SERVER_PREFIX}brain_`) && !deniedIds.has(id));
  const called = brainCalls.find(({ name }) => name === LIVE_TOOL_NAME) ?? brainCalls[0] ?? null;
  const answer = called ? results.get(called.id) : null;
  const server = Array.isArray(init?.mcp_servers) ? init.mcp_servers.find(({ name }) => /cairn/.test(String(name))) ?? null : null;
  return {
    called: called?.name ?? null,
    toolError: answer?.is_error ? 'the tool returned an error' : null,
    toolsCalled: calls.map(({ name }) => name),
    denied,
    result,
    authRetry,
    mcpServer: server ? { name: server.name, status: server.status } : null,
    costUsd: typeof result?.total_cost_usd === 'number' ? result.total_cost_usd : null,
    usage: result?.usage && typeof result.usage === 'object' ? result.usage : null,
  };
}

const FIX = {
  'not-installed': 'cairn install --apply',
  'not-found': 'Install Claude Code and make sure `claude` is on PATH, then run again.',
  'not-signed-in': 'Run `claude` once and sign in (/login), or set ANTHROPIC_API_KEY, then run again.',
  timeout: 'Run again with a longer --timeout, or check that the cairn MCP server starts (cairn verify claude-code).',
  'tool-not-called': 'Check the mcp row of `cairn verify claude-code`, and that `claude` lists the plugin cairn@skills-dir (/plugin).',
  'permission-denied': 'A Claude Code setting denies mcp__plugin_cairn_cairn__* tools; remove that deny rule.',
  error: 'Read the detail, then run `claude -p "hello"` by hand to see the error.',
};

/**
 * Plans, and with `yes` runs, the live check of one tool.
 * Seams: `run` (process runner), `which` (program lookup), `env`, `platform`, `exists`, `makeDir`.
 * Returns { tool, live: true, ran, ok, status, exitCode, command?, model?, estimate?, ... }.
 * exitCode: 0 pass, 1 fail or unsupported, 2 consent missing or refused in CI.
 */
export function verifyLive({
  tool, home, yes = false, timeoutSeconds = LIVE_TIMEOUT_SECONDS, env = process.env, platform = process.platform,
  run = runLiveProcess, which = (name) => findOnPath(name, { env, platform }), exists = existsSync,
  makeDir = () => mkdtempSync(join(tmpdir(), 'cairn-live-')), removeDir = (dir) => rmSync(dir, { recursive: true, force: true }),
} = {}) {
  const support = LIVE_TOOLS[tool];
  if (!support) throw new Error(`Unknown tool: ${tool} (one of ${Object.keys(LIVE_TOOLS).join(', ')})`);
  const base = { tool, live: true, ran: false };
  if (!support.supported) return { ...base, ok: false, status: 'not-supported', exitCode: 1, message: `cairn verify --live ${tool} is not supported yet: ${support.reason}` };

  const model = liveModel({ home, env });
  const command = liveCommand(model);
  const estimate = estimateCost(model);
  const plan = { ...base, model, command: { ...command, display: displayCommand(command) }, estimate, timeoutSeconds };
  if (!yes) return { ...plan, ok: false, status: 'consent-required', exitCode: 2, message: 'This check starts Claude Code and spends model credits. Run again with --yes to run it.' };
  if (env.CI && env.CI !== 'false' && env.CI !== '0') return { ...plan, ok: false, status: 'refused-in-ci', exitCode: 2, message: 'The live check spends model credits and never runs in CI (CI is set).' };

  const fail = (status, message, extra = {}) => ({ ...plan, ...extra, ok: false, status, exitCode: 1, message, fix: FIX[status] });
  const manifest = join(pluginDirectory(cairnHome(home, env)), '.claude-plugin', 'plugin.json');
  if (!exists(manifest)) return fail('not-installed', `The Cairn plugin is not installed for Claude Code (${manifest} is missing).`);
  const program = which('claude');
  if (!program) return fail('not-found', 'Claude Code (`claude`) is not on PATH.');

  // An empty working folder: no project .mcp.json, hooks or CLAUDE.md of the current folder take part.
  const cwd = makeDir();
  let output;
  const started = Date.now();
  try {
    output = run({ program, args: command.args, cwd, timeoutMs: timeoutSeconds * 1000, shell: platform === 'win32' && /\.(cmd|bat)$/i.test(program) });
  } catch (error) {
    output = { status: null, stdout: '', stderr: '', error: error.message };
  } finally {
    try { removeDir(cwd); } catch { /* a leftover empty temp folder is harmless */ }
  }
  const ran = { ...plan, ran: true, program, durationMs: Date.now() - started };
  if (output?.timedOut || output?.error === 'ETIMEDOUT') return fail('timeout', `Claude Code did not finish within ${timeoutSeconds} s; it was stopped.`, ran);
  if (output?.error) return fail('error', `Claude Code could not be started: ${output.error}`, ran);

  const transcript = readTranscript(parseEvents(output.stdout));
  const resultText = typeof transcript.result?.result === 'string' ? transcript.result.result : '';
  const spent = { costUsd: transcript.costUsd, usage: transcript.usage, toolsCalled: transcript.toolsCalled, mcpServer: transcript.mcpServer, exitStatus: output.status };
  const detail = { ...ran, ...spent };
  if (transcript.called) {
    return { ...detail, ok: true, status: 'pass', exitCode: 0, toolCalled: transcript.called, toolError: transcript.toolError,
      message: `Claude Code called ${transcript.called}${transcript.toolError ? ` (${transcript.toolError}; the server is reachable)` : ''}.` };
  }
  if (transcript.authRetry || (transcript.result?.is_error && SIGN_IN.test(resultText)) || (!transcript.result && SIGN_IN.test(`${output.stdout}\n${output.stderr}`))) {
    return fail('not-signed-in', 'Claude Code is not signed in.', detail);
  }
  if (transcript.denied.some((name) => name.startsWith(SERVER_PREFIX))) return fail('permission-denied', `Claude Code denied ${transcript.denied.join(', ')}.`, detail);
  if (!transcript.result) {
    const stderr = String(output.stderr ?? '').trim().split(/\r?\n/).slice(-3).join(' ');
    return fail('error', `No result in Claude Code's output (exit ${output.status})${stderr ? `: ${stderr}` : ''}.`, detail);
  }
  const server = transcript.mcpServer ? ` MCP server ${transcript.mcpServer.name}: ${transcript.mcpServer.status}.` : ' No cairn MCP server in the session.';
  return fail('tool-not-called', `Claude Code finished without calling a cairn brain tool (called: ${transcript.toolsCalled.join(', ') || 'none'}).${server}`, detail);
}

const usd = (value) => (value === null || value === undefined ? 'unknown' : `$${value.toFixed(value < 0.01 ? 3 : 2)}`);

export function formatLive(result) {
  const lines = [`Cairn verify --live ${result.tool}`];
  if (result.command) {
    lines.push(`  Command:  ${result.command.display}`);
    lines.push(`  Model:    ${result.model} (light tier)`);
    const { lowUsd, highUsd, budgetCapUsd } = result.estimate;
    lines.push(`  Cost:     ${lowUsd === null ? 'no estimate for this model' : `about ${usd(lowUsd)} to ${usd(highUsd)}`}, capped at ${usd(budgetCapUsd)} (--max-budget-usd); on a Claude plan it counts against plan usage`);
    lines.push(`  Timeout:  ${result.timeoutSeconds} s`);
  }
  lines.push(`  ${result.status}: ${result.message}`);
  if (result.ran) {
    const tokens = result.usage ? ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens'].filter((key) => typeof result.usage[key] === 'number').map((key) => `${key.replace(/_tokens$/, '').replace(/_/g, ' ')} ${result.usage[key]}`).join(', ') : '';
    lines.push(`  Spent:    ${result.costUsd === null ? 'not reported' : usd(result.costUsd)}${tokens ? ` (${tokens})` : ''}`);
  }
  if (result.fix) lines.push(`  Fix:      ${result.fix}`);
  return lines.join('\n');
}
