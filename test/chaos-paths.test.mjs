// Chaos suite, path matrix: a user folder, Cairn home and brain whose paths hold a space, accents, CJK, a
// quote, a dollar sign, 200+ characters, or a symbolic link. Each goes through the whole round trip in a
// real CLI process (argv and the environment carry the path as a user's shell would):
// init -> config set vault -> install --apply -> doctor -> verify -> uninstall --apply, and the tool
// folder ends as it began.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { CAIRN_CLI, STACK_TRACE } from './support/cli-batch.mjs';
import { hashPath } from './support/chaos-home.mjs';

const base = mkdtempSync(join(tmpdir(), 'cairn-chaos-paths-'));
after(() => rmSync(base, { recursive: true, force: true }));

const VARIANTS = [
  { id: 'space', segment: 'My Documents' },
  { id: 'accents', segment: 'Données é à ç' },
  { id: 'cjk', segment: '日本 語のフォルダ' },
  // Windows forbids " in a file name: the apostrophes still go through every quoting layer there.
  { id: 'quote', segment: process.platform === 'win32' ? "it's 'quoted'" : "it's \"quoted\"" },
  { id: 'dollar', segment: '$HOME and $(x) `y`' },
  { id: 'long', segment: join('l'.repeat(120), 'o'.repeat(100)) },
  { id: 'symlink', segment: 'linked', link: true },
];

function cairn(args, { root, home, cwd }) {
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [CAIRN_CLI, ...args], {
      cwd: cwd ?? root,
      env: { ...process.env, HOME: root, USERPROFILE: root, CAIRN_HOME: home, CAIRN_BRAIN: '', TMPDIR: root, XDG_CONFIG_HOME: join(root, '.config') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolvePromise({ code, stdout, stderr, args }));
  });
}

function layout(variant) {
  const parent = join(base, variant.id);
  mkdirSync(parent, { recursive: true });
  let root = join(parent, variant.segment);
  if (variant.link) {
    // The user folder is a link to the real one (a home on another disk, a synced folder).
    const real = join(parent, 'real target');
    mkdirSync(real, { recursive: true });
    symlinkSync(real, root, 'dir');
  } else mkdirSync(root, { recursive: true });
  mkdirSync(join(root, '.claude'), { recursive: true });
  // The brain folder's own name carries the segment too, except a quote (see the todo test below).
  const name = variant.id === 'long' ? 'b'.repeat(40) : variant.id === 'quote' ? 'brain' : `brain ${variant.segment.split('/').pop().slice(0, 20)}`;
  return { root, home: join(root, '.cairn'), brain: join(root, name) };
}

for (const variant of VARIANTS) {
  // Windows: a working folder past MAX_PATH (260) cannot even start a process unless long paths are turned
  // on for the machine, which CI runners do not do; Cairn has no say in it.
  const skip = variant.id === 'long' && process.platform === 'win32' ? 'Windows MAX_PATH: a process cannot start in a folder this long' : false;
  test(`path matrix (${variant.id}): init, install --apply, doctor, verify and uninstall --apply round trip`, { skip }, async () => {
    const box = layout(variant);
    if (variant.id === 'long') assert.ok(box.root.length > 200, `the path is long: ${box.root.length}`);
    const toolBefore = hashPath(join(box.root, '.claude'));
    const steps = [];
    const step = async (args, { codes = [0] } = {}) => {
      const result = await cairn(args, box);
      steps.push(result);
      const output = `${result.stdout}\n${result.stderr}`;
      assert.doesNotMatch(output, STACK_TRACE, `${args.join(' ')}: no stack trace`);
      assert.ok(codes.includes(result.code), `${args.join(' ')} exit ${result.code}: ${result.stderr || result.stdout.slice(0, 400)}`);
      return result;
    };
    await step(['init', '--vault', box.brain, '--owner', 'Chaos']);
    assert.ok(existsSync(join(box.brain, '_brain', 'config.json')), 'the brain is made where asked');
    await step(['config', 'set', 'vault', box.brain]);
    assert.equal(JSON.parse(readFileSync(join(box.home, 'config.json'), 'utf8')).vault, box.brain, 'stored as given');
    await step(['install', '--apply']);
    const manifest = JSON.parse(readFileSync(join(box.home, 'rendered', 'install', 'manifest.json'), 'utf8'));
    assert.ok(manifest.files.length > 0, 'install wrote files');
    assert.ok(manifest.files.every(({ path }) => existsSync(path)), 'every manifest path exists as written');
    const doctor = await step(['doctor', '--json'], { codes: [0, 2] });
    const report = JSON.parse(doctor.stdout);
    assert.equal(report.vault.found, true, 'doctor finds the brain');
    assert.equal(realpathSync(report.vault.path), realpathSync(box.brain));
    assert.deepEqual(report.findings.filter(({ severity }) => severity === 'error').map(({ rule }) => rule), [], 'no error finding');
    assert.equal(report.installedBlocks.intact, true, 'the installed files are intact');
    const verify = await step(['verify', 'claude-code', '--json'], { codes: [0, 1] });
    JSON.parse(verify.stdout);
    const info = await step(['brain', 'info', '--json'], { codes: [0] });
    assert.equal(realpathSync(JSON.parse(info.stdout).vault ?? JSON.parse(info.stdout).path ?? box.brain), realpathSync(box.brain));
    const installed = hashPath(join(box.root, '.claude'));
    await step(['uninstall', '--apply']);
    assert.equal(hashPath(join(box.root, '.claude')), toolBefore, 'uninstall leaves the tool folder as it was');
    // Rollback undoes the uninstall (its backup), through the same paths; uninstall then clears it again.
    await step(['rollback']);
    assert.equal(hashPath(join(box.root, '.claude')), installed, 'rollback puts the installed files back');
    await step(['uninstall', '--apply']);
    assert.equal(hashPath(join(box.root, '.claude')), toolBefore, 'and uninstall removes them again');
    assert.ok(existsSync(join(box.brain, '_brain', 'config.json')), 'the brain stays');
    // A second uninstall has nothing to do.
    const again = await step(['uninstall', '--apply']);
    assert.match(`${again.stdout}${again.stderr}`, /Nothing|nothing|no install manifest|0 /i);
  });
}

test('path matrix: a brain folder whose own name holds a quote gets a valid _brain/config.json', async () => {
  const box = layout({ id: 'quote-name', segment: 'plain' });
  const brain = join(box.root, process.platform === 'win32' ? "brain 'q' it's" : 'brain "q" it\'s');
  const result = await cairn(['init', '--vault', brain], box);
  assert.equal(result.code, 0, result.stderr);
  JSON.parse(readFileSync(join(brain, '_brain', 'config.json'), 'utf8'));
});

test('a blank CAIRN_HOME means the default home, never the current folder', async () => {
  const root = join(base, 'blank-home');
  const cwd = join(root, 'somewhere');
  mkdirSync(cwd, { recursive: true });
  const result = await new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [CAIRN_CLI, 'config', 'set', 'preferences.chaos', 'yes'], {
      cwd, env: { ...process.env, HOME: root, USERPROFILE: root, CAIRN_HOME: '  ', CAIRN_BRAIN: '' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolvePromise({ code, stderr }));
  });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(existsSync(join(cwd, 'config.json')), false, 'nothing written in the current folder');
  assert.equal(JSON.parse(readFileSync(join(root, '.cairn', 'config.json'), 'utf8')).preferences.chaos, 'yes');
});
