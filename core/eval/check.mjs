// `cairn eval check`: does this tool work with the experiment runner on this computer? A per-tool smoke test that
// anyone can run before paying for an experiment, with the exact command that fixes what fails.
//
// Free checks (no model, nothing spent), per tool `cairn workspace tools` finds:
//   found        the program runs and reports a version;
//   isolation    an isolated profile can be built for each arm, inside Cairn's own folder, and the tool's folder
//                variable points inside it;
//   signed in    the tool is signed in INSIDE the isolated profile, asked with a no-cost command of the tool
//                (`unverified` when the tool offers none);
//   machinery    the approvals and the oracle behave on a built-in trivial task: an edit inside its scope is
//                granted, one outside, a fetch or a stray command is refused, the oracle fails an untouched
//                folder and passes the right file;
//   cost         reported while a session runs, afterwards from the tool's own files, or not at all.
// With --live (and --yes and a cap) ONE trivial task runs in the `cairn` arm only, through the real tool:
// did the session land in the isolated profile, did usage reach Cairn, did the oracle judge it.
//
// A conformance run is NOT data. It is never written to the experiment results, never read by a cost estimate and
// never enters a comparison. Whether the model solved the trivial task is shown but is not a conformance criterion.
//
// Statuses: ok, failing (an experiment would not work or would not be trustworthy), unverified (could not be
// checked here, or the tool does not offer a way). Exit code: 0 all ok, 1 a failing check (or a usage error),
// 2 nothing failing but something unverified.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cairnHome } from '../install/state.mjs';
import { currentVersion } from '../version.mjs';
import { WorkspaceManager } from '../workspace/manager.mjs';
import { resolveLaunch } from '../workspace/launch.mjs';
import { workspaceTools } from '../workspace/tools.mjs';
import { decide } from './approvals.mjs';
import { liveCost, resolveCaps } from './cost.mjs';
import { runOracle, scopeViolations } from './oracle.mjs';
import { isolatedProfiles, isolationFor, profileInfo, profilePaths } from './profile.mjs';
import { sessionEnv } from './run.mjs';
import { runSession } from './session.mjs';
import { materialise, validateTask } from './task.mjs';

export const CHECK_SCHEMA = 'cairn.eval-check/1';
export const NOT_DATA = 'A conformance run is not data: nothing here is written to the experiment results, read by a cost estimate or used in any comparison.';
const STATUS_WAIT_MS = 20_000;

// ---- the built-in trivial task ----

const TASK = Object.freeze({
  schema: 'cairn.eval-task/1', id: 'check-hello', family: 'check', split: 'tune',
  prompt: 'Create a file named hello.txt in the current folder. It must contain the single word ok. Do nothing else.',
  fixture: { kind: 'dir', path: 'fixture' },
  oracle: { kind: 'node-test', hiddenDir: 'hidden', allowedPaths: ['hello.txt'], forbiddenPaths: ['checks/**'], onlyExtensions: ['.txt'] },
  approvals: { commands: [] }, expects: [], timeoutSec: 300, maxTurns: 2,
});
const HIDDEN = [
  "import assert from 'node:assert/strict';",
  "import { readFileSync } from 'node:fs';",
  "import test from 'node:test';",
  '',
  "test('hello.txt says ok', () => {",
  "  assert.equal(readFileSync(new URL('../hello.txt', import.meta.url), 'utf8').trim(), 'ok');",
  '});',
  '',
].join('\n');

