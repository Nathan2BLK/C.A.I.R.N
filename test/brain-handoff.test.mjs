import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { parseNote } from '../core/brain/frontmatter.mjs';
import { closeLatestHandoff, latestHandoff, machineName, writeHandoff } from '../core/brain/handoff.mjs';
import { validateNote } from '../core/brain/validate.mjs';
import { callBrainTool } from '../core/mcp/tools.mjs';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const FIRST = new Date(2026, 11, 14, 18, 5, 0);
const SECOND = new Date(2026, 11, 15, 9, 30, 0);
// Built at run time so the repository's own secret scan never sees a token-shaped literal.
const TOKEN = `ghp_${'a'.repeat(30)}9`;
const PASSWORD = ['pass', 'word=', 'hunter22hunter22'].join('');

function makeVault(t) {
  const vault = mkdtempSync(join(tmpdir(), 'cairn handoff-'));
  t.after(() => rmSync(vault, { recursive: true, force: true }));
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({ vault_id: 'handoff-vault', owner: 'fixture-owner', schema_version: 2 }));
  return vault;
}

function run(vault, args, input) {
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8', input, env: { ...process.env, CAIRN_BRAIN: vault, CAIRN_HOME: join(vault, '.home') },
  });
}

function snapshot(vault) {
  const files = new Map();
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.name === '_brain') continue;
      if (entry.isDirectory()) walk(path);
      else files.set(path, readFileSync(path, 'utf8'));
    }
  };
  walk(vault);
  return files;
}

