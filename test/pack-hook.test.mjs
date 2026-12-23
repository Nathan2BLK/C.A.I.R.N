import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ORG_PACKS } from '../core/spec/layers.mjs';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));

function temporary(name) {
  return mkdtempSync(join(tmpdir(), `cairn-${name}-`));
}

function run(args, options = {}) {
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    env: { ...process.env, CAIRN_BRAIN: '' },
    ...options,
  });
}

test('pack commands persist enabled packs and install renders only their content', (t) => {
  const root = temporary('packs');
  const home = join(root, 'cairn-home');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const listed = run(['pack', 'list', '--home', home]);
  assert.equal(listed.status, 0, listed.stderr);
  const defaults = JSON.parse(listed.stdout);
  // Organisation packs, when present, are listed too and always opt-in.
  assert.deepEqual(defaults.map(({ name }) => name).filter((name) => !ORG_PACKS.includes(name)), ['brain-skill', 'cairn-deck', 'core', 'creative', 'dev', 'life', 'manager']);
  for (const id of ORG_PACKS) assert.equal(defaults.find(({ name }) => name === id)?.enabled ?? false, false, id);
  assert.equal(defaults.find(({ name }) => name === 'manager').enabled, false, 'the manager pack is opt-in');
  assert.equal(defaults.find(({ name }) => name === 'life').enabled, false, 'the life pack is opt-in');
  assert.equal(defaults.find(({ name }) => name === 'cairn-deck').enabled, false);
  assert.equal(defaults.find(({ name }) => name === 'creative').enabled, false, 'the presenter is opt-in');
  assert.deepEqual(defaults.filter(({ enabled }) => enabled).map(({ name }) => name), ['brain-skill', 'core', 'dev']);

  // The core pack owns the coordinator and the protected names: `pack disable core` is refused.
  const refused = run(['pack', 'disable', 'core', '--home', home]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Refused: cannot disable core: it is always on/);
  assert.equal(existsSync(join(home, 'config.json')), false, 'a refusal writes nothing');
  // The pack that was split answers with the names that replaced it, for every command that takes a name.
  for (const command of ['enable', 'disable', 'info']) {
    const renamed = run(['pack', command, 'team', '--home', home]);
    assert.equal(renamed.status, 1);
    assert.match(renamed.stderr, /Pack team was split into core, dev and creative/, `pack ${command} team`);
  }
  assert.equal(existsSync(join(home, 'config.json')), false);
  // A hand-edited config without core still loads it (it is always on) and renders only what is enabled besides.
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ packs: ['brain-skill'] }));
  assert.deepEqual(JSON.parse(run(['pack', 'list', '--home', home]).stdout).filter(({ loaded }) => loaded).map(({ name }) => name), ['brain-skill', 'core']);
  assert.equal(run(['pack', 'enable', 'dev', '--home', home]).status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).packs, ['brain-skill', 'core', 'dev']);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ packs: ['brain-skill'] }));
  const installed = run(['install', '--apply', '--home', home]);
  assert.equal(installed.status, 0, installed.stderr);
  assert.equal(existsSync(join(home, '.copilot', 'agents', 'coordinator.agent.md')), true, 'core is always on');
  assert.equal(existsSync(join(home, '.copilot', 'agents', 'developer.agent.md')), false, 'dev is not enabled');
  assert.doesNotMatch(readFileSync(join(home, '.copilot', 'agents', 'coordinator.agent.md'), 'utf8'), /IMPLEMENT|developer|presenter/);
  assert.equal(existsSync(join(home, '.copilot', 'skills', 'cairn', 'SKILL.md')), true);
  assert.equal(existsSync(join(home, '.copilot', 'mcp-config.json')), true);
});

