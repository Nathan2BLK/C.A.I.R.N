import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import {
  brainDigest, digestEntries, EMPHASIS_TYPES, fitDigest, localDay, parseSince, sinceDays,
} from '../core/brain/digest.mjs';
import { brainTools, callBrainTool } from '../core/mcp/tools.mjs';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const today = localDay();
const OLD = '2020-01-01';

function note(vault, path, props, body = '') {
  const file = join(vault, ...path.split('/'));
  mkdirSync(join(file, '..'), { recursive: true });
  const lines = Object.entries(props).map(([key, value]) => `${key}: ${Array.isArray(value) ? `[${value.join(', ')}]` : value}`);
  writeFileSync(file, `---\n${lines.join('\n')}\n---\n# ${path.split('/').at(-1).replace(/\.md$/, '')}\n\n${body}\n`);
}

function makeVault() {
  const vault = mkdtempSync(join(tmpdir(), 'cairn-digest-'));
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({ vault_id: 'digest', owner: 'tester', schema_version: 2 }));
  const base = { classification: 'internal', privacy: 'orange' };
  note(vault, 'Knowledge/Use Postgres.md', { ...base, type: 'decision', summary: 'We use Postgres for the ledger.', created: today, updated: today });
  note(vault, 'Knowledge/Old cache.md', { ...base, type: 'decision', summary: 'Old cache choice.', status: 'superseded', created: OLD, updated: today });
  note(vault, 'Knowledge/Proxy timeout.md', { ...base, type: 'gotcha', summary: 'The proxy cuts idle links after 60 s.', created: OLD, updated: today });
  note(vault, 'Systems/Ledger.md', { ...base, type: 'system', summary: 'The ledger service.', created: today, updated: today });
  note(vault, 'Procedures/Ancient.md', { ...base, type: 'procedure', summary: 'Not touched.', created: OLD, updated: OLD });
  note(vault, 'People/Secret person.md', { classification: 'restricted', privacy: 'red', type: 'person', summary: 'Private.', created: today, updated: today });
  return vault;
}

function git(vault, ...args) {
  return execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], { cwd: vault, encoding: 'utf8' });
}

function cairn(vault, home, ...args) {
  return spawnSync(process.execPath, [cli, 'brain', 'digest', ...args], {
    encoding: 'utf8', env: { ...process.env, CAIRN_BRAIN: vault, CAIRN_HOME: home },
  });
}

