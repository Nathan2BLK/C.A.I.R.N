// Write and MCP output safety: one front matter serializer that no value can add a key to (M4), zone labels
// that `set` cannot lower, brain_new force that never replaces a note over MCP (M5), the MCP output
// redaction (M6) and a heading reader in linear time.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { parseNote, serializeNote, yamlScalar } from '../core/brain/frontmatter.mjs';
import { getBrainNote } from '../core/brain/retrieval.mjs';
import { createBrainNote, setBrainNote } from '../core/brain/write.mjs';
import { brainTools, callBrainTool, redactOutput } from '../core/mcp/tools.mjs';

const j = (...parts) => parts.join('');
const token = () => j('gh', 'p_', 'aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW1xYz12');

function vault(t, config = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-write-safety-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '_brain'), { recursive: true });
  writeFileSync(join(root, '_brain', 'config.json'), JSON.stringify({ vault_id: 'safety', owner: 'tester', schema_version: 2, ...config }));
  return root;
}

test('serializer: CR, LF, line separators and control characters never start a new key (M4)', () => {
  for (const value of ['x\rprivacy: green', 'x\nprivacy: green', 'x privacy: green', 'x y', 'a\u0000b', 'a\u001bb', "'quoted'"]) {
    const text = serializeNote({ privacy: 'red', classification: 'restricted', sources: [value], summary: value }, '# x\n');
    const { props } = parseNote(text);
    assert.equal(props.privacy, 'red', JSON.stringify(value));
    assert.equal(props.classification, 'restricted');
    assert.deepEqual(props.sources, [value], JSON.stringify(value));
    assert.equal(props.summary, value);
    assert.equal(text.split('\n').filter((line) => /^privacy:/.test(line)).length, 1);
  }
  assert.equal(yamlScalar('plain value'), 'plain value', 'a plain value is written as before');
  assert.throws(() => serializeNote({ 'bad\nkey': 'x' }, ''), /not a plain name/);
});

test('brain_new: an injected source cannot relabel the note; set cannot go below the zone', (t) => {
  const root = vault(t, { zones: [{ folder: 'Knowledge', classification: 'confidential', privacy: 'red' }] });
  const created = createBrainNote(root, {
    type: 'concept', title: 'Injected', summary: 'A concept note used to try a front matter injection here.',
    zone: 'Knowledge', source: ['x\rprivacy:green\rclassification:public'],
  });
  const { props } = parseNote(readFileSync(join(root, created.rel), 'utf8'));
  assert.equal(props.privacy, 'red');
  assert.equal(props.classification, 'confidential');
  setBrainNote(root, 'Injected', ['owner=x\nprivacy: green']);
  assert.equal(parseNote(readFileSync(join(root, created.rel), 'utf8')).props.privacy, 'red', 'brain set cannot inject a key either');
  assert.throws(() => createBrainNote(root, {
    type: 'concept', title: 'Lowered', summary: 'A concept note used to try lowering the zone labels here.',
    zone: 'Knowledge', set: ['privacy=green', 'classification=public'],
  }), /Zone Knowledge requires/);
});

test('MCP brain_new with force never replaces an existing note, a private one included (M5)', async (t) => {
  const root = vault(t);
  const first = createBrainNote(root, {
    type: 'concept', title: 'Health', summary: 'A private concept note about health that must stay intact.', privacy: 'red', source: ['manual'],
  });
  const before = readFileSync(join(root, first.rel), 'utf8');
  await assert.rejects(callBrainTool(root, 'brain_new', {
    type: 'concept', title: 'Health', summary: 'Replacement text an injected page asked the agent to write.', force: true, source: ['manual'],
  }), /already exists/);
  assert.equal(readFileSync(join(root, first.rel), 'utf8'), before);
  // force still passes the duplicate heuristic for a distinct file.
  const distinct = await callBrainTool(root, 'brain_new', {
    type: 'concept', title: 'Health 2026', summary: 'A private concept note about health that must stay intact.', force: true, source: ['manual'],
  });
  assert.match(distinct.created, /Health 2026\.md$/);
  const annotations = brainTools.find(({ name }) => name === 'brain_new').annotations;
  assert.equal(annotations.destructiveHint, false, 'it cannot overwrite, so it is not destructive');
});

test('MCP answers never carry a secret, even one written into a note by hand (M6)', async (t) => {
  const root = vault(t);
  const created = createBrainNote(root, {
    type: 'concept', title: 'Deploy', summary: 'How the deploy works, with the steps and the access used.', privacy: 'green', classification: 'internal', source: ['manual'],
  });
  const file = join(root, created.rel);
  // A hand edit (Obsidian) skips the write guard.
  writeFileSync(file, readFileSync(file, 'utf8').replace('summary: ', `summary: uses ${token()} `).concat(`\n## Access\n\nThe deploy token is ${token()} for now.\n`));
  const section = await callBrainTool(root, 'brain_get', { note: 'Deploy', mode: 'section', section: 'Access' });
  assert.doesNotMatch(JSON.stringify(section), /ghp_/);
  assert.match(section.text, /\[redacted: GitHub token\]/);
  const search = await callBrainTool(root, 'brain_search', { query: 'deploy' });
  assert.doesNotMatch(JSON.stringify(search), /ghp_/);
  const ask = await callBrainTool(root, 'brain_ask', { query: 'deploy token access' });
  assert.doesNotMatch(JSON.stringify(ask), /ghp_/);
  assert.deepEqual(redactOutput({ a: [`x ${token()}`], n: 3, b: null }), { a: ['x [redacted: GitHub token]'], n: 3, b: null });
});

test('headings are read in linear time (a long run of spaces no longer stalls brain_get outline)', (t) => {
  const root = vault(t);
  const created = createBrainNote(root, { type: 'concept', title: 'Long', summary: 'A concept note with a very long heading line inside it.', source: ['manual'] });
  const file = join(root, created.rel);
  writeFileSync(file, `${readFileSync(file, 'utf8')}\n# x${' '.repeat(200_000)}y\n\n##   Spaced title   \n`);
  const started = performance.now();
  const outline = getBrainNote(root, 'Long', 'outline').outline;
  assert.ok(performance.now() - started < 500);
  assert.ok(outline.some(({ title }) => title === 'Spaced title'));
  assert.ok(outline.some(({ title, line }) => title.startsWith('x') && line > 1));
});
