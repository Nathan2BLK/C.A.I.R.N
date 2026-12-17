// The runner answers every arm's permission requests with ONE set of rules. These tests pin that the answer does
// not depend on how a tool happens to word a request (a path, a `fileName`, a list of changes, the headers of a
// diff; relative or absolute; either kind of separator), that a pair whose arms were answered differently is
// warned about, and that a Copilot session's cost is read from the isolated profile's own session-state.
// Nothing here calls a model: the agent is the scripted fake (test/fixtures/eval/fake-agent.mjs) and the paths
// in the events are made up from a temporary folder.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { decide, diffPaths, editTargets, parseCommand } from '../core/eval/approvals.mjs';
import { Spend, capReached, resolveCaps, showCost } from '../core/eval/cost.mjs';
import { hashProfileDir } from '../core/eval/manifest.mjs';
import { TOOLS } from '../core/eval/profile.mjs';
import { approvalWarnings, runExperiment } from '../core/eval/run.mjs';
import { loadSuite } from '../core/eval/task.mjs';
import { readCopilotSessionUsage } from '../core/eval/usage-read.mjs';
import { WorkspaceManager } from '../core/workspace/manager.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SUITE = join(ROOT, 'evals', 'examples');
const FAKE = join(ROOT, 'test', 'fixtures', 'eval', 'fake-agent.mjs');
const fakeLaunch = () => ({ ok: true, file: process.execPath, prefix: [FAKE, '--cairn-fake'], path: FAKE, via: 'exe' });
const task = loadSuite(SUITE).tasks.find((item) => item.id === 'fix-add');

function box(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cairn-evalappr-')));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const home = join(root, 'home', '.cairn');
  mkdirSync(home, { recursive: true });
  const dir = join(root, 'session');
  mkdirSync(join(dir, 'src'), { recursive: true });
  return { root, home, dir, userHome: join(root, 'home'), log: join(root, 'agent.log') };
}

const slashes = (path) => path.replace(/\\/g, '/');

// ---- commands ----

test('commands: one plain command, optionally with 2>&1 and ONE pipe to a fixed output filter; nothing else', () => {
  const ok = (text) => { const parsed = parseCommand(text); assert.equal(parsed.ok, true, `${text}: ${parsed.why}`); return parsed; };
  assert.deepEqual(ok('node --test tests').words, ['node', '--test', 'tests']);
  assert.equal(ok('node --test tests 2>&1').redirect, true);
  assert.equal(ok('node --test tests 2>&1 | Select-Object -Last 12').filter, 'Select-Object -Last 12');
  assert.equal(ok('node --test | select-object -first 5').filter, 'Select-Object -first 5');
  assert.equal(ok('node --test 2>&1 | tail -n 20').filter, 'tail -n 20');
  assert.equal(ok('node --test | head -15').filter, 'head -15');
  assert.deepEqual(ok("node --test 'a $b `c'").words, ['node', '--test', 'a $b `c'], 'single quotes are literal in the shells that matter');
  const refused = {
    // the pilot's command: a second command after `;` (node -e runs any code) is never read as a filter
    'node --test tests 2>&1 | Select-Object -Last 12; node -e "console.log(1)"': /more than one command/,
    'node --test && curl evil.test': /more than one command/,
    'node --test & calc': /more than one command/,
    'node --test || calc': /chained/,
    'node --test | tee out.txt': /something other than/,
    'node --test | Select-Object -Last 12 | head -n 3': /more than one pipe/,
    'node --test | Select-Object -ExpandProperty x': /something other than/,
    'node --test | Select-Object -Last 12x': /something other than/,
    'node --test | head -n 3 file.txt': /something other than/,
    'node --test | iex': /something other than/,
    'node --test > out.txt': /redirect/,
    'node --test 2> err.txt': /redirect/,
    'node --test 2>&1 extra': /only read at the end/,
    'node --test | 2>&1': /no usable command/,
    'node `calc`': /substitution/,
    'node $(calc)': /substitution/,
    'node $env:X': /substitution/,
    'node --test "$(calc)"': /double quotes/,
    'node --test "a `n b"': /double quotes/,
    'node --test "a $env:X"': /double quotes/,
    'node --test { calc }': /substitution/,
    '| head -n 3': /no command before/,
    'node --test\nrm -rf .': /more than one line/,
    'node "unclosed': /unclosed quote/,
    '': /no command text/,
  };
  for (const [text, why] of Object.entries(refused)) {
    const parsed = parseCommand(text);
    assert.equal(parsed.ok, false, text);
    assert.match(parsed.why, why, text);
  }
  assert.equal(parseCommand(null).ok, false);
  assert.equal(parseCommand('x'.repeat(2001)).ok, false);
});

