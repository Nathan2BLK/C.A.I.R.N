import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { CAPTURE_RULES, captureBrainNote, captureOptions, captureSummary, captureTitle, guessCaptureType } from '../core/brain/capture.mjs';
import { parseNote } from '../core/brain/frontmatter.mjs';
import { isUuidv7 } from '../core/brain/id.mjs';
import { NOTE_TYPES, validateNote } from '../core/brain/validate.mjs';
import { brainTools, callBrainTool } from '../core/mcp/tools.mjs';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));

function makeVault(t, config = {}) {
  const vault = mkdtempSync(join(tmpdir(), 'cairn-capture-'));
  t.after(() => rmSync(vault, { recursive: true, force: true }));
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({ vault_id: 'capture', owner: 'tester', schema_version: 2, ...config }));
  return vault;
}

function run(vault, home, args, input) {
  return spawnSync(process.execPath, [cli, 'brain', 'capture', ...args], {
    encoding: 'utf8', input, env: { ...process.env, CAIRN_BRAIN: vault, CAIRN_HOME: home },
  });
}

function files(vault) {
  const found = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else found.push(path.slice(vault.length + 1).replaceAll('\\', '/'));
    }
  };
  walk(vault);
  return found.sort();
}

test('contract: only explicit prefixes type a capture, and every rule names itself', () => {
  assert.deepEqual(guessCaptureType('Decision: keep Postgres'), { type: 'decision', rule: 'decision-prefix', label: 'starts with "Decision:"', rest: 'keep Postgres' });
  assert.equal(guessCaptureType('gotcha:  proxy cuts idle links').type, 'gotcha');
  assert.equal(guessCaptureType('TODO renew the certificate').type, 'work-item');
  assert.equal(guessCaptureType('todo: renew').type, 'work-item');
  assert.equal(guessCaptureType('Work-item: ship it').type, 'work-item');
  // Words in the middle, look-alikes and missing colons do not type anything.
  for (const text of ['We made a decision: keep Postgres', 'Decisions are hard', 'Decision keep it', 'todos for today', 'Daily: log']) {
    assert.equal(guessCaptureType(text), null, text);
  }
  for (const rule of CAPTURE_RULES) {
    assert.ok(NOTE_TYPES.includes(rule.type), rule.id);
    assert.match(rule.label, /^starts with "/);
  }
});

test('title and summary come from the text', () => {
  assert.equal(captureTitle('\n## call the bank\nabout the loan'), 'Call the bank');
  assert.ok(captureTitle('word '.repeat(40)).length <= 80);
  assert.equal(captureSummary('one\ntwo   three'), 'one two three');
  assert.ok(captureSummary('long words '.repeat(40)).length <= 200);
  const { options, rule } = captureOptions({ text: 'Decision: we keep Postgres for the ledger because the team knows it' });
  assert.equal(options.type, 'decision');
  assert.equal(options.inbox, true, 'a guessed type stays in the Inbox');
  assert.equal(options.title, 'We keep Postgres for the ledger because the team knows it');
  assert.equal(rule.label, 'starts with "Decision:"');
  assert.match(options.body, /Decision: we keep Postgres/, 'the body keeps the full text');
  assert.throws(() => captureOptions({ text: '   ' }), /Nothing to capture/);
  assert.throws(() => captureOptions({ text: 'x', type: 'nope' }), /Unknown type/);
});

test('capture into the Inbox: valid id and labels, relaxed findings listed, names never overwritten', (t) => {
  const vault = makeVault(t);
  const first = captureBrainNote(vault, { text: 'buy milk' });
  assert.equal(first.path, 'Inbox/Buy milk.md');
  assert.deepEqual(first.relaxed, ['MISSING_REQUIRED:type', 'INVALID_SUMMARY_LENGTH:summary']);
  assert.equal(first.rule.id, 'none');
  const second = captureBrainNote(vault, { text: 'buy milk' });
  assert.equal(second.path, 'Inbox/Buy milk 2.md');
  const parsed = parseNote(readFileSync(join(vault, 'Inbox', 'Buy milk.md'), 'utf8'));
  assert.ok(isUuidv7(parsed.props.id));
  assert.equal(parsed.props.classification, 'restricted');
  assert.equal(parsed.props.privacy, 'orange');
  assert.equal(parsed.props.type, undefined);
  // Every finding left in the note is one that was reported as relaxed: nothing else is wrong.
  assert.deepEqual(validateNote(parsed.props).map(({ code, field }) => `${code}:${field}`), first.relaxed);
  assert.match(readFileSync(join(vault, 'log.md'), 'utf8'), /capture \| \[\[Buy milk\]\] \(untyped\)/);
});

test('capture with --type files the note in its folder with brain new validation', (t) => {
  const vault = makeVault(t);
  assert.throws(() => captureBrainNote(vault, { text: 'Use Postgres', type: 'decision' }), /requires at least one --source/);
  assert.throws(() => captureBrainNote(vault, { text: 'Short', type: 'concept', source: ['[[x]]'] }), /INVALID_SUMMARY_LENGTH/);
  const result = captureBrainNote(vault, {
    text: 'Use Postgres for the ledger because the whole team already runs it', type: 'decision', source: ['[[Architecture review]]'],
  });
  assert.equal(result.path, 'Knowledge/Use Postgres for the ledger because the whole team already runs it.md');
  assert.equal(result.inbox, false);
  assert.deepEqual(result.relaxed, []);
  const parsed = parseNote(readFileSync(join(vault, ...result.path.split('/')), 'utf8'));
  assert.deepEqual(validateNote(parsed.props), []);
});

test('dry run writes nothing and shows the exact file; secrets are refused before any preview', (t) => {
  const vault = makeVault(t);
  const before = files(vault);
  const plan = captureBrainNote(vault, { text: 'Gotcha: the proxy cuts idle connections after sixty seconds' }, { dryRun: true });
  assert.deepEqual(files(vault), before, 'nothing written');
  assert.equal(plan.type, 'gotcha');
  assert.match(plan.text, /^---\nid: [0-9a-f-]{36}\ntype: gotcha\n/);
  assert.deepEqual(plan.also, ['log.md', 'Journal/' + plan.text.match(/created: (\S+)/)[1] + '.md']);
  assert.throws(() => captureBrainNote(vault, { text: ['password', 'Sup3rSecretValue99'].join(' = ') }, { dryRun: true }), /^Error: Refused/);
  assert.deepEqual(files(vault), before);
});

test('zone labels apply to Inbox captures', (t) => {
  const vault = makeVault(t, { zones: [{ folder: 'Inbox', classification: 'confidential', privacy: 'red' }] });
  const result = captureBrainNote(vault, { text: 'A thought' });
  const parsed = parseNote(readFileSync(join(vault, ...result.path.split('/')), 'utf8'));
  assert.equal(parsed.props.classification, 'confidential');
  assert.equal(parsed.props.privacy, 'red');
});

test('cairn brain capture: text, stdin, --json, --dry-run and refusals', (t) => {
  const vault = makeVault(t);
  const home = mkdtempSync(join(tmpdir(), 'cairn-capture-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const text = run(vault, home, ['TODO', 'renew', 'the', 'certificate']);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /^Captured Inbox\/Renew the certificate\.md \[[0-9a-f]{8}\]\nType: work-item; rule: starts with "TODO"\./);
  const stdin = run(vault, home, ['--from-stdin', '--json'], 'First line of a pasted note\nmore text here\n');
  assert.equal(stdin.status, 0, stdin.stderr);
  assert.equal(JSON.parse(stdin.stdout).path, 'Inbox/First line of a pasted note.md');
  const dry = run(vault, home, ['an idea', '--dry-run']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /^Would capture Inbox\/An idea\.md/);
  assert.match(dry.stdout, /Nothing written\. The file would be:\n\n---\n/);
  assert.equal(existsSync(join(vault, 'Inbox', 'An idea.md')), false);
  const secret = run(vault, home, [['token', 'abcd1234efgh5678ijkl'].join('=')]);
  assert.equal(secret.status, 1);
  assert.match(secret.stderr, /^Refused/);
  assert.doesNotMatch(secret.stderr, /abcd1234/);
  assert.equal(run(vault, home, ['x', '--from-stdin'], 'y').status, 1);
  assert.equal(run(vault, home, ['--bogus']).status, 1);
  assert.match(run(vault, home, ['x', '--type', 'decision']).stderr, /capture without --type/);
  assert.match(run(vault, home, ['x', '--brain', 'nope']).stderr, /not registered/);
});

test('MCP brain_capture: listed as a write tool, captures into the Inbox, refuses a read-only brain', async (t) => {
  const vault = makeVault(t);
  const tool = brainTools.find(({ name }) => name === 'brain_capture');
  assert.ok(tool);
  assert.deepEqual(tool.inputSchema.required, ['text']);
  const answer = await callBrainTool(vault, 'brain_capture', { text: 'Gotcha: cache keys ignore the tenant id in staging' });
  assert.equal(answer.captured, 'Inbox/Cache keys ignore the tenant id in staging.md');
  assert.equal(answer.type, 'gotcha');
  assert.equal(answer.rule, 'starts with "Gotcha:"');
  assert.deepEqual(answer.relaxed, ['MISSING_SOURCES:sources']);
  const other = makeVault(t);
  writeFileSync(join(vault, '_brain', 'brains.json'), JSON.stringify({ schemaVersion: 1, brains: [{ id: 'team', kind: 'team', access: 'read', path: other }] }));
  await assert.rejects(callBrainTool(vault, 'brain_capture', { text: 'x', brain: 'team' }), /write access/);
  await assert.rejects(callBrainTool(vault, 'brain_capture', { text: 'x', source: 'not a list' }), /source/);
});