test('session-start digest is compact, private-safe, and finds a system repository', (t) => {
  const root = temporary('hook');
  const vault = join(root, 'vault');
  const repository = join(root, 'repository');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(vault, '_brain'), { recursive: true });
  mkdirSync(join(vault, 'Knowledge'), { recursive: true });
  mkdirSync(join(vault, 'Systems'), { recursive: true });
  mkdirSync(repository);
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({ vault_id: 'hook-vault' }));
  writeFileSync(join(vault, 'Knowledge', 'New.md'), `---
type: concept
summary: Recent public summary.
privacy: green
updated: 2026-12-04
---
# New note
`);
  writeFileSync(join(vault, 'Knowledge', 'Private.md'), `---
type: concept
summary: PRIVATE DIGEST SENTINEL
privacy: red
updated: 2026-12-05
---
# Private note
`);
  writeFileSync(join(vault, 'Systems', 'Repository.md'), `---
type: system
summary: System summary for the current repository.
privacy: green
repo_path: ${repository.replaceAll('\\', '\\\\')}
updated: 2026-11-01
---
# Repository
`);

  const result = run(['hook', 'session-start'], {
    cwd: repository,
    env: { ...process.env, CAIRN_BRAIN: vault },
    input: JSON.stringify({ cwd: repository }),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.length <= 1500);
  const digest = JSON.parse(result.stdout);
  assert.equal(digest.vault, 'hook-vault');
  assert.equal(digest.notes, 2);
  assert.equal(digest.recent[0].title, 'New note');
  assert.match(digest.recent[0].summary, /Recent public summary/);
  assert.equal(digest.system.title, 'Repository');
  assert.doesNotMatch(result.stdout, /PRIVATE DIGEST SENTINEL|Private note/);
});

test('session hooks tolerate missing vaults, bad stdin, and reserved stop events', (t) => {
  const root = temporary('hook-fallback');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [args, input] of [
    [['hook', 'session-start'], '{not json'],
    [['hook', 'session-stop'], 'anything'],
  ]) {
    const result = run(args, { cwd: root, input, env: { ...process.env, CAIRN_BRAIN: '', CAIRN_HOME: join(root, 'no-config') } });
    assert.equal(result.status, 0, result.stderr);
    if (args.at(-1) === 'session-start') assert.equal(JSON.parse(result.stdout).vault, null);
  }
});