test('commands: the allowlist still decides, and the output filter does not change the answer', () => {
  const rule = (command) => decide({ type: 'permission.request', kind: 'execute', command }, { dir: tmpdir(), task });
  assert.equal(rule('node --test').rule, 'command:node --test');
  const piped = rule('node --test tests 2>&1 | Select-Object -Last 12');
  assert.equal(piped.allow, true);
  assert.equal(piped.rule, 'command:node --test');
  assert.match(piped.why, /stderr merged.*Select-Object -Last 12/);
  assert.equal(rule('npm test 2>&1 | Select-Object -Last 12').rule, 'command-not-listed', 'a filter never makes an unlisted command allowed');
  assert.equal(rule('node -e "process.exit(0)" | head -n 3').rule, 'command-not-listed');
  assert.equal(rule('node --test; node -e "x"').rule, 'command-not-plain');
  assert.match(rule('node --test; node -e "x"').why, /more than one command/);
});

// ---- diffs ----

test('diff headers: git and unified headers, create, delete, rename and patch forms; hunk content is never read as a header', () => {
  assert.deepEqual(diffPaths('diff --git a/src/x.mjs b/src/x.mjs\nindex 1..2 100644\n--- a/src/x.mjs\n+++ b/src/x.mjs\n@@ -1 +1 @@\n-a\n+b\n'), ['src/x.mjs', 'src/x.mjs', 'src/x.mjs']);
  assert.deepEqual(diffPaths('--- a/C:/work dir/src/x.mjs\t2020-01-01\n+++ b/C:/work dir/src/x.mjs\t2020-01-02\n@@ -1 +1 @@\n-a\n+b\n'), ['C:/work dir/src/x.mjs', 'C:/work dir/src/x.mjs']);
  assert.deepEqual(diffPaths('diff --git a/C:/work dir/src/x.mjs b/C:/work dir/src/x.mjs\n'), ['C:/work dir/src/x.mjs']);
  assert.deepEqual(diffPaths('--- /dev/null\n+++ b/src/new.mjs\n@@ -0,0 +1 @@\n+x\n'), ['src/new.mjs'], 'create');
  assert.deepEqual(diffPaths('--- a/src/old.mjs\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n'), ['src/old.mjs'], 'delete');
  assert.deepEqual(diffPaths('diff --git a/src/a.mjs b/src/b.mjs\nsimilarity index 100%\nrename from src/a.mjs\nrename to src/b.mjs\n'), ['src/a.mjs', 'src/b.mjs', 'src/a.mjs', 'src/b.mjs']);
  assert.deepEqual(diffPaths('*** Begin Patch\n*** Update File: src/x.mjs\n*** Move to: src/y.mjs\n*** Add File: src/z.mjs\n*** Delete File: src/w.mjs\n*** End Patch'), ['src/x.mjs', 'src/y.mjs', 'src/z.mjs', 'src/w.mjs']);
  // a removed line "-- sql comment" shows as "--- sql comment" inside the hunk: not a file
  assert.deepEqual(diffPaths('--- a/src/q.sql\n+++ b/src/q.sql\n@@ -1,2 +1,2 @@\n--- sql comment\n+++ new comment\n keep\n'), ['src/q.sql', 'src/q.sql']);
  // two files in one diff: the second header after the first hunk is a header again
  assert.deepEqual(diffPaths('--- a/one.mjs\n+++ b/one.mjs\n@@ -1 +1 @@\n-a\n+b\n--- a/two.mjs\n+++ b/two.mjs\n@@ -1 +1 @@\n-a\n+b\n'), ['one.mjs', 'one.mjs', 'two.mjs', 'two.mjs']);
  assert.deepEqual(diffPaths(''), []);
});

// ---- the same edit, every way a tool can word it ----

