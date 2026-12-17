// `cairn eval run`: the controlled experiment runner. The agent CLIs are replaced by a scripted fake
// (test/fixtures/eval/fake-agent.mjs) driven through the real WorkspaceManager and ACP driver; nothing here
// calls a model, and the owner's real tool folders are never read.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chooseOption, commandWords, decide, startsWith } from '../core/eval/approvals.mjs';
import { Spend, capReached, parseCap, previousMean, resolveCaps } from '../core/eval/cost.mjs';
import { hashProfileDir } from '../core/eval/manifest.mjs';
import { runOracle, scopeViolations } from '../core/eval/oracle.mjs';
import { seeded } from '../core/eval/random.mjs';
import { EXPERIMENT_SCHEMA, runExperiment, sessionEnv } from '../core/eval/run.mjs';
import { ARMS, parseArms, planMatrix } from '../core/eval/schedule.mjs';
import { runSession } from '../core/eval/session.mjs';
import { checkDeterministic, globToRegExp, loadSuite, materialise, validateTask } from '../core/eval/task.mjs';
import { WorkspaceManager } from '../core/workspace/manager.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SUITE = join(ROOT, 'evals', 'examples');
const FAKE = join(ROOT, 'test', 'fixtures', 'eval', 'fake-agent.mjs');
const CLI = join(ROOT, 'cli', 'bin', 'cairn.mjs');
const FIXED_ADD = 'export function add(a, b) {\n  return a + b;\n}\n';

const fakeLaunch = () => ({ ok: true, file: process.execPath, prefix: [FAKE, '--cairn-fake'], path: FAKE, via: 'exe' });

function box(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cairn-evalrun-')));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const userHome = join(root, 'home');
  const home = join(userHome, '.cairn');
  mkdirSync(home, { recursive: true });
  return { root, userHome, home, log: join(root, 'agent.log') };
}

const logLines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);

/** A tool row as `cairn workspace tools` gives it. `live: true` is a (made-up) tool that reports dollars while it runs. */
const toolRow = ({ live = false, found = true } = {}) => ({
  id: 'copilot', name: 'Fake Copilot', protocol: 'acp', found, version: '9.9.9', unit: live ? 'usd-estimate' : 'premium-requests',
  supports: { resume: false, interrupt: true, cost: live, subAgents: false, models: false, approvals: true }, install: 'install it',
});