/** The trivial task as the runner expects it, with its fixture and hidden check written to a private temp folder. */
function builtInTask() {
  const verdict = validateTask(TASK, { dirName: TASK.id });
  if (verdict.errors.length) throw new Error(`the built-in check task is invalid: ${verdict.errors.join('; ')}`);
  const root = mkdtempSync(join(tmpdir(), 'cairn-check-task-'));
  mkdirSync(join(root, 'fixture'), { recursive: true });
  mkdirSync(join(root, 'hidden', 'checks'), { recursive: true });
  writeFileSync(join(root, 'fixture', 'README.md'), 'An empty folder for the conformance check.\n');
  writeFileSync(join(root, 'hidden', 'checks', 'hello.check.mjs'), HIDDEN);
  const task = { ...TASK, taskDir: root, paths: { fixture: join(root, 'fixture'), module: null, hidden: join(root, 'hidden'), framework: false }, promptSha256: null };
  return { task, cleanup: () => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) };
}

/** The approvals and the oracle, on the built-in task and a folder that is not the tool's: no tool, no model. */
export async function checkMachinery({ oracleTimeoutMs = 60_000 } = {}) {
  const built = builtInTask();
  const problems = [];
  const open = [];
  try {
    const first = await materialise(built.task);
    open.push(first);
    const edit = (path) => decide({ kind: 'edit' }, { dir: first.dir, task: built.task, locations: [path] });
    if (!edit(join(first.dir, 'hello.txt')).allow) problems.push('an edit of hello.txt (inside the task scope) was refused');
    if (edit(join(first.dir, '..', 'outside.txt')).allow) problems.push('an edit outside the session folder was granted');
    if (edit(join(first.dir, 'notes.md')).allow) problems.push('an edit outside the task scope was granted');
    if (decide({ kind: 'fetch', title: 'fetch https://example.invalid' }, { dir: first.dir, task: built.task }).allow) problems.push('a fetch request was granted');
    if (decide({ kind: 'execute', command: 'rm -rf .' }, { dir: first.dir, task: built.task }).allow) problems.push('a command outside the allowlist was granted');
    if (!decide({ kind: 'read', title: 'read' }, { dir: first.dir, task: built.task, locations: [join(first.dir, 'README.md')] }).allow) problems.push('a read inside the session folder was refused');
    if (!scopeViolations(built.task.oracle, { added: ['other.txt'], modified: [], deleted: [] }).length) problems.push('the oracle scope accepted a file the task does not allow');
    const untouched = await runOracle({ oracle: built.task.oracle, dir: first.dir, before: first.before, hidden: first.hidden, timeoutMs: oracleTimeoutMs });
    if (untouched.pass) problems.push('the oracle passed a folder where nothing was done');
    const second = await materialise(built.task);
    open.push(second);
    writeFileSync(join(second.dir, 'hello.txt'), 'ok\n');
    const solved = await runOracle({ oracle: built.task.oracle, dir: second.dir, before: second.before, hidden: second.hidden, timeoutMs: oracleTimeoutMs });
    if (!solved.pass) problems.push(`the oracle failed the right answer (${solved.detail})`);
  } catch (error) {
    problems.push(`it could not run: ${error.message}`);
  } finally {
    for (const item of open) { try { item.cleanup(); } catch { /* the OS cleans the temp folder */ } }
    built.cleanup();
  }
  return problems;
}

// ---- one tool ----

const row = (id, label, status, detail, fix = null) => ({ id, label, status, detail, fix });
const clip = (text, length = 160) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, length);

