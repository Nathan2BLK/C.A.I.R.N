// The same team in every tool: the table of promises, the free check of a real tool (played here by a fake
// program) and the report that joins them.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runPortability } from '../cli/commands/portability.mjs';
import { CHECKS, UNCHECKABLE, checkEnv, checkTool, readEvidence } from '../core/portability/check.mjs';
import { startFakeModel } from '../core/portability/fake-model.mjs';
import { LEVELS, PORTABLE_TOOLS, PROMISES, START, TOOL_TITLE } from '../core/portability/promises.mjs';
import { compareChecks, formatCheck, formatReport, isBroken, portabilityReport, readChecks, saveCheck } from '../core/portability/report.mjs';
import { setToolIgnored } from '../core/tools/ignored.mjs';
import { TOOL_IDS } from '../core/tools/presence.mjs';

const FAKE = fileURLToPath(new URL('./fixtures/portability/fake-codex.mjs', import.meta.url));
const fake = (mode) => ({ ok: true, file: process.execPath, prefix: [FAKE, '--cairn-fake', mode], path: FAKE, via: 'exe' });
const folder = (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-port-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};
const leftovers = () => readdirSync(tmpdir()).filter((name) => name.startsWith('cairn-portability-'));

test('every promise says something about every tool Cairn installs in', () => {
  assert.deepEqual([...PORTABLE_TOOLS].sort(), [...TOOL_IDS].sort());
  assert.equal(new Set(PROMISES.map(({ id }) => id)).size, PROMISES.length);
  for (const { id, tools } of PROMISES) {
    assert.deepEqual(Object.keys(tools).sort(), [...PORTABLE_TOOLS].sort(), id);
    for (const [tool, { level, note }] of Object.entries(tools)) {
      assert.ok(LEVELS.includes(level), `${id}/${tool}`);
      assert.match(note, /^[A-Z].+\.$/, `${id}/${tool} is a sentence`);
    }
  }
  for (const tool of PORTABLE_TOOLS) assert.ok(START[tool] && TOOL_TITLE[tool] && (CHECKS[tool] || UNCHECKABLE[tool]), tool);
});

test('check: a real program run in a temporary home gives evidence for each promise it can show, and leaves nothing', async (t) => {
  const before = leftovers();
  const real = folder(t);
  const result = await checkTool({ tool: 'codex', launch: fake('good'), env: { ...process.env, CAIRN_FAKE_SECRET: 'x', CODEX_HOME: real } });
  assert.equal(result.status, 'checked', result.reason);
  assert.equal(result.version, '9.8.7');
  const levels = Object.fromEntries(Object.entries(result.evidence).map(([id, { level }]) => [id, level]));
  assert.deepEqual(levels, {
    rules: 'applied', coordinator: 'applied', team: 'applied', 'team-only': 'asked', skills: 'applied', 'own-skills': 'applied',
    brain: 'applied', 'brain-reads': 'applied', digest: 'applied', 'no-chain': 'applied', 'role-tools': 'applied',
  });
  assert.match(result.evidence['team-only'].note, /default/);
  assert.deepEqual(Object.keys(levels).sort(), PROMISES.filter(({ checked }) => checked).map(({ id }) => id).sort(), 'the table says which promises a check can show');
  assert.deepEqual(readdirSync(real), [], 'the folder the user set is not touched');
  assert.deepEqual(leftovers(), before, 'the temporary home is deleted');
});

test('check: a tool that loses the rules or lets a specialist start others is caught', async () => {
  const noRules = await checkTool({ tool: 'codex', launch: fake('no-rules') });
  assert.equal(noRules.evidence.rules.level, 'missing');
  assert.match(noRules.evidence.rules.note, /the planner it started did not/);
  assert.equal(isBroken(noRules), true);
  const chain = await checkTool({ tool: 'codex', launch: fake('chain') });
  assert.equal(chain.evidence['no-chain'].level, 'asked');
  assert.match(formatCheck(chain), /BROKEN A specialist cannot start other agents/);
});

test('check: a tool that never asks a model, is not installed or cannot be checked says so', async () => {
  const silent = await checkTool({ tool: 'codex', launch: fake('silent') });
  assert.equal(silent.status, 'failed');
  assert.match(silent.reason, /no model for <temporary home>/, 'and the temporary path is not shown');
  const absent = await checkTool({ tool: 'codex', env: { PATH: '' } });
  assert.equal(absent.status, 'not-installed');
  for (const tool of Object.keys(UNCHECKABLE)) assert.equal((await checkTool({ tool })).status, 'impossible');
  await assert.rejects(checkTool({ tool: 'nope' }), /Unknown tool/);
});