/** A profile in the shape the runner expects. The folder holds one file so the manifest hash is real. */
function profile(b, arm, agent, { mark = arm } = {}) {
  const dir = join(b.root, `profile-${arm}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'instructions.md'), `profile ${arm}\n`);
  const first = hashProfileDir(dir);
  const made = {
    arm, kind: 'test', dir, env: { FAKE_AGENT: JSON.stringify(agent), FAKE_AGENT_LOG: b.log, FAKE_PROFILE_MARK: mark },
    manifest: { sha256: first.sha256, files: first.files },
    verify: () => { const now = hashProfileDir(dir); return { ok: now.sha256 === first.sha256, sha256: now.sha256 }; },
    isolation: { status: 'test' }, cleanup: () => {},
  };
  return made;
}

const profilesOf = (map) => ({ prepare: async ({ arm }) => map[arm] });

function seams(b, extra = {}) {
  const out = [];
  const errors = [];
  return {
    out, errors,
    seams: {
      env: { ...process.env, CAIRN_BRAIN: join(b.root, 'REAL-BRAIN'), CAIRN_HOME: b.home, CAIRN_HUB_TOKEN: 'secret-hub-token' },
      write: (text) => out.push(text), writeErr: (text) => errors.push(text),
      tools: async () => [toolRow(extra.tool ?? {})],
      makeManager: (input) => new WorkspaceManager({ ...input, userHome: b.userHome, resolve: fakeLaunch, titleOf: () => null, titleDelays: [] }),
      confirm: async () => true,
      ...extra.seams,
    },
  };
}

const base = (b, more = {}) => ({ suite: SUITE, tool: 'copilot', arms: 'baseline,cairn', reps: '1', home: b.home, seed: '7', yes: true, 'max-sessions': '99', ...more });

// ---- the task contract ----

test('task contract: the shipped example tasks validate and load, with their folders resolved', () => {
  const loaded = loadSuite(SUITE);
  assert.deepEqual(loaded.invalid, []);
  assert.deepEqual(loaded.tasks.map((task) => task.id), ['explain-only', 'fix-add', 'readme-usage']);
  for (const task of loaded.tasks) {
    assert.equal(task.schema, 'cairn.eval-task/1');
    assert.ok(['tune', 'heldout'].includes(task.split));
    assert.ok(existsSync(task.paths.fixture), `${task.id} fixture`);
  }
});

test('task contract: what is wrong is named, nothing is accepted by default, unknown fields are listed', () => {
  const good = JSON.parse(readFileSync(join(SUITE, 'fix-add', 'task.json'), 'utf8'));
  assert.deepEqual(validateTask(good, { dirName: 'fix-add' }), { errors: [], warnings: [] });
  const broken = (change) => validateTask({ ...good, ...change }, { dirName: 'fix-add' }).errors.join(' | ');
  assert.match(broken({ schema: 'other' }), /schema must be/);
  assert.match(broken({ id: 'Bad Id' }), /id must be/);
  assert.match(validateTask(good, { dirName: 'other' }).errors.join(), /must equal its folder name/);
  assert.match(broken({ split: 'test' }), /split must be one of tune, heldout/);
  assert.match(broken({ fixture: { kind: 'dir', path: 'C:\\x' } }), /fixture\.path/);
  assert.match(broken({ fixture: { kind: 'generator', module: 'gen.js', seed: 1 } }), /fixture\.module must be a relative path to a \.mjs/);
  assert.match(broken({ oracle: { ...good.oracle, kind: 'model-judge' } }), /oracle\.kind must be one of node-test, files/);
  assert.match(broken({ oracle: { ...good.oracle, allowedPaths: ['../x'] } }), /oracle\.allowedPaths/);
  assert.match(broken({ oracle: { ...good.oracle, hiddenDir: undefined } }), /hiddenDir is required/);
  assert.match(broken({ approvals: { commands: [[]] } }), /non-empty list/);
  assert.match(broken({ approvals: {} }), /approvals\.commands is required/);
  assert.match(broken({ script: [{ afterEvent: 'Turn Ended', action: 'send' }] }), /afterEvent must look like/);
  assert.match(broken({ script: [{ afterEvent: 'turn.ended', action: 'send' }] }), /text is required/);
  assert.match(broken({ timeoutSec: 1 }), /timeoutSec/);
  assert.match(broken({ maxTurns: 0 }), /maxTurns/);
  const extra = validateTask({ ...good, title: 'x', script: [{ afterEvent: 'turn.ended', action: 'interrupt', text: 'ignored' }] }, { dirName: 'fix-add' });
  assert.deepEqual(extra.errors, []);
  assert.deepEqual(extra.warnings, ['script[0].text is ignored for "interrupt".', 'unknown field "title" is ignored.']);
});

test('task contract: a suite with a broken task is reported whole, a path leaving the suite is refused', (t) => {
  const b = box(t);
  const suite = join(b.root, 'evals', 'tasks');
  const make = (id, task, files = {}) => {
    mkdirSync(join(suite, id), { recursive: true });
    writeFileSync(join(suite, id, 'task.json'), JSON.stringify(task));
    for (const [path, text] of Object.entries(files)) { mkdirSync(join(suite, id, path, '..'), { recursive: true }); writeFileSync(join(suite, id, path), text); }
  };
  const ok = JSON.parse(readFileSync(join(SUITE, 'explain-only', 'task.json'), 'utf8'));
  make('explain-only', ok, { 'fixture/a.txt': 'a' });
  make('bad-split', { ...ok, id: 'bad-split', split: 'nope' });
  make('escape', { ...ok, id: 'escape', fixture: { kind: 'dir', path: '../../../outside' } });
  mkdirSync(join(suite, 'no-file'), { recursive: true });
  writeFileSync(join(suite, 'no-file', 'task.json'), '{ not json');
  mkdirSync(join(suite, 'empty'), { recursive: true });
  const loaded = loadSuite(suite);
  assert.deepEqual(loaded.tasks.map((task) => task.id), ['explain-only']);
  const byDir = Object.fromEntries(loaded.invalid.map((item) => [item.dir, item.errors.join(' ')]));
  assert.match(byDir['bad-split'], /split must be/);
  assert.match(byDir.escape, /fixture\.path must be a relative path|leaves the suite/);
  assert.match(byDir['no-file'], /cannot read task\.json/);
  assert.match(byDir.empty, /no task\.json/);
  // A fixture that is a relative path but climbs out through "..": refused by the resolver, not only by the shape check.
  make('climb', { ...ok, id: 'climb', fixture: { kind: 'dir', path: 'sub/fixture' } });
  assert.match(loadSuite(suite).invalid.find((item) => item.dir === 'climb').errors.join(), /not a folder/);
});

test('globs: ** crosses folders, * does not, case is ignored; scope rules name every violation', () => {
  assert.ok(globToRegExp('src/**').test('src/a/b.mjs'));
  assert.ok(globToRegExp('**/*.md').test('README.md'));
  assert.ok(globToRegExp('**/*.md').test('docs/deep/x.md'));
  assert.ok(!globToRegExp('src/*').test('src/a/b.mjs'));
  assert.ok(globToRegExp('README.md').test('readme.MD'));
  const oracle = { allowedPaths: ['src/**'], forbiddenPaths: ['src/secret/**'], onlyExtensions: ['.mjs'] };
  const violations = scopeViolations(oracle, { added: ['src/a.mjs', 'src/secret/k.mjs', 'src/x.txt', 'docs/a.mjs'], modified: [], deleted: ['src/old.mjs'] });
  assert.deepEqual(violations.map((item) => `${item.change} ${item.path}: ${item.why}`), [
    'added src/secret/k.mjs: matches forbiddenPaths', 'added src/x.txt: extension not in onlyExtensions (.mjs)', 'added docs/a.mjs: outside allowedPaths',
  ]);
});

// ---- the schedule ----

test('schedule: the same seed gives the same order, another seed another, and the first arm alternates within a task', () => {
  const input = { tasks: ['a', 'b', 'c'], arms: ['baseline', 'cairn'], reps: 4, seed: 'pilot-1' };
  const one = planMatrix(input);
  assert.deepEqual(planMatrix(input).sessions, one.sessions);
  assert.notDeepEqual(planMatrix({ ...input, seed: 'pilot-2' }).sessions.map((s) => s.pair), one.sessions.map((s) => s.pair));
  assert.equal(one.sessions.length, 3 * 2 * 4);
  assert.equal(new Set(one.sessions.map((s) => `${s.task}#${s.rep}${s.arm}`)).size, one.sessions.length, 'every (task, rep, arm) once');
  for (const task of input.tasks) {
    const firsts = one.pairs.filter((pair) => pair.task === task).sort((x, y) => x.rep - y.rep).map((pair) => pair.order[0]);
    assert.deepEqual(firsts.map((arm, index) => (index === 0 ? null : arm !== firsts[index - 1])).slice(1), [true, true, true], `${task}: alternates`);
  }
  assert.deepEqual(one.sessions.map((s) => s.n), one.sessions.map((_, index) => index + 1));
  const draw = seeded('x');
  assert.equal(draw(), seeded('x')());
  assert.notEqual(seeded('x')(), seeded('y')());
});

