import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runSetup, parseSetupArgs } from '../cli/commands/setup.mjs';
import { folderArg, quoteArg, SETUP_STEPS } from '../core/setup/setup.mjs';

const CLI = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
// Doctor's seam: Claude Code is the one tool "found" on this fake computer.
const claudeOnly = () => ({ 'claude-code': { present: true, surfaces: ['cli'], via: 'command line', evidence: ['claude'] } });

// A fake user home (Documents, a `cairn` command on PATH for verify's MCP row) with its Cairn home in .cairn.
function fakeHome(t) {
  // realpathSync.native: tmpdir can be a symlink or an 8.3 short name on Windows.
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cairn-setup-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'Documents'));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'cairn'), '#!/bin/sh\n');
  writeFileSync(join(bin, 'cairn.cmd'), '@echo off\r\n');
  const home = join(root, '.cairn');
  const env = { PATH: bin, PATHEXT: '.CMD', USER: 'tester' };
  return { root, home, env };
}

// Every file under root, with its size and time: a run that writes nothing leaves this unchanged.
function snapshot(root) {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else files.push(`${relative(root, path)} ${statSync(path).size} ${statSync(path).mtimeMs}`);
    }
  };
  walk(root);
  return files.sort();
}

async function setup(args, seams) {
  const lines = [];
  const errors = [];
  const code = await runSetup(args, { interactive: false, out: (text) => lines.push(text), err: (text) => errors.push(text), ...seams });
  const text = lines.join('\n');
  return { code, text, errors: errors.join('\n'), json: args.includes('--json') ? JSON.parse(text) : null };
}

const byId = (result, id) => result.json.steps.find((entry) => entry.id === id);

function assertContract(result) {
  assert.deepEqual(result.json.steps.map(({ id }) => id), SETUP_STEPS, 'every step is reported, in order, never dropped');
  for (const entry of result.json.steps) {
    assert.ok(['done', 'skipped', 'failed'].includes(entry.status), `${entry.id}: ${entry.status}`);
    assert.equal(typeof entry.message, 'string');
    assert.ok(Array.isArray(entry.written) && Array.isArray(entry.wouldWrite));
  }
}

test('setup: without a terminal and without --yes it prints the plan, exits 2 and writes nothing', async (t) => {
  const { root, home, env } = fakeHome(t);
  const before = snapshot(root);
  const result = await setup(['--home', home, '--json'], { env, detectTools: claudeOnly });
  assert.equal(result.code, 2);
  assert.equal(result.json.mode, 'plan');
  assertContract(result);
  assert.equal(byId(result, 'brain').status, 'skipped');
  assert.match(byId(result, 'brain').wouldWrite[0], /Documents.cairn-brain/);
  const install = byId(result, 'install');
  assert.equal(install.status, 'skipped');
  assert.ok(install.preview.some(({ tool }) => tool === 'claude-code'), 'the preview is per detected tool');
  assert.ok(install.wouldWrite.length > 0);
  assert.equal(byId(result, 'verify').status, 'skipped');
  assert.deepEqual(snapshot(root), before, 'nothing written');

  // The real CLI with a piped (non-terminal) stdin.
  const cli = spawnSync(process.execPath, [CLI, 'setup', '--home', home], { encoding: 'utf8', env: { ...process.env, ...env, CAIRN_BRAIN: '' }, input: '' });
  assert.equal(cli.status, 2, cli.stderr);
  assert.match(cli.stdout, /plan/);
  assert.match(cli.stdout, /1\/6 Checks/);
  assert.deepEqual(snapshot(root), before, 'nothing written by the CLI either');
});

test('setup --yes in a fake home: creates the brain, installs for the detected tool, verify passes', async (t) => {
  const { root, home, env } = fakeHome(t);
  const result = await setup(['--yes', '--home', home, '--preset', 'core:developer', '--json'], { env, detectTools: claudeOnly });
  assert.equal(result.code, 0, JSON.stringify(result.json.steps.filter(({ status }) => status === 'failed'), null, 2));
  assertContract(result);
  const checks = byId(result, 'checks');
  assert.deepEqual(checks.detected.map(({ id, lead }) => [id, lead]), [['claude-code', true]], 'only the tools present, the leading one first');
  const brain = byId(result, 'brain');
  const vault = join(root, 'Documents', 'cairn-brain');
  assert.equal(brain.status, 'done');
  assert.equal(brain.action, 'create');
  assert.equal(brain.path, vault);
  assert.ok(existsSync(join(vault, '_brain', 'config.json')), 'the brain was made from the template');
  assert.equal(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).vault, vault, 'and is the configured brain');
  assert.deepEqual(brain.written, [vault, join(home, 'config.json')]);
  assert.equal(byId(result, 'preset').preset, 'core:developer');
  const install = byId(result, 'install');
  assert.equal(install.status, 'done');
  assert.ok(install.written.some((path) => path.startsWith(join(root, '.claude', 'skills', 'cairn'))));
  assert.ok(!existsSync(join(root, '.kiro')), 'a tool that was not detected gets nothing');
  const verify = byId(result, 'verify');
  assert.equal(verify.status, 'done');
  assert.deepEqual(verify.tools.map(({ id, status }) => [id, status]), [['claude-code', 'ok']]);
  assert.ok(byId(result, 'next').commands.some((command) => command.startsWith('cairn hub')));

  // Text output says where the brain went.
  const again = await setup(['--yes', '--home', home], { env, detectTools: claudeOnly });
  assert.match(again.text, /2\/6 Brain: already set up/);
});

