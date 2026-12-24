// The agent CLIs the workspace can drive, how to find them and what each supports.
// Listed by name, none first (owner's decision 2026-12-15: users have no known hierarchy of tools).
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { runProcess } from '../engines/detect.mjs';
import { readIgnoredTools } from '../tools/ignored.mjs';
import { childEnv } from '../security/child-env.mjs';
import { resolveLaunch } from './launch.mjs';
import { claudeOptions } from './drivers/claude-code.mjs';
import { readToolOptions } from './options.mjs';

// The same pattern as core/tools/presence.mjs: VS Code's own copilot shim is not the Copilot CLI.
const VSCODE_SHIM = /(copilot-shim|github\.copilot-chat|[\\/]microsoft vs code( insiders)?[\\/]|[\\/]visual studio code[^\\/]*\.app[\\/]|[\\/]share[\\/]code[\\/]|[\\/]\.vscode(-server)?[\\/])/i;

/**
 * Permission levels the person picks when starting a session. The tools' own bypass modes are never used:
 * at every level the requests come to Cairn, which answers by fixed rules (requirements R24).
 *   ask    every action that needs approval comes to the person
 *   edits  file edits inside the session folder are accepted; commands and the rest still ask
 *   plan   the agent reads and plans; edits and commands are refused
 *   auto   Assisted: what Cairn finds low risk goes ahead, the rest asks (autonomy.mjs)
 *   full   Full trust: everything goes ahead for a limited time, except what the person's rules hold back
 */
export const PERMISSION_LEVELS = Object.freeze(['ask', 'edits', 'plan', 'auto', 'full']);

export const WORKSPACE_TOOLS = Object.freeze([
  {
    id: 'claude-code', name: 'Claude Code', protocol: 'claude-stream', commands: ['claude'], presenceId: 'claude-code',
    versionArgs: ['--version'], versionPattern: /(\d+)\.(\d+)\.(\d+)/,
    supports: { resume: true, interrupt: true, cost: true, subAgents: true, models: true, approvals: true },
    models: ['default', 'fable', 'opus', 'sonnet', 'haiku', 'opusplan'],
    install: 'Install Claude Code from https://code.claude.com/docs/en/setup, then sign in with `claude`.',
    unit: 'usd-estimate',
  },
  {
    id: 'copilot', name: 'GitHub Copilot CLI', protocol: 'acp', commands: ['copilot'], presenceId: 'copilot', skip: VSCODE_SHIM,
    args: ['--acp', '--stdio'], versionArgs: ['--version'], versionPattern: /(\d+)\.(\d+)\.(\d+)/,
    supports: { resume: true, interrupt: true, cost: false, subAgents: true, models: true, approvals: true },
    install: 'Install GitHub Copilot CLI (`npm install -g @github/copilot`), then run `copilot` once to sign in.',
    unit: 'premium-requests',
    note: 'Agent Client Protocol support in Copilot CLI is a public preview.',
  },
  {
    id: 'kiro', name: 'Kiro CLI', protocol: 'acp', commands: ['kiro-cli'], presenceId: 'kiro',
    args: ['acp'], versionArgs: ['--version'], versionPattern: /(\d+)\.(\d+)\.(\d+)/,
    supports: { resume: true, interrupt: true, cost: false, subAgents: true, models: true, approvals: true },
    install: 'Install Kiro CLI from https://kiro.dev/docs/cli/, then run `kiro-cli login`.',
    unit: 'credits',
  },
  {
    id: 'codex', name: 'Codex (ACP adapter)', protocol: 'acp', commands: ['codex-acp'], presenceId: null,
    args: [], versionArgs: null,
    supports: { resume: false, interrupt: true, cost: false, subAgents: false, models: false, approvals: true },
    // The mode every session is held in: the sandbox is read-only, and each change, command that writes or trip
    // online is asked of Cairn, which answers by the level the person chose.
    askingMode: 'read-only',
    install: 'Install the Codex CLI and its ACP adapter (`npm install -g @agentclientprotocol/codex-acp`).',
    unit: 'tokens',
    note: 'Driven through the codex-acp adapter; a native app-server driver is planned.',
  },
]);

export const toolById = (id) => WORKSPACE_TOOLS.find((tool) => tool.id === id) ?? null;

/** The Cairn agent to start as by default, when Cairn's adapter is installed in that tool. */
export function defaultAgent(tool, { home = homedir(), exists = existsSync, readText = (path) => readFileSync(path, 'utf8') } = {}) {
  if (tool.id === 'claude-code') return exists(join(home, '.claude', 'skills', 'cairn', '.claude-plugin', 'plugin.json')) || exists(join(home, '.claude', 'skills', 'cairn')) ? 'cairn:coordinator' : null;
  if (tool.id === 'kiro') return exists(join(home, '.kiro', 'agents', 'cairn-coordinator.json')) ? 'cairn-coordinator' : null;
  if (tool.id === 'copilot') {
    // "coordinator" is a common name: only the file Cairn's adapter wrote counts, not one of the person's own.
    const file = join(home, '.copilot', 'agents', 'coordinator.agent.md');
    if (!exists(file)) return null;
    try { return readText(file).includes('cairn:managed-file') ? 'coordinator' : null; } catch { return null; }
  }
  return null;
}