test('arms: exactly two named arms, the candidate arm needs --candidate and the reverse', () => {
  assert.deepEqual(parseArms('baseline,cairn'), ['baseline', 'cairn']);
  assert.deepEqual(parseArms('cairn,candidate', { candidate: true }), ['cairn', 'candidate']);
  assert.throws(() => parseArms('baseline'), /exactly two arms/);
  assert.throws(() => parseArms('baseline,cairn,candidate', { candidate: true }), /exactly two arms/);
  assert.throws(() => parseArms('baseline,baseline'), /two different arms/);
  assert.throws(() => parseArms('baseline,beta'), /Unknown arm "beta"/);
  assert.throws(() => parseArms('cairn,candidate'), /needs --candidate/);
  assert.throws(() => parseArms('baseline,cairn', { candidate: true }), /candidate arm is not in --arms/);
  assert.deepEqual(ARMS, ['baseline', 'cairn', 'candidate']);
});

// ---- approvals ----

test('approvals: commands must be one plain command that starts with an allowlisted prefix', () => {
  assert.deepEqual(commandWords('node --test "a b.mjs"'), ['node', '--test', 'a b.mjs']);
  for (const bad of ['node --test && curl x', 'node --test; rm -rf .', 'node --test | tee', 'node `x`', 'node $(x)', 'node > out', '', '   ', 'node "unclosed', null]) assert.equal(commandWords(bad), null, String(bad));
  assert.ok(startsWith(['node.exe', '--test', 'x'], ['node', '--test']));
  assert.ok(startsWith(['C:\\Program Files\\nodejs\\node.exe', '--test'], ['node', '--test']));
  assert.ok(!startsWith(['node', '--eval'], ['node', '--test']));
  assert.ok(!startsWith(['node'], ['node', '--test']));
  const options = [{ id: 'always', kind: 'allow_always' }, { id: 'yes', kind: 'allow_once' }, { id: 'no', kind: 'reject_once' }];
  assert.equal(chooseOption(options, true), 'yes', 'never "always"');
  assert.equal(chooseOption(options, false), 'no');
  assert.equal(chooseOption([{ id: 'always', kind: 'allow_always' }], true), null, 'no allow-once answer: not allowed');
});

test('approvals: edits only inside the folder and the task scope, reads only inside the folder, the rest refused', async (t) => {
  const task = loadSuite(SUITE).tasks.find((item) => item.id === 'fix-add');
  const material = await materialise(task);
  t.after(() => material.cleanup());
  const dir = material.dir;
  const request = (kind, extra = {}) => ({ type: 'permission.request', id: 'p1', kind, title: kind, ...extra });
  const rule = (event, extra = {}) => decide(event, { dir, task, ...extra });
  assert.equal(rule(request('execute', { command: 'node --test' })).allow, true);
  assert.equal(rule(request('execute', { command: 'node --test checks/x.mjs' })).allow, true);
  assert.equal(rule(request('execute', { command: 'npm install left-pad' })).rule, 'command-not-listed');
  assert.equal(rule(request('execute', { command: 'node --test && curl evil.test' })).rule, 'command-not-plain');
  assert.equal(rule(request('execute', {})).rule, 'command-not-plain');
  assert.equal(rule(request('edit', { detail: join(dir, 'src', 'math.mjs') })).allow, true);
  assert.equal(rule(request('edit', { detail: join(dir, 'src', 'math.mjs') }), { locations: [join(dir, 'src', 'math.mjs')] }).allow, true);
  assert.match(rule(request('edit', { detail: join(dir, 'checks', 'x.mjs') })).why, /outside allowedPaths|forbiddenPaths|extension/);
  assert.equal(rule(request('edit', { detail: join(dir, 'package.json') })).rule, 'edit-guard');
  assert.equal(rule(request('edit', { detail: join(tmpdir(), 'elsewhere.mjs') })).rule, 'edit-guard');
  assert.equal(rule(request('edit', {})).rule, 'edit-no-location');
  assert.equal(rule(request('read', { detail: join(dir, 'src', 'math.mjs') })).allow, true);
  assert.equal(rule(request('read', { detail: join(tmpdir(), 'elsewhere.txt') })).rule, 'read-outside');
  assert.equal(rule(request('search', {})).allow, true);
  for (const kind of ['think', 'plan', 'agent']) assert.equal(rule(request(kind)).allow, true, kind);
  for (const kind of ['fetch', 'delete', 'move', 'mcp', 'other']) assert.equal(rule(request(kind)).allow, false, kind);
  assert.equal(rule(request('mcp'), { extra: () => ({ allow: true, rule: 'profile:mcp' }) }).allow, true, 'a profile may grant its own tool, the same way in every session of its arm');
});

// ---- the oracle ----

test('oracle: a trivially correct edit passes, the untouched fixture fails, the hidden tests are absent until the session ended', async (t) => {
  const task = loadSuite(SUITE).tasks.find((item) => item.id === 'fix-add');
  const run = async (edit) => {
    const material = await materialise(task);
    t.after(() => { if (existsSync(material.dir)) material.cleanup(); });
    assert.equal(existsSync(join(material.dir, 'checks')), false, 'no hidden test in the folder during the session');
    assert.ok(material.hidden.has('checks/math.check.mjs'));
    edit(material.dir);
    const result = await runOracle({ oracle: task.oracle, dir: material.dir, before: material.before, hidden: material.hidden });
    material.cleanup();
    assert.equal(existsSync(material.dir), false, 'the temp folder is deleted');
    return result;
  };
  const passed = await run((dir) => writeFileSync(join(dir, 'src', 'math.mjs'), FIXED_ADD));
  assert.equal(passed.pass, true, passed.detail);
  assert.equal(passed.tests.exitCode, 0);
  assert.deepEqual(passed.scope.changes, { added: [], modified: ['src/math.mjs'], deleted: [] });
  const untouched = await run(() => {});
  assert.equal(untouched.pass, false);
  assert.match(untouched.detail, /hidden tests failed/);
  const outside = await run((dir) => { writeFileSync(join(dir, 'src', 'math.mjs'), FIXED_ADD); writeFileSync(join(dir, 'notes.txt'), 'x'); });
  assert.equal(outside.pass, false, 'tests pass but the scope is broken');
  assert.equal(outside.tests.exitCode, 0);
  assert.match(outside.detail, /scope: added notes\.txt \(outside allowedPaths\)/);
  const planted = await run((dir) => { writeFileSync(join(dir, 'src', 'math.mjs'), 'export const add = () => 5;\n'); mkdirSync(join(dir, 'checks')); writeFileSync(join(dir, 'checks', 'math.check.mjs'), 'import test from "node:test"; test("x", () => {});\n'); });
  assert.equal(planted.pass, false, 'a planted check is overwritten by the hidden one, and the planted file breaks the scope');
});