/** The same logical edit of `rel` (inside the session folder `dir`) in every shape a request has been seen to take. */
function shapes(dir, rel) {
  const abs = join(dir, ...rel.split('/'));
  const diff = (name) => `\ndiff --git a/${name} b/${name}\nindex 0000000..0000000 100644\n--- a/${name}\n+++ b/${name}\n@@ -1,1 +1,1 @@\n-const a = 1;\n+const a = 2;\n`;
  const request = (extra) => ({ type: 'permission.request', id: 'p1', callId: 'c1', kind: 'edit', title: 'Edit files', ...extra });
  const out = {
    // the pilot: the earlier tool call carried a RELATIVE path, the request an absolute one plus a fileName/diff payload
    'pilot: relative tool-call path, absolute request path, fileName + git diff': { event: request({ detail: abs, command: JSON.stringify({ fileName: abs, diff: diff(slashes(abs)) }, null, 2) }), locations: [`./${rel}`] },
    'absolute path only': { event: request({ detail: abs }), locations: [abs] },
    'request path only': { event: request({ detail: abs }), locations: null },
    'tool-call path only, relative': { event: request({}), locations: [rel] },
    'path key': { event: request({ command: JSON.stringify({ path: abs, old_str: 'a', new_str: 'b' }) }), locations: [] },
    'filePath key, relative': { event: request({ command: JSON.stringify({ filePath: rel }) }), locations: [] },
    'fileName key, relative': { event: request({ command: JSON.stringify({ fileName: rel }) }), locations: [] },
    'changes list of paths': { event: request({ command: JSON.stringify({ changes: [{ path: rel, kind: 'update' }] }) }), locations: [] },
    'changes object keyed by path': { event: request({ command: JSON.stringify({ changes: { [abs]: { type: 'update' } } }) }), locations: [] },
    'git diff, relative a/ b/ headers': { event: request({ command: JSON.stringify({ diff: diff(rel) }) }), locations: [] },
    'git diff, absolute headers with forward slashes': { event: request({ command: JSON.stringify({ diff: diff(slashes(abs)) }) }), locations: [] },
    'unified diff, ---/+++ only': { event: request({ command: JSON.stringify({ patch: `--- a/${rel}\n+++ b/${rel}\n@@ -1 +1 @@\n-a\n+b\n` }) }), locations: [] },
    'apply_patch text': { event: request({ command: JSON.stringify({ input: `*** Begin Patch\n*** Update File: ${rel}\n@@\n-a\n+b\n*** End Patch` }) }), locations: [] },
    'diff text as the whole command': { event: request({ command: diff(rel) }), locations: [] },
  };
  if (process.platform === 'win32') {
    out['backslashes, relative'] = { event: request({ command: JSON.stringify({ path: `.\\${rel.replace(/\//g, '\\')}` }) }), locations: [] };
    out['forward slashes, absolute'] = { event: request({ command: JSON.stringify({ path: slashes(abs) }) }), locations: [slashes(abs)] };
  }
  return out;
}

test('edits: the same logical edit gets the same decision in every payload shape, in scope and out of it', (t) => {
  const b = box(t);
  const cases = [
    ['src/math.mjs', true, 'edit-in-scope'],
    ['checks/math.check.mjs', false, 'edit-scope'],
    ['src/new-file.mjs', true, 'edit-in-scope'],
    ['package.json', false, 'edit-guard'],
    ['.github/workflows/ci.yml', false, 'edit-guard'],
    ['../escape.mjs', false, 'edit-guard'],
  ];
  for (const [rel, allow, rule] of cases) {
    const decisions = Object.entries(shapes(b.dir, rel)).map(([name, shape]) => ({ name, ...decide(shape.event, { dir: b.dir, task, locations: shape.locations }) }));
    for (const decision of decisions) {
      assert.equal(decision.allow, allow, `${rel} as "${decision.name}": ${decision.rule} ${decision.why}`);
      assert.equal(decision.rule, rule, `${rel} as "${decision.name}": ${decision.why}`);
    }
    assert.ok(decisions.length >= 14);
  }
});