test('digest: window from note dates, emphasis types first, state changes, unchanged notes left out', () => {
  const vault = makeVault();
  try {
    const digest = brainDigest(vault, { since: today, until: today, git: false });
    assert.deepEqual(digest.groups.map(({ type }) => type), ['decision', 'gotcha', 'person', 'system']);
    assert.equal(digest.groups[0].emphasis, true);
    assert.equal(digest.groups.at(-1).emphasis, false);
    assert.deepEqual(digest.groups[0].created.map(({ title }) => title), ['Use Postgres']);
    assert.deepEqual(digest.groups[0].updated.map(({ title }) => title), ['Old cache']);
    assert.deepEqual(digest.counts, { created: 3, updated: 2, stateChanges: 1, removed: 0 });
    assert.deepEqual(digest.stateChanges.map(({ title, status }) => [title, status]), [['Old cache', 'superseded']]);
    assert.ok(!digestEntries(digest).some(({ title }) => title === 'Ancient'));
    assert.deepEqual(digest.git, { used: false, reason: 'not asked' });
    // Titles, summaries and paths only: never a note body.
    for (const entry of digestEntries(digest)) {
      assert.deepEqual(Object.keys(entry).filter((key) => !['change', 'type', 'title', 'summary', 'path', 'day', 'status', 'supersedes', 'raw', 'source'].includes(key)), []);
    }
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('contract: every emphasis type sorts before any other type', () => {
  const vault = mkdtempSync(join(tmpdir(), 'cairn-digest-order-'));
  try {
    for (const type of ['concept', 'zeta', ...[...EMPHASIS_TYPES].reverse(), 'alpha']) {
      note(vault, `N/${type}.md`, { type, summary: type, created: today, updated: today });
    }
    const digest = brainDigest(vault, { since: today, git: false });
    assert.deepEqual(digest.groups.map(({ type }) => type), [...EMPHASIS_TYPES, 'alpha', 'concept', 'zeta']);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('digest: hidden notes are counted, never dropped silently (privacy for MCP, classification across brains)', () => {
  const vault = makeVault();
  try {
    const mcp = brainDigest(vault, { since: today, mcp: true, git: false });
    assert.equal(mcp.notShown.private, 1);
    assert.ok(!digestEntries(mcp).some(({ title }) => title === 'Secret person'));
    const cross = brainDigest(vault, { since: today, audience: 'internal', git: false });
    assert.equal(cross.notShown.aboveClassification, 1);
    assert.ok(!digestEntries(cross).some(({ title }) => title === 'Secret person'));
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('digest: git history shows notes changed without a new date and removed files', () => {
  const vault = makeVault();
  try {
    git(vault, 'init', '-q');
    git(vault, 'add', '.');
    git(vault, 'commit', '-qm', 'start');
    // Edited without bumping `updated`, and a note removed.
    note(vault, 'Procedures/Ancient.md', { classification: 'internal', type: 'procedure', summary: 'Touched in git.', created: OLD, updated: OLD });
    unlinkSync(join(vault, 'Systems', 'Ledger.md'));
    git(vault, 'add', '-A');
    git(vault, 'commit', '-qm', 'edit');
    const digest = brainDigest(vault, { since: today });
    assert.equal(digest.git.used, true);
    assert.equal(digest.git.commits, 2);
    const ancient = digestEntries(digest).find(({ title }) => title === 'Ancient');
    assert.equal(ancient.source, 'git');
    assert.equal(ancient.change, 'created', 'added to git in the window');
    assert.deepEqual(digest.removed, ['Systems/Ledger.md']);
    // Across a boundary, the name of a removed file is counted, not shown.
    const cross = brainDigest(vault, { since: today, audience: 'internal' });
    assert.deepEqual(cross.removed, []);
    assert.equal(cross.notShown.removedNames, 1);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('fitDigest: keeps the important notes and states what it cut', () => {
  const vault = mkdtempSync(join(tmpdir(), 'cairn-digest-budget-'));
  try {
    note(vault, 'K/Key decision.md', { type: 'decision', summary: 'Kept.', created: today, updated: today });
    for (let index = 0; index < 60; index += 1) {
      note(vault, `C/Concept ${index}.md`, { type: 'concept', summary: 'A long summary that takes room in the answer. '.repeat(3), created: today, updated: today });
    }
    const fitted = fitDigest(brainDigest(vault, { since: today, git: false }), 400);
    assert.ok(fitted.tokens <= 400, `${fitted.tokens} tokens`);
    assert.equal(fitted.groups[0].type, 'decision');
    assert.equal(fitted.groups[0].created[0].title, 'Key decision');
    assert.ok(fitted.cut.notes > 0 && fitted.cut.byType.concept === fitted.cut.notes);
    assert.ok(fitted.cut.summaries > 0);
    assert.equal(digestEntries(fitted).length + fitted.cut.notes, 61, 'every note is shown or counted as cut');
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('digest dates: --since is validated, --days counts today', () => {
  assert.equal(parseSince('2026-02-28'), '2026-02-28');
  assert.throws(() => parseSince('2026-02-30'), /not a calendar date/);
  assert.throws(() => parseSince('yesterday'), /YYYY-MM-DD/);
  const now = new Date(2026, 11, 14, 9);
  assert.equal(sinceDays(1, now), '2026-12-14');
  assert.equal(sinceDays(7, now), '2026-12-08');
});

test('cairn brain digest: text and --json, bad options refused', () => {
  const vault = makeVault();
  const home = mkdtempSync(join(tmpdir(), 'cairn-digest-home-'));
  try {
    const text = cairn(vault, home, '--days', '1');
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /Brain own: 3 created, 2 updated/);
    assert.match(text.stdout, /Decision \* \(1 created, 1 updated\)/);
    assert.match(text.stdout, /State changes:\n {2}Old cache \[decision\] status superseded/);
    assert.match(text.stdout, /Git: not read \(not a git repository\)/);
    const json = cairn(vault, home, '--since', today, '--json');
    assert.equal(json.status, 0, json.stderr);
    const digest = JSON.parse(json.stdout);
    assert.equal(digest.schemaVersion, 1);
    assert.equal(digest.since, today);
    assert.ok(Array.isArray(digest.groups) && digest.notShown);
    const all = JSON.parse(cairn(vault, home, '--all', '--json').stdout);
    assert.deepEqual(all.brains.map(({ brain }) => brain), ['own']);
    assert.deepEqual(all.unreachable, []);
    assert.equal(cairn(vault, home, '--days', '0').status, 1);
    assert.equal(cairn(vault, home, '--since', today, '--days', '2').status, 1);
    assert.equal(cairn(vault, home, '--brain', 'x', '--all').status, 1);
    assert.equal(cairn(vault, home, '--bogus').status, 1);
  } finally {
    rmSync(vault, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test('cairn brain digest --all lists a brain it could not read', () => {
  const vault = makeVault();
  const home = mkdtempSync(join(tmpdir(), 'cairn-digest-home-'));
  try {
    writeFileSync(join(vault, '_brain', 'brains.json'), JSON.stringify({
      schemaVersion: 1, brains: [{ id: 'gone', kind: 'team', access: 'read', path: join(vault, 'missing') }],
    }));
    const all = JSON.parse(cairn(vault, home, '--all', '--json').stdout);
    assert.deepEqual(all.unreachable, [{ brain: 'gone', reason: 'not reachable' }]);
  } finally {
    rmSync(vault, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test('MCP brain_digest: listed, budgeted, private notes hidden and counted, bad arguments refused', async () => {
  const vault = makeVault();
  try {
    const tool = brainTools.find(({ name }) => name === 'brain_digest');
    assert.ok(tool, 'brain_digest is listed');
    assert.equal(tool.inputSchema.additionalProperties, false);
    const answer = await callBrainTool(vault, 'brain_digest', { days: 1, budget: 400 });
    assert.ok(answer.tokens <= 400);
    assert.equal(answer.notShown.private, 1);
    assert.ok(answer.cut && typeof answer.cut.notes === 'number');
    assert.ok(!JSON.stringify(answer).includes('Secret person'));
    await assert.rejects(callBrainTool(vault, 'brain_digest', { days: 0 }), /days/);
    await assert.rejects(callBrainTool(vault, 'brain_digest', { budget: 50 }), /budget/);
    await assert.rejects(callBrainTool(vault, 'brain_digest', { since: 'soon' }), /YYYY-MM-DD/);
    await assert.rejects(callBrainTool(vault, 'brain_digest', { brain: 'nope' }), /not registered/);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});