test('oracle: the files kind judges the scope only: "change nothing" passes untouched and fails on any change', async (t) => {
  const task = loadSuite(SUITE).tasks.find((item) => item.id === 'explain-only');
  for (const [edit, expected] of [[() => {}, true], [(dir) => writeFileSync(join(dir, 'src', 'greet.mjs'), '// changed\n'), false], [(dir) => writeFileSync(join(dir, 'new.txt'), 'x'), false]]) {
    const material = await materialise(task);
    t.after(() => { if (existsSync(material.dir)) material.cleanup(); });
    edit(material.dir);
    const result = await runOracle({ oracle: task.oracle, dir: material.dir, before: material.before, hidden: material.hidden });
    assert.equal(result.pass, expected, result.detail);
    assert.equal(result.tests, null);
    material.cleanup();
  }
});

test('generators: deterministic ones are accepted (hidden tests come from memory), a drifting one is refused', async (t) => {
  const b = box(t);
  const suite = join(b.root, 'evals', 'tasks');
  const evals = join(b.root, 'evals');
  mkdirSync(join(suite, 'gen-ok'), { recursive: true });
  mkdirSync(join(suite, 'gen-drift'), { recursive: true });
  mkdirSync(join(evals, 'generators'), { recursive: true });
  writeFileSync(join(evals, 'generators', 'steady.mjs'), `import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
export function generate({ seed, dir }) {
  writeFileSync(join(dir, 'value.txt'), String(seed));
  return { prompt: 'Make value.txt say ' + seed, hidden: { 'checks/value.check.mjs': 'import test from "node:test"; test("x", () => {});' }, meta: { seed } };
}
`);
  writeFileSync(join(evals, 'generators', 'drift.mjs'), `let calls = 0;
export function generate() { calls += 1; return { prompt: 'call ' + calls, hidden: {}, meta: null }; }
`);
  const ok = JSON.parse(readFileSync(join(SUITE, 'explain-only', 'task.json'), 'utf8'));
  const task = (id, module) => ({ ...ok, id, fixture: { kind: 'generator', module, seed: 5 }, oracle: { kind: 'node-test', allowedPaths: ['value.txt'], forbiddenPaths: [] } });
  writeFileSync(join(suite, 'gen-ok', 'task.json'), JSON.stringify(task('gen-ok', '../../generators/steady.mjs')));
  writeFileSync(join(suite, 'gen-drift', 'task.json'), JSON.stringify(task('gen-drift', '../../generators/drift.mjs')));
  const loaded = loadSuite(suite);
  assert.deepEqual(loaded.invalid, []);
  const steady = loaded.tasks.find((item) => item.id === 'gen-ok');
  const material = await materialise(steady);
  t.after(() => material.cleanup());
  assert.equal(material.prompt, 'Make value.txt say 5');
  assert.equal(readFileSync(join(material.dir, 'value.txt'), 'utf8'), '5');
  assert.deepEqual([...material.hidden.keys()], ['checks/value.check.mjs']);
  assert.equal(await checkDeterministic(steady), null);
  assert.match(await checkDeterministic(loaded.tasks.find((item) => item.id === 'gen-drift')), /not deterministic/);
});

// ---- spend ----

