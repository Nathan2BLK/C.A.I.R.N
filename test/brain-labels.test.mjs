// One reading of the privacy and classification labels (core/brain/labels.mjs), used by every gate:
// case, quotes, comments, lists and duplicate keys never turn a red note into a readable one (H1),
// a list-valued label never breaks the search index, and a stale index never serves a note now red (M2).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { parseNote } from '../core/brain/frontmatter.mjs';
import { foreignProps } from '../core/brain/foreign.mjs';
import { classificationOf, isRed, privacyOf, strictest, PRIVACY_LEVELS } from '../core/brain/labels.mjs';
import { brainContext, classificationAllowed, getBrainNote, searchBrainDetailed } from '../core/brain/retrieval.mjs';
import { isRedNote } from '../core/brain/sync.mjs';
import { classificationGate } from '../cli/commands/brain-exchange.mjs';
import { callBrainTool } from '../core/mcp/tools.mjs';

const RED_SPELLINGS = [
  'privacy: RED', 'privacy: Red', 'privacy: " red "', "privacy: 'red'", 'privacy: red # keep private',
  'privacy: [red]', 'privacy: [green, red]', 'privacy:\n  - red', 'privacy: red\nprivacy: green',
  'privacy: green\nprivacy: red', 'privacy: secret', 'privacy: r​ed',
];
const note = (labels, body = 'The diagnosis is kept here, zebra marker.') => `---\nid: ${Math.random().toString(36).slice(2)}\ntype: concept\nsummary: A note about zebra health for the label tests here.\nclassification: internal\n${labels}\n---\n# Note\n\n## Details\n\n${body}\n`;

function vault(t) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-labels-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '_brain'), { recursive: true });
  mkdirSync(join(root, 'Knowledge'), { recursive: true });
  writeFileSync(join(root, '_brain', 'config.json'), JSON.stringify({ vault_id: 'labels', owner: 'tester', schema_version: 2 }));
  return root;
}

test('labels: every spelling of red reads red, unknown values fail closed, absent is null', () => {
  for (const spelling of RED_SPELLINGS) {
    const { props } = parseNote(note(spelling));
    assert.equal(privacyOf(props), 'red', spelling);
    assert.equal(isRed(props), true, spelling);
    assert.equal(isRedNote(note(spelling)), true, spelling);
  }
  assert.equal(privacyOf({ privacy: 'green' }), 'green');
  assert.equal(privacyOf({ privacy: ' Orange ' }), 'orange');
  assert.equal(privacyOf({}), null);
  assert.equal(privacyOf({ privacy: '' }), null);
  assert.equal(privacyOf({ privacy: { nested: 'green' } }), 'red', 'an object is not understood');
  assert.equal(classificationOf({ classification: 'Internal' }), 'internal');
  assert.equal(classificationOf({ classification: ['public', 'confidential'] }), 'confidential');
  assert.equal(classificationOf({ classification: 'top-secret' }), 'restricted');
  assert.equal(strictest(PRIVACY_LEVELS, 'green', 'orange'), 'orange');
  assert.equal(classificationAllowed('Internal', 'internal'), true);
  assert.equal(classificationAllowed('internal # team', 'internal'), true);
  assert.equal(classificationAllowed('[confidential]', 'internal'), false);
  assert.equal(classificationAllowed('unknown', 'internal'), false);
});

test('front matter: a label key written twice keeps the strictest value and is reported', () => {
  const parsed = parseNote('---\ntype: concept\nprivacy: red\nprivacy: green\nclassification: internal\nclassification: public\n---\n');
  assert.equal(parsed.props.privacy, 'red');
  assert.equal(parsed.props.classification, 'internal');
  assert.ok(parsed.errors.includes('DUPLICATE_KEY'));
  // Well-formed notes read exactly as before.
  const plain = parseNote('---\ntype: concept\nprivacy: green\nclassification: public\ntopics: [a, b]\n---\n# x\n');
  assert.deepEqual(plain.props, { type: 'concept', privacy: 'green', classification: 'public', topics: ['a', 'b'] });
  assert.equal(plain.errors, undefined);
});

test('foreign pages: a label Cairn cannot read counts as the strictest, never as absent', () => {
  const profile = { privacy: 'green', classification: 'internal' };
  assert.equal(foreignProps('a.md', parseNote('---\nprivacy: RED\n---\n# A\n'), profile).privacy, 'red');
  assert.equal(foreignProps('a.md', parseNote('---\nprivacy: [red]\n---\n# A\n'), profile).privacy, 'red');
  assert.equal(foreignProps('a.md', parseNote('# A\n'), profile).privacy, 'green');
  assert.equal(foreignProps('a.md', parseNote('---\nclassification: Confidential\n---\n# A\n'), profile).classification, 'confidential');
});