test('edits: every file of a request is judged; one out of scope refuses it, and a file that cannot be told is refused with its own rule', (t) => {
  const b = box(t);
  const request = (command, extra = {}) => ({ type: 'permission.request', id: 'p1', kind: 'edit', command: typeof command === 'string' ? command : JSON.stringify(command), ...extra });
  const rule = (event, locations = null) => decide(event, { dir: b.dir, task, locations });
  assert.equal(rule(request({ changes: [{ path: 'src/a.mjs' }, { path: 'src/b.mjs' }] })).allow, true);
  const mixed = rule(request({ changes: [{ path: 'src/a.mjs' }, { path: 'checks/x.mjs' }] }));
  assert.equal(mixed.allow, false);
  assert.equal(mixed.rule, 'edit-scope');
  assert.match(mixed.why, /checks\/x\.mjs/);
  assert.equal(rule(request({ diff: '--- a/src/a.mjs\n+++ b/src/a.mjs\n@@ -1 +1 @@\n-a\n+b\n--- a/package.json\n+++ b/package.json\n@@ -1 +1 @@\n-a\n+b\n' })).rule, 'edit-guard', 'a second file in the diff is judged too');
  assert.equal(rule(request({ path: 'src/a.mjs' }), [join(b.dir, 'package.json')]).rule, 'edit-guard', 'the tool call may name a file the payload does not');
  // delete and rename: the old and the new name are both targets
  assert.equal(rule(request({ diff: '--- a/src/a.mjs\n+++ /dev/null\n@@ -1 +0,0 @@\n-a\n' })).allow, true);
  assert.equal(rule(request({ diff: 'diff --git a/src/a.mjs b/checks/b.mjs\nrename from src/a.mjs\nrename to checks/b.mjs\n' })).rule, 'edit-scope');
  assert.equal(rule(request({ diff: 'diff --git a/src/a.mjs b/src/b.mjs\nrename from src/a.mjs\nrename to src/b.mjs\n' })).allow, true);
  // what cannot be told is refused, never guessed
  for (const path of ['~/x.mjs', '$HOME/x.mjs', '%APPDATA%\\x.mjs', 'src/*.mjs', 'C:x.mjs', 'file:///tmp/x.mjs', 'https://example.test/x.mjs']) {
    const unknown = rule(request({ path }));
    assert.equal(unknown.allow, false, path);
    assert.equal(unknown.rule, 'edit-target-unknown', path);
  }
  assert.equal(rule(request({ nothing: 1 })).rule, 'edit-no-location');
  assert.equal(rule(request('not json at all')).rule, 'edit-no-location');
  assert.equal(rule(request({ path: '/etc/passwd' })).allow, false);
  const targets = editTargets(request({ path: 'src/a.mjs', fileName: join(b.dir, 'src', 'a.mjs') }), { dir: b.dir });
  assert.equal(targets.targets.length, 1, 'the same file named twice is one target');
});

test('edits: a link out of the session folder is still refused, however the request names it', (t) => {
  const b = box(t);
  const outside = join(b.root, 'outside');
  mkdirSync(outside);
  try { symlinkOrJunction(outside, join(b.dir, 'src', 'link')); } catch { t.skip('links cannot be created here'); return; }
  const event = { type: 'permission.request', id: 'p1', kind: 'edit', command: JSON.stringify({ fileName: 'src/link/x.mjs' }) };
  const decision = decide(event, { dir: b.dir, task });
  assert.equal(decision.allow, false);
  assert.equal(decision.rule, 'edit-guard');
});