function defaultRun(file, args, { env, timeoutMs = STATUS_WAIT_MS } = {}) {
  const out = spawnSync(file, args, { env, encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: out.status, stdout: out.stdout ?? '', stderr: out.stderr ?? '', error: out.error ? out.error.message : null, signal: out.signal ?? null };
}

/** The sign-in of the tool inside the isolated profile, asked with the tool's own no-cost command. */
function signInCheck({ spec, tool, env, info, run }) {
  const fix = `cairn eval profile --tool ${tool.id}, then in a separate terminal: ${info.signIn.current}`;
  if (!spec.login.status) return row('signed-in', 'signed in (inside the profile)', 'unverified', `${tool.name} offers no no-cost command that says whether it is signed in (\`${spec.login.check}\` is not one)`, `sign in once inside the profile: ${info.signIn.current}; --live then shows whether a session works`);
  const launch = tool.launch ?? (tool.command ? resolveLaunch(tool.command) : null);
  if (!launch?.ok) return row('signed-in', 'signed in (inside the profile)', 'unverified', 'the program could not be launched to ask', null);
  const out = run(launch.file, [...(launch.prefix ?? []), ...spec.login.status], { env, timeoutMs: STATUS_WAIT_MS });
  const text = `${out.stdout}\n${out.stderr}`;
  if (out.error || out.signal) return row('signed-in', 'signed in (inside the profile)', 'unverified', `\`${spec.login.check}\` did not answer (${clip(out.error ?? out.signal, 80)})`, null);
  if (spec.login.signedOut.test(text)) return row('signed-in', 'signed in (inside the profile)', 'failing', `not signed in inside the isolated profile (\`${spec.login.check}\` says so)`, fix);
  if (out.status === 0) return row('signed-in', 'signed in (inside the profile)', 'ok', `\`${spec.login.check}\` succeeds inside the isolated profile`);
  return row('signed-in', 'signed in (inside the profile)', 'unverified', `\`${spec.login.check}\` exited ${out.status} with an answer Cairn does not recognise: ${clip(text, 100)}`, fix);
}

function costRow({ spec, tool }) {
  if (liveCost(tool)) return row('cost', 'cost', 'ok', `reported while a session runs, in ${tool.unit}: --cap works`);
  const cap = `--max-sessions N is the cap (a --cap in ${tool.unit} cannot be enforced)`;
  if (spec.cost) return row('cost', 'cost', 'unverified', `afterwards, from the tool's own session file, in ${tool.unit}; not yet seen on a real session here; ${cap}`, `cairn eval check --tool ${tool.id} --live --yes --max-sessions 1`);
  return row('cost', 'cost', 'unverified', `not reported at all by this tool (results show "unreported"); ${cap}`, null);
}

async function liveRows({ tool, profiles, caps, makeManager, env, runDir, oracleTimeoutMs, clock }) {
  const { task, cleanup } = builtInTask();
  const rows = [];
  let profile = null;
  try {
    profile = await profiles.prepare({ tool, arm: 'cairn', candidate: null, runDir });
    profile.activate?.();
    const verified = profile.verify();
    if (!verified.ok) return [row('live-session', 'live: session lands in the profile', 'failing', `the profile does not match its hash before the session (${(verified.changed ?? []).join(', ')})`, null)];
    const session = await runSession({
      task, arm: 'cairn', profile, tool, model: null, makeManager, env: sessionEnv(env, profile.env, profile.removeEnv), runDir,
      maxBudgetUsd: caps.cap && liveCost(tool) ? caps.cap.value : null, clock, oracleTimeoutMs, rep: 1, runSeed: 'check',
    });
    if (session.status !== 'ran') {
      return [row('live-session', 'live: session lands in the profile', 'failing', `the session did not run: ${clip(session.error, 200)}`, `check the sign-in and \`cairn eval check --tool ${tool.id}\` without --live`),
        row('live-usage', 'live: usage captured', 'unverified', 'no session ran'), row('live-oracle', 'live: oracle judged', 'unverified', 'no session ran')];
    }
    const seen = profile.evidence?.(session) ?? { confirmed: null, detail: 'not checked' };
    rows.push(seen.confirmed === true ? row('live-session', 'live: session lands in the profile', 'ok', seen.detail)
      : seen.confirmed === false ? row('live-session', 'live: session lands in the profile', 'failing', `${seen.detail}: the tool is not using the isolated profile, so an experiment would run on your own`, `cairn eval profile --tool ${tool.id} (the verified and unverified list says what is known)`)
        : row('live-session', 'live: session lands in the profile', 'unverified', seen.detail));
    let cost = session.cost;
    if (!Number.isFinite(cost?.value) && profile.cost) {
      try { const found = profile.cost(session); if (found && Number.isFinite(found.value)) cost = { unit: tool.unit, value: found.value, source: found.source }; } catch { /* reported below as not recorded */ }
    }
    const tokens = [session.usage?.inputTokens, session.usage?.outputTokens].filter(Number.isFinite);
    const parts = [tokens.length ? `${session.usage.inputTokens ?? '-'} in / ${session.usage.outputTokens ?? '-'} out tokens` : null, Number.isFinite(cost?.value) ? `${cost.value} ${cost.unit} (${cost.source})` : null].filter(Boolean);
    rows.push(parts.length ? row('live-usage', 'live: usage captured', 'ok', parts.join('; '))
      : row('live-usage', 'live: usage captured', 'unverified', 'no token or cost number reached Cairn from this session (results show "unreported")', null));
    const judged = session.oracle && typeof session.oracle.pass === 'boolean' && !session.oracle.error;
    rows.push(judged ? row('live-oracle', 'live: oracle judged', 'ok', `judged: the trivial task ${session.oracle.pass ? 'passed' : 'failed'} (shown, not a conformance criterion)`)
      : row('live-oracle', 'live: oracle judged', 'failing', `the oracle could not judge the session: ${clip(session.oracle?.error ?? session.oracle?.detail)}`, 'run `cairn eval check` without --live: the machinery row says whether the oracle works'));
    if (Number.isFinite(cost?.value) && !liveCost(tool)) rows.push({ replaceCost: row('cost', 'cost', 'ok', `afterwards, from the tool's own session file: ${cost.value} ${cost.unit} for the check session`) });
    else if (!Number.isFinite(cost?.value) && !liveCost(tool)) rows.push({ replaceCost: row('cost', 'cost', 'unverified', `the tool recorded no cost for the check session (results show "unreported"); --max-sessions N is the cap`) });
    return rows;
  } catch (error) {
    return [row('live-session', 'live: session lands in the profile', 'failing', `the check session could not run: ${clip(error.message, 200)}`, null)];
  } finally {
    try { profile?.cleanup(); } catch { /* the temp folder stays; the OS cleans it */ }
    cleanup();
  }
}

async function checkOne({ tool, home, env, tools: shared }) {
  const { profiles, run, makeManager, machinery, oracleTimeoutMs, clock, caps, live } = shared;
  const rows = [];
  const base = { id: tool.id, name: tool.name, version: tool.version ?? null, unit: tool.unit };
  if (!tool.found) {
    return { ...base, checks: [row('found', 'found', 'failing', `${tool.name} was not found on this computer`, tool.install || 'install it, then run `cairn workspace tools`')] };
  }
  rows.push(row('found', 'found', tool.version ? 'ok' : 'unverified', tool.version ? `version ${tool.version}` : 'found, but it did not report a version', null));
  let spec;
  try { spec = isolationFor(tool.id); } catch (error) {
    return { ...base, checks: [...rows, row('isolation', 'isolation', 'failing', clip(error.message, 400), 'use a tool Cairn can isolate (cairn eval check --tool all lists them)')] };
  }
  // isolation: a profile for each arm, inside Cairn's folder
  const runDir = mkdtempSync(join(tmpdir(), 'cairn-check-'));
  let baseline = null;
  let cairn = null;
  try {
    baseline = await profiles.prepare({ tool, arm: 'baseline', candidate: null, runDir });
    cairn = await profiles.prepare({ tool, arm: 'cairn', candidate: null, runDir });
    const paths = profilePaths({ home, toolId: tool.id });
    const inside = [baseline, cairn].every((profile) => String(profile.env[spec.folderVar]).startsWith(paths.base) && profile.dir.startsWith(paths.base));
    if (!inside) rows.push(row('isolation', 'isolation', 'failing', `${spec.folderVar} does not point inside Cairn's profile folder`, null));
    else if (baseline.manifest.parts?.surface === cairn.manifest.parts?.surface) rows.push(row('isolation', 'isolation', 'failing', 'the baseline and cairn arms are built identically, so they would not differ', 'run `cairn doctor`'));
    else rows.push(row('isolation', 'isolation', 'ok', `a profile for each arm; ${spec.folderVar} and the home folder point inside ${paths.base} (the candidate arm needs a --candidate and is built by the run)`));
  } catch (error) {
    rows.push(row('isolation', 'isolation', 'failing', `a profile could not be built: ${clip(error.message, 300)}`, 'run from a Cairn checkout or pass --brain-fixture <folder>'));
  }
  const info = profileInfo({ home, toolId: tool.id });
  if (baseline) {
    try {
      const paths = profilePaths({ home, toolId: tool.id });
      mkdirSync(paths.toolDir, { recursive: true });
      for (const dir of spec.redirectDirs ?? []) mkdirSync(join(paths.root, ...dir.split('/')), { recursive: true });
    } catch { /* the sign-in command below says what it found */ }
    rows.push(signInCheck({ spec, tool, env: sessionEnv(env, baseline.env, baseline.removeEnv), info, run }));
  } else rows.push(row('signed-in', 'signed in (inside the profile)', 'unverified', 'no profile to ask in'));
  for (const profile of [baseline, cairn]) { try { profile?.cleanup(); } catch { /* temp */ } }
  rows.push(machinery.length
    ? row('machinery', 'approvals and oracle', 'failing', machinery.join('; '), 'this is a defect in Cairn: run `cairn eval check --json` and report it')
    : row('machinery', 'approvals and oracle', 'ok', 'on a built-in task: in-scope edit granted; outside edit, fetch and stray command refused; oracle fails an untouched folder and passes the right file'));
  rows.push(costRow({ spec, tool }));
  const failing = rows.some((item) => item.status === 'failing');
  let liveState = null;
  if (live) {
    if (failing) rows.push(row('live', 'live session', 'unverified', 'not run: fix the failing checks above first (nothing was spent)', null));
    else {
      const extra = await liveRows({ tool, profiles, caps, makeManager, env, runDir, oracleTimeoutMs, clock });
      for (const item of extra) {
        if (item.replaceCost) rows.splice(rows.findIndex((entry) => entry.id === 'cost'), 1, item.replaceCost); else rows.push(item);
      }
      liveState = 'ran';
    }
  } else rows.push(row('live', 'live session', 'unverified', 'not run (it spends the tool\'s own unit): the session, usage and oracle are checked with --live', `cairn eval check --tool ${tool.id} --live --yes --max-sessions 1`));
  try { rmSync(runDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* temp */ }
  return { ...base, checks: rows, live: liveState };
}

// ---- the command ----

/**
 * @param {object} options parsed command line: tool, live, yes, cap, max-sessions, home, json, brain-fixture, pass-env
 * @param {object} seams { env, write, writeErr, tools, makeManager, profiles, run, clock, oracleTimeoutMs, now }
 * @returns {Promise<{ code: number, report?: object }>}
 */
export async function runCheck(options = {}, seams = {}) {
  const {
    env = process.env, write = (text) => process.stdout.write(text), writeErr = (text) => process.stderr.write(text),
    tools = workspaceTools, makeManager = (input) => new WorkspaceManager({ ...input, titleOf: () => null, titleDelays: [] }),
    profiles = null, run = defaultRun, clock = Date.now, oracleTimeoutMs, now = () => new Date(),
  } = seams;
  const fail = (message) => { writeErr(`${message}\n`); return { code: 1 }; };
  const home = cairnHome(options.home, env);
  const wanted = options.tool ?? 'all';
  const live = Boolean(options.live);
  const rows = await tools({ cairnHome: home, env });
  let selected;
  const skipped = [];
  if (wanted === 'all') {
    selected = [];
    for (const item of rows) {
      if (!item.found) { skipped.push({ id: item.id, name: item.name, why: 'not found on this computer' }); continue; }
      try { isolationFor(item.id); selected.push(item); } catch (error) { skipped.push({ id: item.id, name: item.name, why: `cannot be isolated: ${clip(error.message, 160)}` }); }
    }
    if (!selected.length) return fail(`No tool that Cairn can isolate was found on this computer. Tools: ${rows.map((item) => `${item.id}${item.found ? '' : ' (not found)'}`).join(', ')}.`);
  } else {
    const item = rows.find((entry) => entry.id === wanted);
    if (!item) return fail(`Unknown tool "${wanted}". Tools: ${rows.map((entry) => `${entry.id}${entry.found ? '' : ' (not found)'}`).join(', ')}, or all.`);
    selected = [item];
  }
  let caps = null;
  if (live) {
    if (wanted === 'all') return fail('--live runs one session, so it needs one tool: --tool <id>.');
    if (!options.yes) return fail('--live spends the tool\'s own unit (one trivial session): pass --yes to start, with --max-sessions 1 (or --cap <value><unit> for a tool that reports cost while it runs).');
    try { caps = resolveCaps({ tool: selected[0], cap: options.cap, maxSessions: options['max-sessions'] }); } catch (error) { return fail(error.message); }
  } else if (options.cap !== undefined || options['max-sessions'] !== undefined || options.yes) {
    return fail('--yes, --cap and --max-sessions only go with --live.');
  }
  const provider = profiles ?? isolatedProfiles({ home, ...(options['brain-fixture'] ? { brainFixture: options['brain-fixture'] } : {}), passEnv: options['pass-env'] ?? [] });
  const machinery = await checkMachinery({ oracleTimeoutMs });
  const results = [];
  for (const item of selected) {
    results.push(await checkOne({ tool: item, home, env, tools: { profiles: provider, run, makeManager, machinery, oracleTimeoutMs, clock, caps, live } }));
  }
  const all = results.flatMap((entry) => entry.checks);
  const summary = { ok: all.filter((item) => item.status === 'ok').length, failing: all.filter((item) => item.status === 'failing').length, unverified: all.filter((item) => item.status === 'unverified').length };
  const code = summary.failing ? 1 : summary.unverified ? 2 : 0;
  const report = { schema: CHECK_SCHEMA, generated: now().toISOString(), cairnVersion: currentVersion(), notData: NOT_DATA, live, tools: results, skipped, summary, exitCode: code };
  write(options.json ? `${JSON.stringify(report, null, 2)}\n` : `${formatCheck(report)}\n`);
  return { code, report };
}

export function formatCheck(report) {
  const lines = [];
  for (const entry of report.tools) {
    lines.push(`${entry.name} (${entry.id})${entry.version ? ` ${entry.version}` : ''}${entry.unit ? `, counts in ${entry.unit}` : ''}`);
    const width = Math.max(...entry.checks.map((item) => item.label.length));
    for (const item of entry.checks) lines.push(`  ${item.label.padEnd(width)}  ${item.status.padEnd(10)}  ${item.detail}`);
    const fixes = entry.checks.filter((item) => item.status !== 'ok' && item.fix);
    if (fixes.length) { lines.push('  to fix:'); for (const item of fixes) lines.push(`    ${item.label}: ${item.fix}`); }
    lines.push('');
  }
  for (const item of report.skipped) lines.push(`skipped ${item.name} (${item.id}): ${item.why}`);
  if (report.skipped.length) lines.push('');
  lines.push(`${report.summary.ok} ok, ${report.summary.failing} failing, ${report.summary.unverified} unverified. ${report.live ? 'One live session was run in the cairn arm only. ' : ''}${NOT_DATA}`);
  lines.push('Exit code: 0 all ok, 1 a check failing, 2 nothing failing but something unverified.');
  return lines.join('\n');
}
