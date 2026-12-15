import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { DEFAULT_STALE_DAYS, gardenBrain, gardenSettings, MAX_PER_RULE } from '../core/brain/garden.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'cli', 'bin', 'cairn.mjs');
const NOW = new Date('2026-12-14T12:00:00Z');
let counter = 0;

function id() {
  counter += 1;
  return `0190a1b2-c3d4-7e5f-8a9b-${String(counter).padStart(12, '0')}`;
}

function note(vault, path, props, body = '') {
  const file = join(vault, path);
  mkdirSync(join(file, '..'), { recursive: true });
  const all = {
    id: id(), owner: 'o', origin: 't', visibility: 'personal', classification: 'internal', privacy: 'green', ...props,
  };
  const lines = Object.entries(all).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}: ${value}`);
  writeFileSync(file, `---\n${lines.join('\n')}\n---\n# ${path.split('/').at(-1).replace(/\.md$/, '')}\n\n${body}\n`);
}

function vault(config = {}) {
  const path = mkdtempSync(join(tmpdir(), 'cairn-garden-'));
  mkdirSync(join(path, '_brain'), { recursive: true });
  writeFileSync(join(path, '_brain', 'config.json'), JSON.stringify({ schema_version: 2, vault_id: 't', owner: 'o', ...config }));
  return path;
}

const SUMMARY = (topic) => `${topic}: ${topic} described for the garden test fixture.`;
const rules = (report, rule) => report.findings.filter((item) => item.rule === rule);

test('garden settings: defaults, per-type overrides and ignored values are listed', () => {
  assert.deepEqual(gardenSettings(undefined).staleDays, { ...DEFAULT_STALE_DAYS });
  assert.equal(DEFAULT_STALE_DAYS.decision, 180);
  assert.equal(DEFAULT_STALE_DAYS.gotcha, 365);
  assert.equal(DEFAULT_STALE_DAYS.procedure, 120);
  assert.equal(DEFAULT_STALE_DAYS.topic, null);
  const custom = gardenSettings({ staleDays: { decision: 30, reference: 90, topic: 'x' }, inboxDays: 0, other: true });
  assert.equal(custom.staleDays.decision, 30);
  assert.equal(custom.staleDays.reference, 90);
  assert.equal(custom.staleDays.topic, null);
  assert.equal(custom.inboxDays, 14);
  assert.equal(custom.problems.length, 3, custom.problems.join('\n'));
});