test('setup --dry-run writes nothing, with or without a terminal', async (t) => {
  const { root, home, env } = fakeHome(t);
  const before = snapshot(root);
  for (const interactive of [false, true]) {
    const result = await setup(['--dry-run', '--home', home, '--template', 'life', '--preset', 'core:life', '--json'], {
      env, detectTools: claudeOnly, interactive, ask: async () => { throw new Error('a dry run with flags asks nothing'); },
    });
    assert.equal(result.code, 0);
    assert.equal(result.json.mode, 'dry-run');
    assertContract(result);
    for (const id of ['brain', 'preset', 'install', 'verify']) assert.equal(byId(result, id).status, 'skipped', id);
    for (const entry of result.json.steps) assert.deepEqual(entry.written, [], entry.id);
    assert.match(byId(result, 'brain').message, /life brain/);
  }
  assert.deepEqual(snapshot(root), before);
});

test('setup is idempotent: a second run says already set up and writes nothing', async (t) => {
  const { root, home, env } = fakeHome(t);
  const first = await setup(['--yes', '--home', home, '--preset', 'core:developer', '--json'], { env, detectTools: claudeOnly });
  assert.equal(first.code, 0);
  const before = snapshot(root);
  const second = await setup(['--yes', '--home', home, '--json'], { env, detectTools: claudeOnly });
  assert.equal(second.code, 0);
  assertContract(second);
  for (const id of ['brain', 'preset', 'install']) {
    assert.equal(byId(second, id).already, true, id);
    assert.match(byId(second, id).message, /^Already set up/);
  }
  assert.equal(byId(second, 'verify').status, 'done');
  for (const entry of second.json.steps) assert.deepEqual(entry.written, [], entry.id);
  assert.deepEqual(snapshot(root), before, 'no file changed, no new backup');
});

test('setup --brain attaches an existing brain (a quoted Windows-style path is accepted); refuses a folder that is not one', async (t) => {
  const { root, home, env } = fakeHome(t);
  const existing = join(root, 'My Brain');
  mkdirSync(join(existing, '_brain'), { recursive: true });
  writeFileSync(join(existing, '_brain', 'config.json'), JSON.stringify({ schema_version: 2, vault_id: 'mine', owner: 'me' }));
  const attached = await setup(['--yes', '--home', home, '--brain', `"${existing}"`, '--template', 'life', '--tools', 'claude-code', '--json'], { env, detectTools: () => ({}) });
  assert.equal(attached.code, 0);
  const brain = byId(attached, 'brain');
  assert.equal(brain.action, 'attach');
  assert.equal(brain.path, existing);
  assert.match(brain.notes.join('\n'), /--template life is not used/);
  assert.deepEqual(readdirSync(existing), ['_brain'], 'an attached brain is not changed');
  assert.match(byId(attached, 'checks').notes.join('\n'), /not detected.*--tools names it/);

  const other = join(root, 'notes');
  mkdirSync(other);
  writeFileSync(join(other, 'todo.txt'), 'x');
  const refused = await setup(['--yes', '--home', home, '--brain', other, '--json'], { env, detectTools: claudeOnly });
  assert.equal(refused.code, 1);
  assert.equal(byId(refused, 'brain').status, 'failed');
  assert.equal(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).vault, existing, 'the configured brain is kept');

  const inHome = await setup(['--yes', '--home', home, '--brain', join(home, 'brain'), '--json'], { env, detectTools: claudeOnly });
  assert.equal(byId(inHome, 'brain').status, 'failed', 'a brain inside the Cairn home is refused');
});

test('setup in a terminal asks: folder, template, preset, then confirms the install (no: nothing installed)', async (t) => {
  const { root, home, env } = fakeHome(t);
  const answers = ['', 'base', '1', 'n'];
  const questions = [];
  const result = await setup(['--home', home], {
    env, detectTools: claudeOnly, interactive: true,
    ask: async (question, fallback) => { questions.push(question); return answers.shift() || fallback; },
  });
  assert.equal(result.code, 0, result.text);
  assert.equal(questions.length, 4, questions.join('\n'));
  assert.match(questions[1], /Template \(.*base.*life.*work.*\)/);
  assert.match(result.text, /1\. core:developer {2}Developer/, 'presets are listed one line each');
  assert.match(result.text, /Claude Code:\n {4}create /, 'the preview is shown before the question');
  assert.match(result.text, /4\/6 Install: skipped\n {2}Not applied \(you said no\)/);
  assert.match(result.text, /5\/6 Verify: skipped/);
  assert.ok(existsSync(join(root, 'Documents', 'cairn-brain', '_brain')), 'the brain was created where the default said');
  assert.ok(!existsSync(join(root, '.claude')), 'nothing installed after a no');
});

test('setup: usage errors exit 1; no tool detected skips the install and says why', async (t) => {
  const { home, env } = fakeHome(t);
  assert.throws(() => parseSetupArgs(['--tools', 'emacs']), /Unknown tool: emacs/);
  assert.equal((await setup(['--wat'], { env })).code, 1);
  assert.equal((await setup(['--brain'], { env })).code, 1);
  const none = await setup(['--dry-run', '--home', home, '--json'], { env, detectTools: () => ({}) });
  assert.equal(byId(none, 'install').status, 'skipped');
  assert.match(byId(none, 'install').message, /No AI tool detected/);
  assert.equal(folderArg('"C:\\Users\\Me\\My Brain"', 'C:\\').includes('"'), false, 'quotes around a pasted path are removed');
  assert.equal(quoteArg('C:\\Users\\Me\\My Brain'), '"C:\\Users\\Me\\My Brain"');
  assert.equal(quoteArg('/tmp/x'), '/tmp/x');
});