function symlinkOrJunction(target, path) { symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir'); }

// ---- runs: both arms, the same answer ----

const toolRow = () => ({
  id: 'copilot', name: 'Fake Copilot', protocol: 'acp', found: true, version: '9.9.9', unit: 'premium-requests',
  supports: { resume: false, interrupt: true, cost: false, subAgents: false, models: false, approvals: true }, install: 'install it',
});

/** A profile like an isolated Copilot one: its own COPILOT_HOME, in which the fake agent leaves its session-state. */
function isolated(b, arm, agent) {
  const dir = join(b.root, `profile-${arm}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'instructions.md'), `profile ${arm}\n`);
  const first = hashFor(dir);
  return {
    arm, kind: 'test', dir, env: { FAKE_AGENT: JSON.stringify(agent[arm] ?? agent), FAKE_AGENT_LOG: b.log, COPILOT_HOME: dir },
    manifest: { sha256: first.sha256, files: first.files },
    verify: () => { const now = hashFor(dir); return { ok: now.sha256 === first.sha256, sha256: now.sha256 }; },
    isolation: { status: 'test' }, cleanup: () => {},
    readUsage: (session) => TOOLS.copilot.readUsage(dir, session),
  };
}
// The folder also receives the tool's session-state: only the definitions are hashed, like the real profile does.
function hashFor(dir) { return hashProfileDir(dir, { paths: ['instructions.md'] }); }

function runOptions(b, more = {}) {
  return { suite: SUITE, tool: 'copilot', arms: 'baseline,cairn', reps: '1', home: b.home, seed: '7', yes: true, task: 'fix-add', 'max-sessions': '99', ...more };
}

function runSeams(b) {
  const out = [];
  return {
    out,
    seams: {
      env: { ...process.env, CAIRN_HOME: b.home },
      write: (text) => out.push(text), writeErr: (text) => out.push(text),
      tools: async () => [toolRow()],
      makeManager: (input) => new WorkspaceManager({ ...input, userHome: b.userHome, resolve: fakeLaunch, titleOf: () => null, titleDelays: [] }),
      confirm: async () => true,
    },
  };
}

const answers = (b) => (existsSync(b.log) ? readFileSync(b.log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((line) => line.event === 'answer') : []);

test('run: the pilot\'s two arms word the same edit differently and are answered the same way, with no warning', async (t) => {
  const b = box(t);
  // baseline: the tool call names a relative path, the request an absolute one and a fileName + diff payload (as in the pilot).
  const sep = process.platform === 'win32' ? '\\' : '/';
  const inside = (...parts) => ['{cwd}', ...parts].join(sep);
  const diff = '\ndiff --git a/{cwd/}/src/math.mjs b/{cwd/}/src/math.mjs\n--- a/{cwd/}/src/math.mjs\n+++ b/{cwd/}/src/math.mjs\n@@ -1 +1 @@\n-a\n+b\n';
  const baseline = { turns: [[{ ask: { kind: 'edit', shape: 'pilot', raw: { callLocations: [['.', 'src', 'math.mjs'].join(sep)], requestLocations: [inside('src', 'math.mjs')], rawInput: { fileName: inside('src', 'math.mjs'), diff } } } }, { say: 'done' }]] };
  const cairn = { turns: [[{ ask: { kind: 'edit', shape: 'absolute', raw: { callLocations: [inside('src', 'math.mjs')], requestLocations: [inside('src', 'math.mjs')], rawInput: { path: inside('src', 'math.mjs'), old_str: 'a', new_str: 'b' } } } }, { say: 'done' }]] };
  const agent = { baseline, cairn };
  const { seams } = runSeams(b);
  const profiles = { prepare: async ({ arm }) => isolated(b, arm, agent) };
  const { result } = await runExperiment(runOptions(b), { ...seams, profiles });
  const edits = answers(b);
  assert.deepEqual(edits.map((line) => line.chosen).sort(), ['yes', 'yes'], JSON.stringify(result.sessions.map((s) => s.approvals.refusedList)));
  for (const session of result.sessions) {
    assert.equal(session.approvals.refused, 0, session.arm);
    assert.equal(session.approvals.byRule['edit-in-scope'], 1, session.arm);
  }
  assert.deepEqual(result.pairs[0].warnings, []);
  assert.equal(result.summary.paired.withWarnings, 0);
});

test('run: arms refused different requests get the asymmetric-approvals warning, on the pair and in the summary', async (t) => {
  const b = box(t);
  const edit = { ask: { kind: 'edit', paths: ['src/math.mjs'] } };
  const agent = {
    baseline: { turns: [[edit, { say: 'done' }]] },
    cairn: { turns: [[edit, { ask: { kind: 'execute', command: 'node --test tests 2>&1 | Select-Object -Last 12; node -e "1"' } }, { say: 'done' }]] },
  };
  const { seams, out } = runSeams(b);
  const { result } = await runExperiment(runOptions(b), { ...seams, profiles: { prepare: async ({ arm }) => isolated(b, arm, agent) } });
  const refused = (arm) => result.sessions.find((session) => session.arm === arm).approvals;
  assert.equal(refused('baseline').refused, 0);
  assert.equal(refused('cairn').refused, 1);
  assert.deepEqual(refused('cairn').refusedByRule, { 'command-not-plain': 1 });
  assert.equal(refused('cairn').refusedList[0].rule, 'command-not-plain');
  assert.equal(result.pairs[0].warnings.length, 1);
  assert.equal(result.pairs[0].warnings[0].code, 'asymmetric-approvals');
  assert.match(result.pairs[0].warnings[0].detail, /baseline refused 0 request\(s\); cairn refused 1 request\(s\) \(command-not-plain 1\).*confounded by the runner/);
  assert.equal(result.summary.paired.withWarnings, 1);
  assert.match(result.summary.note, /1 complete pair\(s\) carry the asymmetric-approvals warning.*NOT evidence/);
  assert.equal(result.summary.bySplit.tune.paired.withWarnings, 1);
  assert.match(out.join(''), /warning: pair .*asymmetric-approvals: baseline refused 0/);
});

test('approvalWarnings: the same refusals in the same rules are symmetric, anything else is flagged, an unfinished pair is not judged', () => {
  const ran = (refused, byRule) => ({ status: 'ran', approvals: { refused, refusedByRule: byRule, refusedList: [] } });
  const arms = ['baseline', 'cairn'];
  assert.deepEqual(approvalWarnings(ran(0, {}), ran(0, {}), arms), []);
  assert.deepEqual(approvalWarnings(ran(1, { 'edit-scope': 1 }), ran(1, { 'edit-scope': 1 }), arms), []);
  assert.equal(approvalWarnings(ran(1, { 'edit-guard': 1 }), ran(1, { 'command-not-plain': 1 }), arms).length, 1, 'same count, other rule');
  assert.equal(approvalWarnings(ran(2, { 'edit-scope': 2 }), ran(1, { 'edit-scope': 1 }), arms).length, 1, 'same rule, other count');
  assert.deepEqual(approvalWarnings(ran(1, { 'edit-scope': 1 }), { status: 'setup-failed' }, arms), []);
  // a result written by an older runner has no refusedByRule: the listed refusals are counted instead
  const old = { status: 'ran', approvals: { refused: 1, refusedList: [{ rule: 'edit-guard' }] } };
  assert.equal(approvalWarnings(old, ran(1, { 'edit-guard': 1 }), arms).length, 0);
});

// ---- cost from the isolated profile's session-state ----

const event = (type, data) => JSON.stringify({ type, data, timestamp: '2026-01-01T00:00:00.000Z' });
const usage = (nano, extra = {}) => event('session.usage_record', { usage: { model: 'm', aiCreditsStatus: 'complete', inputTokens: 100, outputTokens: 10, cacheReadTokens: 60, cacheWriteTokens: 20, copilotUsage: { totalNanoAiu: nano }, ...extra } });

function stateFolder(t, id, lines) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-evalstate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'session-state', id), { recursive: true });
  if (lines) writeFileSync(join(root, 'session-state', id, 'events.jsonl'), `${lines.join('\n')}\n`);
  return root;
}

test('cost read: the session\'s own total, the records, the checkpoint; what is missing is said and the cost stays unreported', (t) => {
  const id = '5e27693f-dea1-4fca-a364-d07dd632d1d2';
  const records = [usage(4_161_090_000), usage(499_600_000), usage(613_460_000)];
  const shutdown = event('session.shutdown', { accountingSnapshot: { totalNanoAiu: 5_274_150_000.0, aiCreditsStatus: 'complete' } });
  const read = (lines, sessionId = id) => readCopilotSessionUsage({ toolDir: stateFolder(t, sessionId, lines), toolSessionId: sessionId });

  const full = read([...records, event('session.usage_checkpoint', { totalNanoAiu: 1 }), shutdown]);
  assert.equal(full.ok, true);
  assert.equal(full.unit, 'nano_aiu');
  assert.equal(full.value, 5_274_150_000);
  assert.equal(full.source, 'session.shutdown');
  assert.equal(full.calls, 3);
  assert.deepEqual(full.tokens, { input: 300, output: 30, cacheRead: 180, cacheWrite: 60, note: 'input includes the cache tokens, as the tool counts it' });
  assert.equal(full.from, `session-state/${id}/events.jsonl`);
  assert.deepEqual(full.notes, []);
  assert.equal(showCost(2_000_000_000, full.unit), '2.0000 aiu');

  const noShutdown = read(records);
  assert.equal(noShutdown.value, 5_274_150_000);
  assert.equal(noShutdown.source, 'session.usage_record');
  assert.match(noShutdown.notes.join(), /no session\.shutdown event/);

  const checkpointOnly = read([event('session.usage_checkpoint', { totalNanoAiu: 777 })]);
  assert.equal(checkpointOnly.value, 777);
  assert.equal(checkpointOnly.source, 'session.usage_checkpoint');

  const differs = read([usage(1), shutdown]);
  assert.equal(differs.value, 5_274_150_000, 'the session\'s own total wins');
  assert.match(differs.notes.join(), /differs from the sum/);

  assert.match(read(['{ not json', ...records, shutdown]).notes.join(), /1 unreadable line/);

  const partial = read([usage(5, { aiCreditsStatus: 'pending' })]);
  assert.equal(partial.ok, false);
  assert.match(partial.reason, /"pending", not complete/);

  const empty = read([event('session.start', {}), event('user.message', {})]);
  assert.equal(empty.ok, false);
  assert.match(empty.reason, /holds no session\.usage_record, session\.usage_checkpoint or session\.shutdown event/);

  const missing = readCopilotSessionUsage({ toolDir: stateFolder(t, id, null), toolSessionId: id });
  assert.equal(missing.ok, false);
  assert.match(missing.reason, new RegExp(`no session-state/${id}/events\\.jsonl in the isolated profile`));
  assert.match(readCopilotSessionUsage({ toolDir: tmpdir(), toolSessionId: null }).reason, /did not report its session id/);
  assert.equal(readCopilotSessionUsage({ toolDir: tmpdir(), toolSessionId: '../../x' }).ok, false, 'an id is never a path');
});

test('cost read: the isolated profile of Copilot reads it, Claude Code has nothing to read', () => {
  assert.equal(typeof TOOLS.copilot.readUsage, 'function');
  assert.equal(TOOLS['claude-code'].readUsage, undefined);
});

test('run: Copilot\'s cost is read from the isolated session-state after each session, in nano_aiu, with its source', async (t) => {
  const b = box(t);
  const agent = { turns: [[{ sessionState: { usageNanoAiu: [1_500_000_000, 500_000_000] } }, { say: 'done' }]] };
  const { seams, out } = runSeams(b);
  const { code, result } = await runExperiment(runOptions(b), { ...seams, profiles: { prepare: async ({ arm }) => isolated(b, arm, agent) } });
  assert.equal(code, 0);
  for (const session of result.sessions) {
    assert.equal(session.cost.unit, 'nano_aiu');
    assert.equal(session.cost.value, 2_000_000_000);
    assert.equal(session.cost.source, 'isolated-session-state:session.shutdown');
    assert.equal(session.cost.from, 'session-state/fake-session-0001/events.jsonl');
    assert.equal(session.cost.calls, 2);
    assert.equal(session.cost.tokens.output, 30);
  }
  assert.equal(result.summary.byArm.baseline.costs.nano_aiu.total, 2_000_000_000, 'its own unit, never mixed with premium-requests');
  assert.equal(result.summary.byArm.baseline.costs['premium-requests'], undefined);
  assert.equal(result.tool.costAfterSession.unit, 'nano_aiu');
  assert.match(out.join(''), /2\.0000 aiu/);
  assert.match(out.join(''), /2\.0000 aiu\/session \(1\/1 reported\)/);
});

test('run: when the isolated session-state has no usage the cost stays unreported and says what is missing', async (t) => {
  const b = box(t);
  const agent = { turns: [[{ say: 'done' }]] };
  const { seams } = runSeams(b);
  const { result } = await runExperiment(runOptions(b), { ...seams, profiles: { prepare: async ({ arm }) => isolated(b, arm, agent) } });
  for (const session of result.sessions) {
    assert.equal(session.cost.value, null);
    assert.equal(session.cost.unit, 'premium-requests');
    assert.equal(session.cost.source, 'unreported');
    assert.match(session.cost.reason, /no session-state\/fake-session-0001\/events\.jsonl in the isolated profile/);
  }
});

test('caps: --cap <n>aiu works for Copilot between sessions, needs --max-sessions as the hard limit, and nothing else is converted', () => {
  const copilot = toolRow();
  assert.throws(() => resolveCaps({ tool: copilot, cap: '5aiu' }), /needs --max-sessions N as the hard limit/);
  const caps = resolveCaps({ tool: copilot, cap: '5aiu', maxSessions: '4' });
  assert.deepEqual(caps.cap, { value: 5, unit: 'aiu' });
  assert.equal(caps.maxSessions, 4);
  assert.match(caps.notes.join(), /checked between sessions.*nano_aiu.*hard limit/);
  assert.throws(() => resolveCaps({ tool: copilot, cap: '5usd', maxSessions: '4' }), /cannot be enforced.*cap in aiu.*works for Fake Copilot/);
  assert.throws(() => resolveCaps({ tool: { ...copilot, id: 'kiro' }, cap: '5aiu', maxSessions: '4' }), /cannot be enforced/, 'only a tool whose cost is read afterwards takes an aiu cap');
  const spend = new Spend();
  spend.add({ unit: 'nano_aiu', value: 2_000_000_000 });
  spend.add({ unit: 'credits', value: 900 });
  assert.equal(capReached({ spend, cap: { value: 2.5, unit: 'aiu' }, maxSessions: 9, tool: copilot }), null);
  assert.match(capReached({ spend, cap: { value: 2, unit: 'aiu' }, maxSessions: 9, tool: copilot }), /^cap: 2\.0000 of 2 aiu spent/);
  assert.match(capReached({ spend, cap: { value: 2, unit: 'aiu' }, maxSessions: 2, tool: copilot }), /^max-sessions:/);
});

test('run: an aiu cap stops between sessions once the read costs reach it; --max-sessions is the hard limit', async (t) => {
  const b = box(t);
  const agent = { turns: [[{ sessionState: { usageNanoAiu: [1_000_000_000] } }, { say: 'done' }]] };
  const { seams } = runSeams(b);
  const { code, result } = await runExperiment(runOptions(b, { reps: '3', cap: '2aiu', 'max-sessions': '9' }), { ...seams, profiles: { prepare: async ({ arm }) => isolated(b, arm, agent) } });
  assert.equal(code, 2);
  assert.equal(result.sessions.length, 2, '1 aiu then 2 aiu: the cap of 2 is reached before the third session');
  assert.match(result.aborts[0].reason, /^cap: 2\.0000 of 2 aiu spent/);
  assert.equal(result.skipped.length, 4);
  const hard = await runExperiment(runOptions(b, { reps: '3', cap: '50aiu', 'max-sessions': '3' }), { ...seams, profiles: { prepare: async ({ arm }) => isolated(b, arm, agent) } });
  assert.equal(hard.result.sessions.length, 3);
  assert.match(hard.result.aborts[0].reason, /^max-sessions: 3 of 3/);
});

test('run: an aiu cap cannot be enforced for a session whose cost cannot be read, so the run stops there and says why', async (t) => {
  const b = box(t);
  const agent = { turns: [[{ say: 'done' }]] };
  const { seams } = runSeams(b);
  const { code, result } = await runExperiment(runOptions(b, { reps: '3', cap: '2aiu', 'max-sessions': '9' }), { ...seams, profiles: { prepare: async ({ arm }) => isolated(b, arm, agent) } });
  assert.equal(code, 2);
  assert.equal(result.sessions.length, 1);
  assert.match(result.aborts[0].reason, /^cost-unreported: no session-state\/fake-session-0001\/events\.jsonl in the isolated profile.*cannot be enforced/);
  assert.equal(result.skipped.length, 5);
});

test('run: a plan for Copilot says its cost is read after each session', async (t) => {
  const b = box(t);
  const { seams, out } = runSeams(b);
  await runExperiment(runOptions(b, { 'dry-run': true, cap: '3aiu', 'max-sessions': '4' }), seams);
  const text = out.join('');
  assert.match(text, /cost: unknown until a pilot has run \(Fake Copilot counts in premium-requests, and does not report it while a session runs\)\. It leaves the exact cost in its session folder/);
  assert.match(text, /caps: 3 aiu, at most 4 session\(s\)/);
});