test('export and share gate: red in any spelling stays out; Internal is internal', () => {
  for (const spelling of RED_SPELLINGS) {
    const { props, body } = parseNote(note(spelling));
    assert.equal(classificationGate({ path: 'Knowledge/a.md', props, body }, 'internal'), 'privacy', spelling);
  }
  const { props, body } = parseNote(note('privacy: green').replace('classification: internal', 'classification: Internal'));
  assert.equal(classificationGate({ path: 'Knowledge/a.md', props, body }, 'internal'), 'included');
});

test('MCP reads: no spelling of red reaches brain_get, brain_context, brain_search or brain_ask', async (t) => {
  const root = vault(t);
  RED_SPELLINGS.forEach((spelling, index) => writeFileSync(join(root, 'Knowledge', `Red ${index}.md`), note(spelling)));
  writeFileSync(join(root, 'Knowledge', 'Green.md'), note('privacy: green', 'Open zebra facts.'));
  for (let index = 0; index < RED_SPELLINGS.length; index += 1) {
    assert.throws(() => getBrainNote(root, `Red ${index}`, 'section', 'Details', { mcp: true }), /Note not found/, RED_SPELLINGS[index]);
  }
  assert.match(getBrainNote(root, 'Green', 'section', 'Details', { mcp: true }).text, /Open zebra/);
  assert.deepEqual(brainContext(root, { mcp: true }).recent.map(({ path }) => path), ['Knowledge/Green.md']);
  const search = await callBrainTool(root, 'brain_search', { query: 'zebra' });
  assert.deepEqual(search.results.map(({ path }) => path), ['Knowledge/Green.md']);
  const ask = JSON.stringify(await callBrainTool(root, 'brain_ask', { query: 'zebra diagnosis' }));
  assert.doesNotMatch(ask, /Red \d/);
  assert.doesNotMatch(ask, /diagnosis is kept/);
});

test('index: a list-valued label is stored as one value and does not stop other notes being indexed (M2)', async (t) => {
  const root = vault(t);
  writeFileSync(join(root, 'Knowledge', 'Odd.md'), note('privacy: green\nstatus: [active, draft]\nvisibility: [team]'));
  writeFileSync(join(root, 'Knowledge', 'Listed red.md'), note('privacy: [red]'));
  writeFileSync(join(root, 'Knowledge', 'Plain.md'), note('privacy: green'));
  const first = await searchBrainDetailed(root, 'zebra', { mcp: true });
  assert.equal(first.index.stale, undefined, first.index.reason);
  assert.deepEqual(first.results.map(({ path }) => path).sort(), ['Knowledge/Odd.md', 'Knowledge/Plain.md']);
  writeFileSync(join(root, 'Knowledge', 'Later.md'), note('privacy: green', 'A later zebra.'));
  const second = await searchBrainDetailed(root, 'later zebra', { mcp: true });
  assert.ok(second.results.some(({ path }) => path === 'Knowledge/Later.md'), 'a note written after an odd one is found');
});

test('index: when the refresh fails, a note relabelled red since is not served from the stale index (M2)', async (t) => {
  const root = vault(t);
  writeFileSync(join(root, 'Knowledge', 'Health.md'), note('privacy: green', 'Zebra checkup.'));
  const before = await searchBrainDetailed(root, 'zebra checkup', { mcp: true });
  assert.deepEqual(before.results.map(({ path }) => path), ['Knowledge/Health.md']);
  writeFileSync(join(root, 'Knowledge', 'Health.md'), note('privacy: Red', 'Zebra checkup, private result.'));
  const sqlite = process.getBuiltinModule?.('node:sqlite');
  if (!sqlite) {
    t.skip('node:sqlite unavailable');
    return;
  }
  // Another connection holds the write lock past the busy timeout: the refresh fails, the old index answers.
  const lock = new sqlite.DatabaseSync(join(root, '_brain', 'cache', 'index.sqlite'));
  lock.exec('BEGIN IMMEDIATE');
  let after;
  try {
    after = await searchBrainDetailed(root, 'zebra checkup', { mcp: true });
  } finally {
    lock.exec('ROLLBACK');
    lock.close();
  }
  assert.equal(after.index.stale, true, 'the refresh failed');
  assert.deepEqual(after.results, [], 'a stale index serves nothing that is red now');
});