test('garden: stale notes per type, Inbox waiting, orphans, weak summaries, duplicates, superseded links, broken links', () => {
  const path = vault({ garden: { staleDays: { reference: 30 }, inboxDays: 7 } });
  try {
    note(path, 'Maps/Ledger.md', { type: 'topic', summary: SUMMARY('the ledger map'), updated: '2010-01-01' }, '[[Fresh decision]] [[Old gotcha]] [[Old procedure]] [[Recent reference]]');
    note(path, 'Knowledge/Fresh decision.md', { type: 'decision', summary: SUMMARY('a decision made last month'), updated: '2026-11-01' });
    note(path, 'Knowledge/Old gotcha.md', { type: 'gotcha', summary: SUMMARY('an old gotcha'), created: '2025-06-01' });
    note(path, 'Procedures/Old procedure.md', { type: 'procedure', summary: SUMMARY('an old procedure'), updated: '2026-01-01', verified: '2026-10-01' });
    note(path, 'Knowledge/Recent reference.md', { type: 'reference', summary: SUMMARY('a reference checked long ago'), updated: '2026-09-01' });
    note(path, 'Inbox/raw idea.md', { created: '2026-11-01' }, 'raw');
    note(path, 'Inbox/new idea.md', { created: '2026-12-13' }, 'raw');
    note(path, 'Knowledge/Alone.md', { type: 'concept', summary: SUMMARY('an isolated concept'), updated: '2026-12-01' });
    note(path, 'Knowledge/Placeholder.md', { type: 'concept', summary: 'TODO write a real summary for this concept later on', updated: '2026-12-01' }, '[[Ledger]]');
    note(path, 'Knowledge/Short.md', { type: 'concept', summary: 'too short', updated: '2026-12-01' }, '[[Ledger]]');
    note(path, 'Knowledge/Cache.md', { type: 'concept', summary: SUMMARY('cache invalidation rules'), updated: '2026-12-01' }, '[[Ledger]]');
    note(path, 'Systems/Cache.md', { type: 'system', summary: SUMMARY('the cache server'), updated: '2026-12-01' }, '[[Ledger]]');
    note(path, 'Knowledge/Retry A.md', { type: 'concept', summary: 'Retry failed payment webhooks with exponential backoff and jitter.', updated: '2026-12-01' }, '[[Ledger]]');
    note(path, 'Knowledge/Retry B.md', { type: 'concept', summary: 'Retry failed payment webhooks with exponential backoff and jitter!', updated: '2026-12-01' }, '[[Ledger]]');
    note(path, 'Knowledge/Old choice.md', { type: 'decision', summary: SUMMARY('the old database choice'), status: 'superseded', superseded_by: '"[[New choice]]"', updated: '2024-01-01' });
    note(path, 'Knowledge/New choice.md', { type: 'decision', summary: SUMMARY('the new database choice'), supersedes: '"[[Old choice]]"', updated: '2026-12-01' }, 'Replaces [[Old choice]].');
    note(path, 'Procedures/Backup.md', { type: 'procedure', summary: SUMMARY('the nightly backup'), updated: '2026-12-01' },
      'Uses [[Old choice]], [[Missing note]], [ok](../Knowledge/Alone.md#x), ![[diagram.png]] and `[[Not a link]]`.\n\n```\n[[Also not a link]]\n```');

    const report = gardenBrain(path, { now: NOW });
    const paths = (rule) => rules(report, rule).map((item) => item.path).sort();
    assert.deepEqual(paths('stale'), ['Knowledge/Old gotcha.md', 'Knowledge/Recent reference.md'], 'a recent verified date counts as a review; topics never age');
    assert.equal(rules(report, 'stale').find((item) => item.path === 'Knowledge/Old gotcha.md').severity, 'info');
    assert.match(rules(report, 'stale')[0].command, /^cairn brain set ".+" verified=2026-12-14$/);
    assert.deepEqual(paths('inbox-waiting'), ['Inbox/raw idea.md']);
    assert.deepEqual(paths('orphan'), [], 'Alone is linked from Backup; topics are maps, never orphans');
    assert.deepEqual(paths('summary-weak'), ['Knowledge/Placeholder.md']);
    assert.equal(report.elsewhere.lint.summary, 1, 'a summary lint already reports is counted, not repeated');
    assert.deepEqual(rules(report, 'duplicate-title')[0].paths, ['Knowledge/Cache.md', 'Systems/Cache.md']);
    assert.deepEqual(rules(report, 'similar-notes')[0].paths, ['Knowledge/Retry A.md', 'Knowledge/Retry B.md']);
    const superseded = rules(report, 'superseded-linked');
    assert.deepEqual(superseded.map((item) => item.path), ['Procedures/Backup.md'], 'the replacement itself may link to it');
    assert.equal(superseded[0].command, 'cairn brain link "Procedures/Backup.md" "New choice"');
    const broken = rules(report, 'broken-link').map((item) => item.target).sort();
    assert.deepEqual(broken, ['Missing note', 'diagram.png'], 'code is not read for links; anchors and relative paths resolve');
    assert.equal(report.ok, false);
    for (const item of report.findings) {
      for (const key of ['severity', 'rule', 'path', 'why', 'action', 'command']) assert.ok(item[key], `${item.rule} has ${key}`);
    }

    writeFileSync(join(path, 'diagram.png'), '');
    rmSync(join(path, 'Procedures', 'Backup.md'));
    const after = gardenBrain(path, { now: NOW });
    assert.deepEqual(rules(after, 'orphan').map((item) => item.path), ['Knowledge/Alone.md']);
    assert.equal(rules(after, 'superseded-linked').length, 0);
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});

test('garden: body near-duplicates stay a doctor finding, and long lists are capped with a count', () => {
  const path = vault();
  try {
    const body = 'The deployment pipeline builds the image, runs the tests, pushes to the registry and then rolls out the canary before the full fleet.';
    note(path, 'Knowledge/Deploy one.md', { type: 'concept', summary: 'Deploy pipeline stages from image build to the full fleet rollout.', updated: '2026-12-01' }, body);
    note(path, 'Knowledge/Deploy two.md', { type: 'concept', summary: 'Deploy pipeline stages from image build to the full fleet rollout!', updated: '2026-12-01' }, body);
    for (let index = 0; index < MAX_PER_RULE + 3; index += 1) {
      note(path, `Knowledge/Lonely ${index}.md`, { type: 'concept', summary: `Unique subject q${index}x about item r${index}y and nothing more here.`, updated: '2026-12-01' });
    }
    const report = gardenBrain(path, { now: NOW });
    assert.equal(report.elsewhere.doctor.nearDuplicates, 1);
    assert.equal(rules(report, 'similar-notes').length, 0, 'the doctor already reports this pair');
    assert.equal(rules(report, 'orphan').length, MAX_PER_RULE);
    assert.equal(report.omitted.orphan, 5);
    assert.equal(report.counts.orphan, MAX_PER_RULE + 5);
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});

test('CLI: brain garden prints findings with commands, --json, another brain hides confidential notes, --propose is refused', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-garden-cli-'));
  const own = vault();
  const other = vault();
  const home = join(sandbox, 'home');
  const run = (...args) => spawnSync(process.execPath, [cli, 'brain', 'garden', ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, CAIRN_BRAIN: own, CAIRN_HOME: home, CAIRN_USAGE_DIR: join(home, 'usage') },
  });
  try {
    note(own, 'Knowledge/Old.md', { type: 'gotcha', summary: SUMMARY('an old gotcha'), updated: '2020-01-01' }, '[[Nowhere]]');
    const text = run();
    assert.equal(text.status, 2, text.stderr);
    assert.match(text.stdout, /warn broken-link  Knowledge\/Old\.md/);
    assert.match(text.stdout, /run: cairn brain search "Nowhere"/);
    assert.match(text.stdout, /cairn brain lint[\s\S]*cairn brain doctor/);
    const json = JSON.parse(run('--json').stdout);
    assert.equal(json.schemaVersion, 1);
    assert.equal(json.brain, 'own');
    assert.ok(!JSON.stringify(json).includes(own), 'no absolute path in the report');

    note(other, 'Knowledge/Secret.md', { type: 'concept', summary: SUMMARY('a confidential concept'), classification: 'confidential', privacy: 'red', updated: '2026-12-01' });
    note(other, 'Knowledge/Open.md', { type: 'concept', summary: SUMMARY('an internal concept'), updated: '2026-12-01' });
    const fromOther = JSON.parse(run('--brain', other, '--json').stdout);
    assert.equal(fromOther.notes, 1);
    assert.equal(fromOther.skipped.hiddenByClassification, 1);
    assert.ok(!JSON.stringify(fromOther).includes('Secret'));

    const propose = run('--propose');
    assert.equal(propose.status, 1);
    assert.match(propose.stderr, /--propose is not available: Cairn proposals write only the personal pack/);
    assert.equal(run('--nope').status, 1);
  } finally {
    for (const path of [sandbox, own, other]) rmSync(path, { recursive: true, force: true });
  }
});