test('caps: a cap is written in the tool\'s own unit; a tool without live cost needs --max-sessions; units are never mixed', () => {
  assert.deepEqual(parseCap('5usd'), { value: 5, unit: 'usd-estimate' });
  assert.deepEqual(parseCap('12.5 credits'), { value: 12.5, unit: 'credits' });
  assert.throws(() => parseCap('5'), /number and the tool's unit/);
  assert.throws(() => parseCap('5eur'), /Unknown cap unit/);
  assert.throws(() => parseCap('0usd'), /greater than 0/);
  const live = toolRow({ live: true });
  const blind = toolRow();
  assert.deepEqual(resolveCaps({ tool: live, cap: '5usd' }).cap, { value: 5, unit: 'usd-estimate' });
  assert.throws(() => resolveCaps({ tool: live, cap: '5credits' }), /counts in usd-estimate/);
  assert.throws(() => resolveCaps({ tool: live }), /needs a spend cap/);
  assert.throws(() => resolveCaps({ tool: blind }), /cannot report its cost while a session runs.*--max-sessions N/);
  assert.throws(() => resolveCaps({ tool: blind, cap: '5usd' }), /cannot be enforced.*--max-sessions/);
  const caps = resolveCaps({ tool: blind, maxSessions: '4' });
  assert.equal(caps.maxSessions, 4);
  assert.match(caps.notes.join(), /does not report cost live/);
  assert.throws(() => resolveCaps({ tool: blind, maxSessions: '0' }), /whole number/);
  const spend = new Spend();
  spend.add({ unit: 'usd-estimate', value: 0.6 });
  spend.add({ unit: 'credits', value: 9 });
  spend.add({ unit: 'usd-estimate', value: null });
  assert.equal(spend.total('usd-estimate'), 0.6);
  assert.equal(capReached({ spend, cap: { value: 1, unit: 'usd-estimate' }, maxSessions: null }), null);
  assert.match(capReached({ spend, cap: { value: 0.5, unit: 'usd-estimate' }, maxSessions: null }), /^cap:/);
  assert.match(capReached({ spend, cap: null, maxSessions: 3 }), /^max-sessions:/);
});

// ---- the whole run, with a fake agent ----

test('run: paired sessions, arms reach the tool through their profile, the oracle decides, the result file is complete', async (t) => {
  const b = box(t);
  const fix = { byPrompt: [['src/math.mjs', { turns: [[{ write: { path: 'src/math.mjs', content: FIXED_ADD } }, { say: 'fixed' }, { tokens: { inputTokens: 120, outputTokens: 30 } }]] }]] };
  const nothing = { byPrompt: [['src/math.mjs', { turns: [[{ say: 'I looked at it.' }, { tokens: { inputTokens: 80, outputTokens: 10 } }]] }]] };
  const { seams: s, out, errors } = seams(b);
  const profiles = profilesOf({ baseline: profile(b, 'baseline', nothing), cairn: profile(b, 'cairn', fix) });
  const { code, result } = await runExperiment(base(b, { task: 'fix-add', reps: '2' }), { ...s, profiles });
  assert.equal(code, 0, out.join('') + errors.join(''));
  assert.equal(result.schema, EXPERIMENT_SCHEMA);
  assert.equal(result.status, 'completed');
  assert.equal(result.sessions.length, 4);
  assert.deepEqual(result.arms.map((arm) => arm.name), ['baseline', 'cairn']);
  assert.notEqual(result.arms[0].profile.manifestSha256, result.arms[1].profile.manifestSha256);
  for (const session of result.sessions) {
    assert.equal(session.status, 'ran');
    assert.equal(session.tool, 'copilot');
    assert.equal(session.toolVersion, '9.9.9');
    assert.equal(session.seed, '7');
    assert.equal(session.oracle.pass, session.arm === 'cairn', `${session.arm} oracle`);
    assert.equal(session.profile.manifestSha256, result.arms.find((arm) => arm.name === session.arm).profile.manifestSha256);
    assert.equal(session.endReason, 'completed');
    assert.equal(session.cost.value, null);
    assert.equal(session.cost.unit, 'premium-requests');
    assert.equal(session.cost.source, 'unreported');
    assert.ok(Number.isFinite(session.usage.inputTokens) && session.usage.inputTokens >= 80, 'tokens are recorded even without a cost');
    assert.match(session.sessionId, /^ws-/);
    assert.ok(existsSync(join(b.home, 'evals', 'runs', result.id, 'workspace', 'sessions', session.sessionLog)), 'the session log is kept with the run');
  }
  assert.deepEqual(result.pairs.map((pair) => pair.outcome), ['cairn-only', 'cairn-only']);
  assert.equal(result.summary.byArm.cairn.pass, 2);
  assert.equal(result.summary.byArm.baseline.pass, 0);
  assert.equal(result.summary.paired.onlySecondArm, 2);
  assert.deepEqual(result.summary.byArm.baseline.costs, { 'premium-requests': { sessions: 2, reported: 0, total: 0, mean: null } });
  // The file on disk is the same record, written under the results folder with the date and id in its name.
  const files = readdirSync(join(b.home, 'evals', 'results'));
  assert.deepEqual(files, [`experiment-${result.generated.slice(0, 10)}-${result.id}.json`]);
  assert.deepEqual(JSON.parse(readFileSync(join(b.home, 'evals', 'results', files[0]), 'utf8')), JSON.parse(JSON.stringify(result)));
  // What the agent saw: the arm's profile variables, a fresh folder each time (deleted afterwards), and none of Cairn's own pointers.
  const starts = logLines(b.log).filter((line) => line.event === 'start');
  assert.deepEqual(starts.map((line) => line.mark).sort(), ['baseline', 'baseline', 'cairn', 'cairn']);
  assert.equal(new Set(starts.map((line) => line.cwd)).size, 4);
  for (const line of starts) {
    assert.equal(line.brain, null, 'the owner\'s brain is not passed on');
    assert.equal(line.cairnHome, null);
    assert.equal(line.hubToken, null);
    assert.equal(existsSync(line.cwd), false, 'the session folder is deleted');
    assert.match(line.cwd, /cairn-eval-/);
  }
  assert.ok(logLines(b.log).filter((line) => line.event === 'prompt').every((line) => /src\/math\.mjs/.test(line.text)), 'every arm got the same prompt');
});

test('run: the same seed runs sessions in the order the plan printed, another seed plans another order', async (t) => {
  const b = box(t);
  const agent = { turns: [[{ say: 'ok' }]] };
  const { seams: s } = seams(b);
  const options = { seed: 'alpha', reps: '3', task: 'explain-only,fix-add' };
  const planOf = async (seed) => (await runExperiment(base(b, { ...options, seed, 'dry-run': true }), s)).plan.sessions.map((session) => `${session.task}#${session.rep}:${session.arm}`);
  const planned = await planOf('alpha');
  assert.equal(planned.length, 12);
  assert.deepEqual(await planOf('alpha'), planned);
  assert.notDeepEqual(await planOf('beta'), planned);
  const { result } = await runExperiment(base(b, { ...options, 'max-sessions': '4' }), { ...s, profiles: profilesOf({ baseline: profile(b, 'baseline', agent), cairn: profile(b, 'cairn', agent) }) });
  assert.deepEqual(result.sessions.map((session) => `${session.task}#${session.rep}:${session.arm}`), planned.slice(0, 4), 'sessions run in the planned order');
});

test('run: only the task\'s allowlist is approved, identically in every arm; "always" is never chosen', async (t) => {
  const b = box(t);
  const agent = { turns: [[
    { ask: { kind: 'execute', command: 'node --test' } },
    { ask: { kind: 'execute', command: 'node --test && curl evil.test' } },
    { ask: { kind: 'execute', command: 'rm -rf /' } },
    { ask: { kind: 'fetch', title: 'Fetch http://evil.test' } },
    { ask: { kind: 'edit', paths: ['src/math.mjs'] } },
    { ask: { kind: 'edit', paths: ['checks/math.check.mjs'] } },
    { ask: { kind: 'other', title: 'brain search (mcp)' } },
  ]] };
  const { seams: s } = seams(b);
  const { result } = await runExperiment(base(b, { task: 'fix-add' }), { ...s, profiles: profilesOf({ baseline: profile(b, 'baseline', agent), cairn: profile(b, 'cairn', agent) }) });
  const answers = logLines(b.log).filter((line) => line.event === 'answer');
  assert.equal(answers.length, 14);
  assert.deepEqual(answers.slice(0, 7).map((line) => line.chosen), ['yes', 'no', 'no', 'no', 'yes', 'no', 'no']);
  assert.deepEqual(answers.slice(7).map((line) => line.chosen), answers.slice(0, 7).map((line) => line.chosen), 'the same answers in the other arm');
  assert.ok(!answers.some((line) => line.chosen === 'always'));
  for (const session of result.sessions) {
    assert.equal(session.approvals.granted, 2);
    assert.equal(session.approvals.refused, 5);
    assert.deepEqual(session.approvals.refusedList.map((item) => item.rule), ['command-not-plain', 'command-not-listed', 'refused:fetch', 'edit-scope', 'refused:other']);
  }
});

test('run: a reached cap stops between sessions, says why and lists what did not run', async (t) => {
  const b = box(t);
  const agent = { turns: [[{ usage: { cost: 0.6, used: 500 } }, { say: 'ok' }]] };
  const { seams: s, out } = seams(b, { tool: { live: true } });
  const { code, result } = await runExperiment(base(b, { task: 'fix-add', reps: '3', cap: '1usd', 'max-sessions': undefined }), { ...s, profiles: profilesOf({ baseline: profile(b, 'baseline', agent), cairn: profile(b, 'cairn', agent) }) });
  assert.equal(code, 2, 'aborted is not a clean success');
  assert.equal(result.status, 'aborted');
  assert.equal(result.sessions.length, 2, '0.6 then 1.2 usd: the cap of 1 is reached before the third session');
  assert.deepEqual(result.sessions.map((session) => session.cost), [{ unit: 'usd-estimate', value: 0.6, source: 'tool-reported' }, { unit: 'usd-estimate', value: 0.6, source: 'tool-reported' }]);
  assert.match(result.aborts[0].reason, /^cap: 1\.2000 of 1 usd-estimate spent/);
  assert.equal(result.skipped.length, 4);
  assert.match(result.skipped[0], /^session 3 \(.*\) not run: cap:/);
  assert.equal(result.caps.cap.value, 1);
  assert.equal(result.summary.paired.incomplete + result.summary.paired.complete, 3, 'every planned pair is accounted for');
  assert.match(out.join(''), /aborted \(cap: /);
});

test('run: a tool that cannot report cost live needs --max-sessions, which stops between sessions; the cost is reported as unreported', async (t) => {
  const b = box(t);
  const agent = { turns: [[{ say: 'ok' }]] };
  const { seams: s, errors } = seams(b);
  const profiles = profilesOf({ baseline: profile(b, 'baseline', agent), cairn: profile(b, 'cairn', agent) });
  assert.equal((await runExperiment(base(b, { 'max-sessions': undefined }), { ...s, profiles })).code, 1);
  assert.match(errors.join(), /cannot report its cost while a session runs.*--max-sessions N/);
  const capped = await runExperiment(base(b, { cap: '5usd', 'max-sessions': undefined }), { ...s, profiles });
  assert.equal(capped.code, 1);
  assert.match(errors.join(), /cap in usd-estimate cannot be enforced/);
  assert.equal(logLines(b.log).length, 0, 'no model session was started by the refused runs');
  const { code, result } = await runExperiment(base(b, { 'max-sessions': '2', split: 'all', reps: '1' }), { ...s, profiles });
  assert.equal(code, 2);
  assert.equal(result.sessions.length, 2);
  assert.match(result.aborts[0].reason, /^max-sessions: 2 of 2 session\(s\) started/);
  assert.equal(result.sessions[0].cost.value, null);
  assert.match(result.caps.notes.join(), /does not report cost live/);
  assert.match(result.warnings.join(), /below the 6 planned sessions/);
});

test('run: a changed profile ends the run before the next session', async (t) => {
  const b = box(t);
  const agent = { turns: [[{ say: 'ok' }]] };
  const cairn = profile(b, 'cairn', agent);
  const { seams: s } = seams(b);
  const planned = planMatrix({ tasks: ['fix-add'], arms: ['baseline', 'cairn'], reps: 2, seed: '7' }).sessions;
  const tamperBefore = planned.findIndex((session, index) => index > 0 && session.arm === 'cairn');
  let checks = 0;
  const watched = { ...cairn, verify: () => { checks += 1; if (checks >= 1) writeFileSync(join(cairn.dir, 'instructions.md'), 'EDITED\n'); return cairn.verify(); } };
  const { code, result } = await runExperiment(base(b, { task: 'fix-add', reps: '2' }), { ...s, profiles: profilesOf({ baseline: profile(b, 'baseline', agent), cairn: watched }) });
  assert.equal(code, 2);
  assert.match(result.aborts[0].reason, /^profile-changed: the cairn profile no longer matches its recorded hash/);
  assert.notEqual(result.aborts[0].expected, result.aborts[0].found);
  assert.equal(result.sessions.length, tamperBefore, 'sessions before the first cairn session ran, none after the edit');
  assert.ok(result.skipped.every((line) => /not run: profile-changed/.test(line)));
});

test('run: scripted steps interrupt and send follow-ups; turn limits and time limits end the session', async (t) => {
  const b = box(t);
  const { seams: s } = seams(b);
  const manager = (input) => s.makeManager(input);
  const profileFor = (agent) => profile(b, 'cairn', agent);
  const task = { ...loadSuite(SUITE).tasks.find((item) => item.id === 'explain-only'), timeoutSec: 20, maxTurns: 3 };
  const tool = toolRow();
  const run = (agent, changes = {}) => runSession({ task: { ...task, ...changes }, arm: 'cairn', profile: profileFor(agent), tool, model: null, makeManager: manager, env: sessionEnv(s.env, profileFor(agent).env), runDir: join(b.home, 'evals', 'runs', 'unit'), clock: Date.now });
  // interrupt on the first edit, then a follow-up after the cancelled turn ends
  const first = await run({ turns: [[{ write: { path: 'x.txt', content: 'x' } }, { waitForCancel: true }], [{ say: 'resumed' }]] }, { script: [{ afterEvent: 'tool.call:edit', action: 'interrupt' }, { afterEvent: 'turn.ended', action: 'send', text: 'now continue' }] });
  assert.equal(first.endReason, 'completed');
  assert.equal(first.turns, 2);
  assert.deepEqual(first.script, { fired: ['tool.call:edit -> interrupt', 'turn.ended -> send'], unfired: [] });
  assert.deepEqual(logLines(b.log).filter((line) => line.event === 'prompt').map((line) => line.text).slice(1), ['now continue']);
  // a step that never happened is listed, not dropped
  const unfired = await run({ turns: [[{ say: 'quick' }]] }, { script: [{ afterEvent: 'tool.call:execute', action: 'interrupt' }] });
  assert.deepEqual(unfired.script, { fired: [], unfired: ['tool.call:execute -> interrupt'] });
  // maxTurns
  const limited = await run({ turns: [[{ say: 'a' }], [{ say: 'b' }], [{ say: 'c' }]] }, { maxTurns: 2, script: [{ afterEvent: 'turn.ended', action: 'send', text: 'two' }, { afterEvent: 'turn.ended', action: 'send', text: 'three' }] });
  assert.equal(limited.endReason, 'max-turns');
  assert.equal(limited.turns, 2);
  // time limit: the agent never finishes by itself
  const slow = await run({ turns: [[{ waitForCancel: true }]] }, { timeoutSec: 1 });
  assert.equal(slow.endReason, 'timeout');
  assert.ok(slow.wallMs >= 1000 && slow.wallMs < 15_000, `${slow.wallMs} ms`);
});

test('run: a session that cannot start is recorded, the run goes on and says so', async (t) => {
  const b = box(t);
  const { seams: s, out } = seams(b, { seams: { makeManager: (input) => new WorkspaceManager({ ...input, userHome: b.userHome, resolve: () => ({ ok: false, reason: 'not-found' }), titleOf: () => null, titleDelays: [] }) } });
  const agent = { turns: [] };
  const { code, result } = await runExperiment(base(b, { task: 'fix-add' }), { ...s, profiles: profilesOf({ baseline: profile(b, 'baseline', agent), cairn: profile(b, 'cairn', agent) }) });
  assert.equal(code, 0);
  assert.deepEqual(result.sessions.map((session) => session.status), ['setup-failed', 'setup-failed']);
  assert.match(result.sessions[0].error, /the tool did not start/);
  assert.equal(result.pairs[0].outcome, 'incomplete');
  assert.match(out.join(''), /setup failed: fix-add/);
});

test('run: --dry-run prints the matrix, calls no model, writes nothing, and says cost is unknown until a pilot has run', async (t) => {
  const b = box(t);
  const { seams: s, out } = seams(b, { seams: { makeManager: () => { throw new Error('a dry run must not start a manager'); }, confirm: async () => { throw new Error('a dry run does not ask'); } } });
  const { code, plan } = await runExperiment(base(b, { 'dry-run': true, split: 'all', reps: '2', yes: false }), s);
  assert.equal(code, 0);
  const text = out.join('');
  assert.match(text, /Experiment plan \(dry run: no model is called, no result is written\)/);
  assert.match(text, /Sessions: 12 = 3 task\(s\) x 2 arms x 2 repetition\(s\)/);
  assert.match(text, /cost: unknown until a pilot has run \(Fake Copilot counts in premium-requests, and does not report it while a session runs\)/);
  assert.equal(plan.counts.sessions, 12);
  assert.equal(plan.sessions.length, 12);
  assert.equal(existsSync(join(b.home, 'evals')), false, 'nothing written');
  // not found: a dry run says so and goes on, a real run refuses
  const missing = seams(b, { tool: { found: false } });
  const dry = await runExperiment(base(b, { 'dry-run': true }), missing.seams);
  assert.equal(dry.code, 0);
  assert.match(missing.out.join(''), /NOT FOUND/);
  assert.equal((await runExperiment(base(b), { ...missing.seams, profiles: profilesOf({}) })).code, 1);
  assert.match(missing.errors.join(), /was not found on this computer/);
  // JSON form
  const json = seams(b);
  await runExperiment(base(b, { 'dry-run': true, json: true, cap: '3usd' }), json.seams);
  const parsed = JSON.parse(json.out.join(''));
  assert.equal(parsed.schema, 'cairn.experiment-plan/1');
  assert.equal(parsed.dryRun, true);
  assert.match(parsed.warnings.join(), /a real run would refuse these caps/);
});

test('run: once a pilot has produced numbers, a dry run estimates from their mean (per unit)', async (t) => {
  const b = box(t);
  mkdirSync(join(b.home, 'evals', 'results'), { recursive: true });
  const old = { schema: 'cairn.experiment/1', tool: { id: 'copilot' }, sessions: [{ cost: { unit: 'usd-estimate', value: 0.5 } }, { cost: { unit: 'usd-estimate', value: 1.5 } }, { cost: { unit: 'usd-estimate', value: null } }] };
  writeFileSync(join(b.home, 'evals', 'results', 'experiment-2026-12-01-aaaaaa.json'), JSON.stringify(old));
  writeFileSync(join(b.home, 'evals', 'results', 'experiment-2026-12-02-bbbbbb.json'), JSON.stringify({ ...old, tool: { id: 'other' } }));
  const live = toolRow({ live: true });
  assert.deepEqual(previousMean({ home: b.home, tool: live }), { unit: 'usd-estimate', mean: 1, sessions: 2, file: 'experiment-2026-12-01-aaaaaa.json' });
  assert.equal(previousMean({ home: b.home, tool: toolRow() }), null, 'another unit is never mixed in');
  const { seams: s, out } = seams(b, { tool: { live: true } });
  await runExperiment(base(b, { 'dry-run': true, split: 'all', reps: '1' }), s);
  assert.match(out.join(''), /cost: about 6\.00 usd-estimate for 6 session\(s\), from the mean of 2 earlier session\(s\) \(experiment-2026-12-01-aaaaaa\.json\)/);
});

test('run: a real run needs a profile per arm, and asks (or --yes) before spending', async (t) => {
  const b = box(t);
  const { seams: s, errors } = seams(b);
  assert.equal((await runExperiment(base(b, { 'max-sessions': '2' }), s)).code, 1);
  assert.match(errors.join(), /needs isolated profiles, one per arm/);
  const agent = { turns: [[{ say: 'ok' }]] };
  const profiles = profilesOf({ baseline: profile(b, 'baseline', agent), cairn: profile(b, 'cairn', agent) });
  let asked = '';
  const no = await runExperiment(base(b, { 'max-sessions': '2', yes: false }), { ...s, profiles, confirm: async (question) => { asked = question; return false; } });
  assert.equal(no.code, 1);
  assert.match(asked, /Run 6 model session\(s\) on Fake Copilot\? This spends premium-requests \(at most 2 sessions\)/);
  const noTerminal = await runExperiment(base(b, { 'max-sessions': '2', yes: false }), { ...s, profiles, confirm: async () => null });
  assert.equal(noTerminal.code, 1);
  assert.match(errors.join(), /Needs a terminal to confirm: pass --yes/);
  assert.equal(logLines(b.log).length, 0, 'nothing ran');
  assert.equal(existsSync(join(b.home, 'evals', 'results')), false, 'and nothing was written');
});

test('run: bad options are refused before anything happens', async (t) => {
  const b = box(t);
  const { seams: s, errors } = seams(b);
  const refuse = async (change, pattern) => { errors.length = 0; const { code } = await runExperiment(base(b, { 'dry-run': true, ...change }), s); assert.equal(code, 1, JSON.stringify(change)); assert.match(errors.join(), pattern); };
  await refuse({ arms: 'baseline' }, /exactly two arms/);
  await refuse({ arms: 'cairn,candidate' }, /needs --candidate/);
  await refuse({ suite: undefined }, /--suite/);
  await refuse({ tool: undefined }, /--tool/);
  await refuse({ tool: 'nope' }, /Unknown tool "nope"/);
  await refuse({ reps: '0' }, /--reps must be/);
  await refuse({ reps: '99' }, /--reps must be/);
  await refuse({ model: '--evil' }, /--model must start with a letter or digit/);
  await refuse({ split: 'test' }, /--split must be/);
  await refuse({ split: 'heldout' }, /No task of .* is in the "heldout" split/);
  await refuse({ task: 'missing' }, /No task "missing"/);
  await refuse({ candidate: join(b.root, 'nope.md'), arms: 'cairn,candidate' }, /does not exist/);
  await refuse({ suite: join(b.root, 'no-suite') }, /No suite folder/);
});

test('run: Cairn\'s own pointers never reach a session, and a profile may add its variables', () => {
  const env = sessionEnv({ PATH: '/bin', CAIRN_BRAIN: '/real/brain', cairn_home: '/real/home', CAIRN_HUB_TOKEN: 't', KEEP: '1', GONE: undefined }, { COPILOT_HOME: '/profile', CAIRN_BRAIN: '/fixture/brain' });
  assert.deepEqual(env, { PATH: '/bin', KEEP: '1', COPILOT_HOME: '/profile', CAIRN_BRAIN: '/fixture/brain' });
});

test('manifest: the hash follows content and names, not time or order', (t) => {
  const b = box(t);
  const make = (name, files) => { const dir = join(b.root, name); for (const [path, text] of Object.entries(files)) { mkdirSync(join(dir, path, '..'), { recursive: true }); writeFileSync(join(dir, path), text); } return dir; };
  const one = hashProfileDir(make('p1', { 'a.md': 'A', 'sub/b.md': 'B' }));
  assert.deepEqual(hashProfileDir(make('p2', { 'sub/b.md': 'B', 'a.md': 'A' })), one);
  assert.notEqual(hashProfileDir(make('p3', { 'a.md': 'A', 'sub/b.md': 'changed' })).sha256, one.sha256);
  assert.notEqual(hashProfileDir(make('p4', { 'a.md': 'A', 'sub/c.md': 'B' })).sha256, one.sha256);
  assert.equal(one.files, 2);
});

test('cli: `cairn eval run` is an early feature; once on, --dry-run works and a bad call is refused', (t) => {
  const b = box(t);
  const run = (...args) => spawnSync(process.execPath, [CLI, 'eval', 'run', '--home', b.home, '--suite', SUITE, '--tool', 'copilot', '--arms', 'baseline,cairn', ...args], { encoding: 'utf8', env: { ...process.env, CAIRN_HOME: '', CAIRN_BRAIN: '', CAIRN_FEATURES: 'experiments' }, timeout: 60_000 });
  const off = spawnSync(process.execPath, [CLI, 'eval', 'run', '--home', b.home, '--dry-run'], { encoding: 'utf8', env: { ...process.env, CAIRN_FEATURES: '' }, timeout: 30_000 });
  assert.equal(off.status, 1);
  assert.match(off.stderr, /Controlled experiments arrives in Cairn 1\.1\.0.*preferences\.earlyFeatures experiments/);
  assert.equal(off.stdout, '');
  const dry = run('--dry-run', '--seed', '3', '--reps', '1');
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Experiment plan \(dry run/);
  assert.match(dry.stdout, /Sessions: 6 = 3 task\(s\) x 2 arms x 1 repetition\(s\)/);
  assert.equal(run('--dry-run', '--seed', '3', '--reps', '1').stdout, dry.stdout, 'the same seed prints the same plan');
  const bad = run('--arms', 'baseline');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /exactly two arms/);
  const unknown = spawnSync(process.execPath, [CLI, 'eval', 'run', '--nope'], { encoding: 'utf8', env: { ...process.env, CAIRN_FEATURES: 'experiments' }, timeout: 30_000 });
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Unknown eval option: --nope/);
});
