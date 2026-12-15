// `cairn demo`: a sandbox that writes only inside its folder. The contract: nothing outside --dir (or
// the new temporary folder) changes, the sample brain passes `cairn brain lint`, every note says it is
// sample data, and the printed commands point the hub at the sandbox.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runDemo } from '../cli/commands/demo.mjs';
import { lintVaultNotes } from '../core/brain/lint.mjs';
import { parseNote } from '../core/brain/frontmatter.mjs';
import { SAMPLE_NOTES, SAMPLE_TAG, createDemo, demoCommands } from '../core/demo/demo.mjs';
import { readLedgerReport } from '../core/usage/ledger.mjs';

const CLI = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const temporary = (t, name) => {
  const dir = mkdtempSync(join(tmpdir(), `cairn-${name}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// Every file under `root` with its size and modification time.
function snapshot(root) {
  const files = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else { const stat = statSync(path); files[relative(root, path)] = `${stat.size}:${stat.mtimeMs}`; }
    }
  };
  walk(root);
  return files;
}

test('demo: a sample brain from the work template that passes brain lint, every note labelled sample data', (t) => {
  const dir = join(temporary(t, 'demo-parent'), 'demo');
  const demo = createDemo({ dir, now: new Date('2026-12-14T12:00:00Z') });
  assert.equal(demo.schema, 'cairn.demo/1');
  assert.equal(demo.notes.length, SAMPLE_NOTES.length);
  assert.ok(SAMPLE_NOTES.length >= 12);
  assert.deepEqual(lintVaultNotes(demo.vault), [], 'brain lint passes');
  const types = new Set();
  for (const path of demo.notes) {
    const { props, body } = parseNote(readFileSync(join(demo.vault, ...path.split('/')), 'utf8'));
    types.add(props.type);
    assert.ok(props.tags.includes(SAMPLE_TAG), `${path} is tagged`);
    assert.match(body, /Sample data made up for the Cairn demo/, `${path} says so`);
    assert.equal(props.classification, 'internal');
  }
  for (const type of ['decision', 'gotcha', 'procedure', 'topic', 'system']) assert.ok(types.has(type), type);
  // Links resolve to sample notes: every [[target]] is a note title.
  const titles = new Set(SAMPLE_NOTES.map(({ title }) => title));
  for (const note of SAMPLE_NOTES) for (const [, target] of `${note.body} ${(note.topics ?? []).map((x) => `[[${x}]]`).join(' ')}`.matchAll(/\[\[([^\]]+)\]\]/g)) assert.ok(titles.has(target), `${note.title} -> ${target}`);

  const ledger = readLedgerReport(demo.ledger);
  assert.equal(ledger.invalid, 0);
  assert.equal(ledger.rows.length, demo.usageRows);
  assert.deepEqual([...new Set(ledger.rows.map(({ tool }) => tool))].sort(), ['claude-code', 'copilot', 'kiro']);
  assert.ok(ledger.rows.every((row) => row.sample === true));
  assert.equal(JSON.parse(readFileSync(join(demo.home, 'config.json'), 'utf8')).vault, demo.vault);
  for (const key of ['CAIRN_COPILOT_SESSIONS', 'CAIRN_KIRO_SESSIONS', 'CAIRN_CLAUDE_PROJECTS', 'CAIRN_HOME', 'CAIRN_BRAIN']) {
    assert.ok(relative(dir, demo.env[key]).split(/[\\/]/)[0] !== '..', `${key} stays in the demo folder`);
  }
  assert.throws(() => createDemo({ dir }), /is not empty/);
});

test('demo: the printed commands start the hub on the sandbox, quoted for POSIX shells and PowerShell', () => {
  const demo = { home: "C:\\Demo dir\\home", vault: "C:\\Demo dir\\it's\\brain", env: { CAIRN_HOME: 'C:\\Demo dir\\home' } };
  const commands = demoCommands(demo, 47123);
  assert.equal(commands.powershell, "$env:CAIRN_HOME='C:\\Demo dir\\home'; cairn hub --home 'C:\\Demo dir\\home' --vault 'C:\\Demo dir\\it''s\\brain' --port 47123");
  assert.equal(commands.hub, "cairn hub --home 'C:\\Demo dir\\home' --vault 'C:\\Demo dir\\it'\\''s\\brain' --port 47123");
  assert.equal(demoCommands({ home: '/d/home', vault: '/d/brain', env: {} }, 1).hub, 'cairn hub --home /d/home --vault /d/brain --port 1');
});

test('CLI: cairn demo changes nothing outside its folder, and the demo brain passes cairn brain lint', (t) => {
  const root = temporary(t, 'demo-cli');
  const fakeHome = join(root, 'user');
  const fakeTmp = join(root, 'tmp');
  mkdirSync(join(fakeHome, '.cairn'), { recursive: true });
  mkdirSync(fakeTmp);
  writeFileSync(join(fakeHome, '.cairn', 'config.json'), '{"vault": null}\n');
  const env = { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome, TMPDIR: fakeTmp, TMP: fakeTmp, TEMP: fakeTmp, CAIRN_HOME: join(fakeHome, '.cairn') };
  delete env.CAIRN_BRAIN;
  const before = snapshot(fakeHome);

  const result = spawnSync(process.execPath, [CLI, 'demo', '--json'], { encoding: 'utf8', env, cwd: root });
  assert.equal(result.status, 0, result.stderr);
  const demo = JSON.parse(result.stdout);
  assert.deepEqual(readdirSync(fakeTmp), [relative(fakeTmp, demo.dir)], 'default: one new temporary folder');
  assert.match(demo.commands.hub, /^cairn hub --home .* --vault .* --port \d+$/);
  assert.ok(demo.port > 0);
  assert.deepEqual(snapshot(fakeHome), before, 'the user\'s Cairn home is untouched');
  assert.deepEqual(readdirSync(root).sort(), ['tmp', 'user'], 'nothing written next to the demo');

  const chosen = join(root, 'tmp', 'chosen');
  const text = spawnSync(process.execPath, [CLI, 'demo', '--dir', chosen], { encoding: 'utf8', env, cwd: root });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /cairn hub --home .*chosen.*home'? --vault .*chosen.*brain'? --port \d+/);
  assert.match(text.stdout, /sample data only/);
  const lint = spawnSync(process.execPath, [CLI, 'brain', 'lint', '--json'], { encoding: 'utf8', env: { ...env, CAIRN_BRAIN: join(chosen, 'brain') }, cwd: root });
  assert.equal(lint.status, 0, lint.stdout + lint.stderr);
  assert.deepEqual(JSON.parse(lint.stdout).findings, []);
  assert.deepEqual(snapshot(fakeHome), before);
  assert.equal(spawnSync(process.execPath, [CLI, 'demo', '--dir', chosen], { encoding: 'utf8', env }).status, 1, 'a folder that is not empty is refused');
  assert.equal(spawnSync(process.execPath, [CLI, 'demo', '--wat'], { encoding: 'utf8', env }).status, 1);
});

test('demo --open starts the hub on the sandbox home, brain and a free port, with the sandbox variables', async (t) => {
  const dir = join(temporary(t, 'demo-open'), 'demo');
  const saved = { ...process.env };
  t.after(() => { for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]; Object.assign(process.env, saved); });
  let started = null;
  const lines = [];
  const code = await runDemo(['--dir', dir, '--open'], { hub: async (args) => { started = { args, env: { ...process.env } }; return 0; }, log: (line) => lines.push(line) });
  assert.equal(code, 0);
  assert.deepEqual(started.args.slice(0, 4), ['--home', join(dir, 'home'), '--vault', join(dir, 'brain')]);
  assert.equal(started.args[4], '--port');
  assert.ok(Number(started.args[5]) > 0);
  assert.equal(started.env.CAIRN_CLAUDE_PROJECTS, join(dir, 'sources', 'claude'));
  assert.ok(lines.some((line) => line.includes(`--port ${started.args[5]}`)), 'the printed command names the same port');
});