const COORDINATORS = new Set(['cairn:coordinator', 'cairn-coordinator', 'coordinator']);
/** Whether one of these sessions (the manager's list) got an answer from the coordinator: the guided setup's first session. */
export const coordinatorAnswered = (sessions) => sessions.some((row) => COORDINATORS.has(row.agentName) && row.turns > 0 && Boolean(row.last) && !row.signedOut);

/**
 * The tools of this computer for the workspace. Never throws; never starts a model.
 * `version` asks each found CLI for its version (one short process each) unless `probe` is false.
 */
/** home: the person's home folder; cairnHome: Cairn's state folder (its config holds `ignoredTools`). */
export function listWorkspaceTools({
  home = homedir(), cairnHome, env = process.env, platform = process.platform, exists = existsSync, run = runProcess, probe = true, ignored, read,
} = {}) {
  const off = ignored ?? readIgnoredTools({ home: cairnHome, env });
  const rows = [];
  for (const tool of WORKSPACE_TOOLS) {
    if (tool.presenceId && off.includes(tool.presenceId)) continue;
    let launch = { ok: false, reason: 'not-found' };
    let command = null;
    for (const name of tool.commands) {
      launch = resolveLaunch(name, { platform, env, exists, skip: tool.skip ?? null, ...(read ? { read } : {}) });
      if (launch.ok || launch.reason !== 'not-found') { command = name; break; }
    }
    let version = null;
    if (launch.ok && probe && tool.versionArgs) {
      const out = run(launch.file, [...launch.prefix, ...tool.versionArgs], { timeoutMs: 6000 });
      version = parseVersion(tool, `${out.stdout ?? ''} ${out.stderr ?? ''}`);
    }
    rows.push({ launch: launch.ok ? launch : null,
      id: tool.id, name: tool.name, protocol: tool.protocol, found: launch.ok, command, path: launch.path ?? null, via: launch.via ?? null,
      problem: launch.ok ? null : launch.reason, version, supports: { ...tool.supports }, models: tool.models ?? null,
      defaultAgent: launch.ok ? defaultAgent(tool, { home, exists }) : null, install: tool.install, unit: tool.unit, note: tool.note ?? null,
    });
  }
  return rows.sort((a, b) => Number(b.found) - Number(a.found) || a.name.localeCompare(b.name));
}

function parseVersion(tool, text) {
  const match = tool.versionPattern?.exec(text);
  return match ? match.slice(1, 4).join('.') : null;
}

const versionCache = new Map(); // path -> { mtimeMs, version, until? } (until: a CLI that gave no answer is asked again after this)
const versionAsked = new Map(); // path -> the question still running, shared by everyone who asks meanwhile
const VERSION_RETRY_MS = 10 * 60_000;

/**
 * Ask one CLI for its version without blocking (6 s cap); cached while the program file is unchanged. A CLI that
 * does not answer is left alone for ten minutes: the Workspace asks every few seconds and would wait each time.
 */
export function probeVersion(row, { exec = execFile, stat = statSync, env = process.env, clock = Date.now } = {}) {
  const tool = toolById(row.id);
  if (!row.launch || !tool?.versionArgs) return Promise.resolve(null);
  let mtimeMs = 0;
  try { mtimeMs = stat(row.launch.path).mtimeMs; } catch { /* keep 0 */ }
  const cached = versionCache.get(row.launch.path);
  if (cached && cached.mtimeMs === mtimeMs && !(cached.until <= clock())) return Promise.resolve(cached.version);
  const running = versionAsked.get(row.launch.path);
  if (running) return running;
  let settle;
  const asked = new Promise((done) => { settle = done; });
  versionAsked.set(row.launch.path, asked);
  const answer = (error, stdout, stderr) => {
    const version = parseVersion(tool, `${stdout ?? ''} ${stderr ?? ''}`);
    versionCache.set(row.launch.path, { mtimeMs, version, ...(version || !error ? {} : { until: clock() + VERSION_RETRY_MS }) });
    versionAsked.delete(row.launch.path);
    settle(version);
  };
  try {
    exec(row.launch.file, [...row.launch.prefix, ...tool.versionArgs], { timeout: 6000, windowsHide: true, encoding: 'utf8', env: childEnv(env) }, answer);
  } catch (error) { answer(error); }
  return asked;
}

/** The answer of a promise, or null when it takes longer than `ms` (no `ms`: wait for it). */
function within(promise, ms) {
  if (!ms) return promise;
  let timer;
  return Promise.race([promise, new Promise((done) => { timer = setTimeout(done, ms, null); })]).finally(() => clearTimeout(timer));
}

/**
 * The tools with their versions: finding is synchronous and cheap, versions are asked in parallel. `versionWaitMs`:
 * how long to wait for them; a version that comes later is null now and there at the next call (the hub's list).
 */
export async function workspaceTools(options = {}) {
  const rows = listWorkspaceTools({ ...options, probe: false });
  const versions = await Promise.all(rows.map((row) => (row.found ? within(probeVersion(row, options), options.versionWaitMs) : null)));
  // What a new session can choose before it starts: Claude Code's list is known; an ACP tool's is the one it
  // offered in its last session (`optionsAt`), empty until a first session ran.
  const seen = options.cairnHome ? readToolOptions(options.cairnHome) : {};
  return rows.map(({ launch, ...row }, at) => ({
    ...row, version: versions[at],
    options: row.protocol === 'claude-stream' ? claudeOptions() : seen[row.id]?.options ?? [],
    optionsAt: row.protocol === 'claude-stream' ? null : seen[row.id]?.at ?? null,
  }));
}