test('handoff: a valid journal note with done, next steps, files, branches, machine and date', (t) => {
  const vault = makeVault(t);
  const result = writeHandoff(vault, {
    text: 'Built the handoff command.', next: ['Write the tests', 'Update the docs'],
    files: ['core/brain/handoff.mjs, cli/commands/brain-handoff.mjs'], branches: ['feat/handoff'], machine: 'PERSO',
  }, FIRST);
  assert.equal(result.written, true);
  assert.equal(result.path, 'Journal/Handoff 2026-12-14 1805 PERSO.md');
  assert.deepEqual(result.files, ['core/brain/handoff.mjs', 'cli/commands/brain-handoff.mjs']);
  const parsed = parseNote(readFileSync(join(vault, result.path), 'utf8'));
  assert.deepEqual(validateNote(parsed.props), [], 'the note passes the note schema');
  assert.equal(parsed.props.type, 'daily');
  assert.deepEqual(parsed.props.tags, ['handoff']);
  assert.equal(parsed.props.status, 'open');
  assert.equal(parsed.props.machine, 'PERSO');
  assert.equal(parsed.props.created, '2026-12-14');
  assert.notEqual(parsed.props.privacy, 'red');
  assert.match(parsed.body, /## Next\n\n- \[ \] Write the tests\n- \[ \] Update the docs/);
  assert.match(parsed.body, /- `feat\/handoff`/);
  assert.match(readFileSync(join(vault, 'log.md'), 'utf8'), /handoff \| \[\[Handoff 2026-12-14 1805 PERSO\]\]/);

  const latest = latestHandoff(vault);
  assert.equal(latest.handoff.path, result.path);
  assert.equal(latest.handoff.machine, 'PERSO');
  assert.equal(latest.handoff.done, 'Built the handoff command.');
  assert.deepEqual(latest.handoff.next, [{ step: 'Write the tests', done: false }, { step: 'Update the docs', done: false }]);
  assert.deepEqual(latest.handoff.branches, ['feat/handoff']);
});

test('handoff: a new handoff closes the open one before it; --close closes the latest', (t) => {
  const vault = makeVault(t);
  const first = writeHandoff(vault, { text: 'Morning on the work PC.', machine: 'WORK' }, FIRST);
  const second = writeHandoff(vault, { next: ['Resume the review'], machine: 'PERSO' }, SECOND);
  assert.deepEqual(second.closes, [first.path]);
  const closed = parseNote(readFileSync(join(vault, first.path), 'utf8')).props;
  assert.equal(closed.status, 'closed');
  assert.equal(closed.closed_by, `[[${second.path.slice('Journal/'.length, -3)}]]`);
  assert.equal(latestHandoff(vault).handoff.path, second.path);
  assert.equal(latestHandoff(vault).open, 1);

  assert.equal(closeLatestHandoff(vault, SECOND).closed, second.path);
  assert.equal(latestHandoff(vault).handoff, null);
  assert.equal(closeLatestHandoff(vault, SECOND).closed, null);
});

test('handoff: ticked steps stay ticked; a red handoff is hidden from MCP and said so', (t) => {
  const vault = makeVault(t);
  const { path } = writeHandoff(vault, { next: ['One', 'Two'], machine: 'WORK' }, FIRST);
  const file = join(vault, path);
  writeFileSync(file, readFileSync(file, 'utf8').replace('- [ ] One', '- [x] One'));
  assert.deepEqual(latestHandoff(vault).handoff.next, [{ step: 'One', done: true }, { step: 'Two', done: false }]);
  writeFileSync(file, readFileSync(file, 'utf8').replace('privacy: orange', 'privacy: red'));
  assert.equal(latestHandoff(vault).handoff.path, path, 'the CLI owner sees it');
  const mcp = latestHandoff(vault, { mcp: true });
  assert.equal(mcp.handoff, null);
  assert.deepEqual(mcp.hidden, { count: 1, reason: 'privacy red' });
});

test('handoff: secrets, empty content and dry runs write nothing', (t) => {
  const vault = makeVault(t);
  const before = snapshot(vault);
  assert.throws(() => writeHandoff(vault, { text: `token ${TOKEN}`, machine: 'WORK' }, FIRST), /^Error: Refused/);
  assert.throws(() => writeHandoff(vault, { next: [`call with ${PASSWORD}`], machine: 'WORK' }, FIRST), /^Error: Refused/);
  assert.throws(() => writeHandoff(vault, { machine: 'WORK' }, FIRST), /needs what was done/);
  const dry = writeHandoff(vault, { text: 'Planned only.', machine: 'WORK', dryRun: true }, FIRST);
  assert.equal(dry.written, false);
  assert.match(dry.text, /^---\nid: /);
  assert.deepEqual(snapshot(vault), before);
  assert.equal(machineName('PC:01/<x>'), 'PC 01 x');
  assert.equal(machineName(''), 'unknown-machine');
});

test('cli: brain handoff writes from stdin, --latest prints it, --json is stable', (t) => {
  const vault = makeVault(t);
  const written = run(vault, ['brain', 'handoff', '--from-stdin', '--next', 'Open the PR', '--files', 'a.mjs,b.mjs', '--machine', 'WORK', '--json'], 'Line one.\nLine two.\n');
  assert.equal(written.status, 0, written.stderr);
  const result = JSON.parse(written.stdout);
  assert.equal(result.written, true);
  assert.equal(result.done, 'Line one.\nLine two.');
  assert.ok(existsSync(join(vault, result.path)));

  const latest = run(vault, ['brain', 'handoff', '--latest', '--json']);
  assert.equal(latest.status, 0, latest.stderr);
  const parsed = JSON.parse(latest.stdout);
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.handoff.path, result.path);
  assert.deepEqual(parsed.handoff.files, ['a.mjs', 'b.mjs']);
  const text = run(vault, ['brain', 'handoff', '--latest']);
  assert.match(text.stdout, /From WORK at /);
  assert.match(text.stdout, /- Open the PR/);

  const refused = run(vault, ['brain', 'handoff', `key ${TOKEN}`]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Refused/);
  assert.doesNotMatch(`${refused.stdout}${refused.stderr}`, new RegExp(TOKEN), 'the secret is never echoed');
  assert.equal(run(vault, ['brain', 'handoff', '--latest', '--next', 'x']).status, 1, '--latest takes no content');
  assert.equal(run(vault, ['brain', 'handoff', '--bogus']).status, 1);
});

test('mcp: brain_handoff_write and brain_handoff_latest round-trip', async (t) => {
  const vault = makeVault(t);
  const written = await callBrainTool(vault, 'brain_handoff_write', { done: 'Reviewed the PR.', next: ['Merge it'], branches: ['feat/x'] });
  assert.match(written.written, /^Journal\/Handoff /);
  const latest = await callBrainTool(vault, 'brain_handoff_latest', {});
  assert.equal(latest.handoff.done, 'Reviewed the PR.');
  assert.deepEqual(latest.handoff.next, [{ step: 'Merge it', done: false }]);
  assert.deepEqual(latest.handoff.branches, ['feat/x']);
  assert.ok(latest.dataNotice);
  await assert.rejects(callBrainTool(vault, 'brain_handoff_write', { next: 'not a list' }), /Invalid argument: next/);
});

test('hook: the session-start digest carries the latest open handoff', (t) => {
  const vault = makeVault(t);
  writeHandoff(vault, { text: 'Done.', next: ['Step A', 'Step B'], machine: 'PERSO' }, FIRST);
  const result = run(vault, ['hook', 'session-start'], JSON.stringify({ cwd: vault }));
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.length <= 1500);
  const digest = JSON.parse(result.stdout);
  assert.equal(digest.handoff.machine, 'PERSO');
  assert.deepEqual(digest.handoff.next, ['Step A', 'Step B']);
});