test('check: only what a program needs to start is passed on, and every home variable moves', () => {
  const token = ['gh', 'p_'].join('');
  const env = checkEnv({ root: join('/t'), env: { PATH: '/bin', GH_TOKEN: token, ANTHROPIC_API_KEY: token, HTTPS_PROXY: 'http://p', NODE_OPTIONS: '--x', CLAUDE_CONFIG_DIR: '/mine', HOME: '/me', Path: '/also' } });
  assert.equal(env.PATH, '/bin');
  for (const name of ['GH_TOKEN', 'ANTHROPIC_API_KEY', 'HTTPS_PROXY', 'NODE_OPTIONS', 'CLAUDE_CONFIG_DIR']) assert.equal(name in env, false, name);
  for (const name of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'TMPDIR', 'TEMP', 'TMP', 'CAIRN_HOME', 'CAIRN_BRAIN']) {
    assert.ok(env[name].startsWith(join('/t')), name);
  }
});

test('stand-in model: this computer only, and nothing without its random path', async () => {
  const model = await startFakeModel({ answer: () => ({ text: 'done' }) });
  try {
    const { hostname, port, pathname } = new URL(model.url);
    assert.equal(hostname, '127.0.0.1');
    assert.match(pathname, /^\/[0-9a-f]{36}$/);
    const status = (path) => new Promise((done) => { request({ host: '127.0.0.1', port, path, method: 'POST' }, (response) => { response.resume(); done(response.statusCode); }).end('{}'); });
    assert.equal(await status('/v1/responses'), 404);
    assert.equal(model.requests.length, 0);
    for (const [path, body, expected] of [
      ['/v1/responses', { instructions: 'a', input: [{ role: 'user', content: 'b' }] }, /output_text/],
      ['/v1/chat/completions', { messages: [{ role: 'user', content: 'b' }] }, /chat\.completion\.chunk[\s\S]*\[DONE\]/],
      ['/v1/messages', { system: [{ type: 'text', text: 'a' }], messages: [{ role: 'user', content: 'b' }] }, /message_stop/],
    ]) {
      const response = await fetch(`${model.url}${path}`, { method: 'POST', body: JSON.stringify(body) });
      assert.match(await response.text(), expected, path);
      assert.match(model.requests.at(-1).text, /b/);
    }
  } finally { await model.close(); }
});

test('evidence: nothing captured proves nothing', () => {
  assert.deepEqual(readEvidence(CHECKS.codex, [], { roles: ['planner'], skills: [] }), {});
});

test('evidence: Claude Code names agents in the conversation, a permission question is not a brain read', () => {
  const text = 'You are the team lead and the default entry point.\n- cairn:planner: plans\n\n- cairn:review: x';
  const evidence = readEvidence(CHECKS['claude-code'], [
    { text, tools: [{ name: 'Agent', definition: { name: 'Agent' } }], results: {} },
    { text, tools: [], results: { cairn_brain: 'Claude requested permissions to use brain_search' } },
  ], { roles: ['planner', 'qa'], skills: [{ name: 'review', userOnly: false }, { name: 'audit', userOnly: true }] });
  assert.equal(evidence.team.note, 'Not offered: qa.');
  assert.equal('team-only' in evidence, false, 'no list to read: stays a claim');
  assert.equal(evidence['brain-reads'].level, 'missing');
  assert.equal(evidence.skills.level, 'applied');
  assert.equal(evidence['own-skills'].level, 'applied');
  assert.equal('no-chain' in evidence, false);
});

const check = (level, extra = {}) => ({ tool: 'codex', status: 'checked', version: '1.0.0', at: '2026-12-23T10:00:00.000Z', evidence: { rules: { level, note: 'Seen.' } }, ...extra });
const program = { file: '/x/codex', size: 1, modified: 2, package: '1.0.0' };

test('report: a check replaces a claim, an update makes it old, and less than documented is named', (t) => {
  const home = join(folder(t), '.cairn');
  mkdirSync(join(home, '..', '.codex'), { recursive: true });
  const report = (programs = () => program) => portabilityReport({ home, tool: 'codex', env: {}, programs }).tools[0];
  assert.equal(report().check.state, 'never');
  assert.equal(report().promises[0].basis, 'documented');
  assert.match(report().warnings.join(), /not installed here yet/);

  assert.equal(saveCheck(home, check('applied'), program), null);
  assert.equal(report().check.state, 'current');
  assert.equal(report().promises[0].basis, 'seen');
  const updated = report(() => ({ ...program, size: 9, package: '2.0.0' }));
  assert.equal(updated.check.state, 'changed');
  assert.equal(updated.promises[0].basis, 'seen-before-update');
  assert.match(formatReport({ tools: [updated] }), /the tool changed since \(now 2\.0\.0\)\. Check it again: cairn portability check codex/);

  const previous = saveCheck(home, check('missing', { version: '2.0.0' }), program);
  assert.equal(previous.version, '1.0.0');
  assert.equal(report().promises[0].broken, true);
  assert.match(formatReport({ tools: [report()] }), /! Broken: Your rules reach every agent of the team\. Seen\./);
  assert.match(formatCheck(check('missing', { version: '2.0.0' }), { previous }), /worse {2}Your rules reach every agent of the team: yes -> no/);
  assert.deepEqual(compareChecks(check('asked'), check('asked')), []);

  assert.equal(saveCheck(home, { tool: 'codex', status: 'failed', at: 'x' }, program), null);
  assert.equal(readChecks(home).codex.current.version, '2.0.0', 'a failed check replaces nothing');
});