test('post-edit hook: a note edited by hand gets its lint errors back; any other file gets nothing', (t) => {
  const root = temporary('hook-post-edit');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const vault = join(root, 'vault');
  cpSync(fileURLToPath(new URL('./fixtures/eval-vault', import.meta.url)), vault, { recursive: true });
  rmSync(join(vault, '_brain', 'cache'), { recursive: true, force: true });
  const repository = join(root, 'repository');
  mkdirSync(repository);
  writeFileSync(join(repository, 'README.md'), '# Not a note\n');
  const env = { ...process.env, CAIRN_BRAIN: vault };
  const edit = (filePath, cwd = root, change = { old_string: 'type: concept', new_string: 'type: concept\nprivacy: purple' }) => run(
    ['hook', 'post-edit', '--harness', 'claude-code'],
    { cwd, env, input: JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Edit', cwd, tool_input: { file_path: filePath, ...change } }) },
  );

  const body = edit(join(vault, 'Systems', 'Database Tier.md'), root, { old_string: 'replica', new_string: 'replicas' });
  assert.equal(body.status, 0, body.stderr);
  assert.equal(body.stdout, '', 'a body edit is not answered with errors the note already had');

  const created = run(['brain', 'new', '--type', 'procedure', '--title', 'Hook probe', '--source', 'https://example.test/probe',
    '--summary', 'A probe note written by the brain new command for the post-edit hook test.'], { cwd: root, env });
  assert.equal(created.status, 0, created.stderr);
  const written = run(['hook', 'post-edit', '--harness', 'claude-code'], {
    cwd: root, env, input: JSON.stringify({ tool_name: 'Write', cwd: root, tool_input: { file_path: join(vault, 'Procedures', 'Hook probe.md'), content: 'x' } }),
  });
  assert.equal(written.status, 0, written.stderr);
  assert.equal(written.stdout, '', 'a lint-clean note says nothing');

  writeFileSync(join(vault, 'Knowledge', 'Broken.md'), '---\ntype: concept\nprivacy: purple\n---\n# Broken\n');
  const broken = edit('vault/Knowledge/Broken.md');
  assert.equal(broken.status, 0, broken.stderr);
  const answer = JSON.parse(broken.stdout);
  assert.equal(answer.decision, 'block');
  assert.match(answer.reason, /Knowledge\/Broken\.md now has \d+ error/);
  assert.match(answer.reason, /brain_new/);

  const big = run(['hook', 'post-edit', '--harness', 'claude-code'], {
    cwd: root, env, input: JSON.stringify({ tool_name: 'Write', cwd: root, tool_input: { file_path: join(vault, 'Knowledge', 'Broken.md'), content: 'x'.repeat(200_000) } }),
  });
  assert.equal(JSON.parse(big.stdout).decision, 'block', 'a large Write payload is still read whole');
  mkdirSync(join(vault, '_brain', 'notes'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'notes', 'scratch.md'), '---\nfoo: bar\n---\n');
  for (const other of [join(repository, 'README.md'), join(vault, 'Knowledge', 'notes.txt'), join(vault, '_brain', 'notes', 'scratch.md')]) {
    const quiet = edit(other, repository);
    assert.equal(quiet.status, 0);
    assert.equal(quiet.stdout, '', `${other} is not a brain note`);
  }
  const garbage = run(['hook', 'post-edit', '--harness', 'claude-code'], { cwd: root, env, input: '{not json' });
  assert.equal(garbage.status, 0);
  assert.equal(garbage.stdout, '');
});

test('post-edit hook: Codex patches and Copilot edits get the brain lint back beside the result, other edits nothing', (t) => {
  const root = temporary('hook-post-edit-patch');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const vault = join(root, 'vault');
  cpSync(fileURLToPath(new URL('./fixtures/eval-vault', import.meta.url)), vault, { recursive: true });
  rmSync(join(vault, '_brain', 'cache'), { recursive: true, force: true });
  writeFileSync(join(vault, 'Knowledge', 'Broken.md'), '---\ntype: concept\nprivacy: purple\n---\n# Broken\n');
  const broken = join(vault, 'Knowledge', 'Broken.md');
  const clean = join(vault, 'Systems', 'Database Tier.md');
  const env = { ...process.env, CAIRN_BRAIN: vault };
  const hook = (harness, payload) => {
    const result = run(['hook', 'post-edit', '--harness', harness], { cwd: root, env, input: JSON.stringify({ cwd: root, ...payload }) });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout ? JSON.parse(result.stdout) : null;
  };
  const patch = (...lines) => hook('codex', { hook_event_name: 'PostToolUse', tool_name: 'apply_patch', tool_input: { command: ['*** Begin Patch', ...lines, '*** End Patch'].join('\n') } });

  // As Codex CLI 0.180.0 sends it: one patch, here with two files.
  const added = patch(`*** Update File: ${clean}`, '@@', '-replica', '+replicas', `*** Add File: ${broken}`, '+---', '+type: concept', '+---');
  assert.equal(added.hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.match(added.hookSpecificOutput.additionalContext, /Knowledge\/Broken\.md now has \d+ error/);
  assert.equal('decision' in added, false, 'the result of the edit stays');
  assert.ok(patch('*** Update File: vault/Knowledge/Old.md', `*** Move to: ${broken}`, '@@', '-privacy: green', '+privacy: purple'), 'a moved note is read at its new place');
  assert.equal(patch(`*** Update File: ${broken}`, '@@', '-Some text', '+Other text'), null, 'a body edit is not answered with older errors');
  assert.equal(patch(`*** Delete File: ${broken}`), null);
  assert.equal(patch('*** Add File: README.md', '+---', '+type: x', '+---'), null);

  // As Copilot CLI 1.0.129 sends it.
  const created = hook('copilot', { toolName: 'create', toolArgs: { path: broken, file_text: '---\ntype: concept\n---\n' } });
  assert.match(created.additionalContext, /Knowledge\/Broken\.md now has/);
  assert.ok(hook('copilot', { toolName: 'edit', toolArgs: JSON.stringify({ path: broken, old_str: 'privacy: green', new_str: 'privacy: purple' }) }), 'arguments sent as text');
  assert.equal(hook('copilot', { toolName: 'edit', toolArgs: { path: broken, old_str: 'word', new_str: 'words' } }), null);
  assert.equal(hook('copilot', { toolName: 'edit', toolArgs: 7 }), null);
});