test('report: a tool installed but never started is on this computer', (t) => {
  const home = join(folder(t), '.cairn');
  const detect = () => ({ codex: { present: true }, copilot: { present: true } });
  const report = portabilityReport({ home, env: {}, programs: () => null, detect });
  assert.deepEqual(report.tools.filter(({ present }) => present).map(({ id }) => id).sort(), ['codex', 'copilot']);
  const text = formatReport(report);
  assert.doesNotMatch(text, /No AI tool was found/);
  assert.match(text, /Codex was never started here, so Cairn installed nothing in it\. Start it once, then run `cairn install --apply`/);
  assert.match(text, /The team is not installed here yet/, 'the others get their files without a first start');
  assert.match(text, /^Not on this computer: (?!.*(Codex|Copilot))/m);
});

test('report: looking for the tools starts no program', (t) => {
  const seen = [];
  portabilityReport({ home: join(folder(t), '.cairn'), env: {}, programs: () => null, detect: (options) => { seen.push(options); return {}; } });
  assert.deepEqual([seen.length, seen[0].uninstallNames, seen[0].realProfile], [1, [], false]);
});

test('report and check: a tool the person leaves alone is not shown and never started', async (t) => {
  const user = folder(t);
  const home = join(user, '.cairn');
  mkdirSync(join(user, '.codex'));
  setToolIgnored('codex', true, { home, env: {} });
  const report = portabilityReport({ home, env: {}, programs: () => null });
  assert.deepEqual(report.tools.filter(({ ignored }) => ignored).map(({ id, present }) => [id, present]), [['codex', false]]);
  assert.match(formatReport(report), /^Left alone, as you asked: Codex\.$/m);
  assert.doesNotMatch(formatReport(report), /^Not on this computer: .*Codex/m);

  t.mock.method(console, 'log', () => {});
  const errors = t.mock.method(console, 'error', () => {});
  const started = [];
  const seams = { env: {}, programs: () => program, check: async ({ tool }) => { started.push(tool); return check('applied', { tool }); } };
  assert.equal(await runPortability(['check', '--home', home], seams), 0);
  assert.deepEqual(started.sort(), Object.keys(CHECKS).filter((id) => id !== 'codex').sort());
  assert.equal(await runPortability(['check', 'codex', '--home', home], seams), 1);
  assert.equal(started.includes('codex'), false);
  assert.match(errors.mock.calls.at(-1).arguments[0], /leave alone/);
});

test('report: a damaged file of checks counts as none', (t) => {
  const home = join(folder(t), '.cairn');
  mkdirSync(join(home, 'portability'), { recursive: true });
  for (const text of ['{', '[]', '{"schema":"cairn.portability-checks/1","tools":{"codex":{"current":{"at":"x","evidence":{"rules":{"level":"great","note":""}}}},"nope":{}}}']) {
    writeFileSync(join(home, 'portability', 'checks.json'), text);
    assert.deepEqual(readChecks(home), {});
  }
});

test('report: a tool folder moved by a variable and a file that hides the rules are said', (t) => {
  const user = folder(t);
  mkdirSync(join(user, '.codex'));
  writeFileSync(join(user, '.codex', 'AGENTS.override.md'), 'mine');
  const warnings = (env) => portabilityReport({ home: join(user, '.cairn'), tool: 'codex', env, programs: () => null }).tools[0].warnings.join('\n');
  assert.match(warnings({ CODEX_HOME: join(user, 'else') }), /CODEX_HOME is set to/);
  assert.doesNotMatch(warnings({ CODEX_HOME: join(user, '.codex') }), /CODEX_HOME/);
  assert.match(warnings({}), /AGENTS\.override\.md/);
});

test('cairn portability: exit codes, JSON, and the check is saved', async (t) => {
  const home = join(folder(t), '.cairn');
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(line));
  t.mock.method(console, 'error', (line) => lines.push(line));
  const programs = () => program;
  assert.equal(await runPortability(['--json', '--home', home], { env: {} }), 0);
  assert.equal(JSON.parse(lines.at(-1)).schema, 'cairn.portability/1');
  assert.equal(await runPortability(['check', 'codex', '--home', home], { env: {}, programs, check: async () => check('applied') }), 0);
  assert.ok(existsSync(join(home, 'portability', 'checks.json')));
  assert.equal(await runPortability(['check', 'codex', '--home', home, '--json'], { env: {}, programs, check: async () => check('missing') }), 1);
  assert.equal(JSON.parse(lines.at(-1)).schema, 'cairn.portability-check/1');
  assert.equal(JSON.parse(lines.at(-1)).results[0].broken, true);
  assert.equal(await runPortability(['check', 'kiro', '--home', home], { env: {}, programs }), 0);
  for (const bad of [['nope'], ['--nope'], ['check', '--timeout', '1'], ['--home']]) assert.equal(await runPortability(bad), 1, bad.join(' '));
  assert.doesNotMatch(readFileSync(join(home, 'portability', 'checks.json'), 'utf8'), /"input"|"text"/, 'what the tool sent is not kept');
});
