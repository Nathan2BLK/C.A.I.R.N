import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { doubtLine, doubtsOnAnswer, findOpenClaims, openClaims } from '../core/brain/doubts.mjs';
import { gardenBrain, gardenSettings, UNUSED_MIN_QUESTIONS } from '../core/brain/garden.mjs';
import { buildContextPack } from '../core/brain/pack.mjs';
import { noteUse, recordRetrieval, sourceSizes, useKey } from '../core/brain/retrieval-usage.mjs';
import { estimateTokens } from '../core/brain/text.mjs';
import { callBrainTool } from '../core/mcp/tools.mjs';

const NOW = new Date('2026-12-23T12:00:00Z');
let counter = 0;
const id = () => `0190a1b2-c3d4-7e5f-8a9b-${String((counter += 1)).padStart(12, '0')}`;

function note(vault, path, props, body = '') {
  const file = join(vault, path);
  mkdirSync(join(file, '..'), { recursive: true });
  const all = { id: id(), type: 'reference', summary: 'A note of the doubts fixture, long enough for the checks.', owner: 'o', origin: 't', visibility: 'personal', classification: 'internal', privacy: 'orange', ...props };
  const lines = Object.entries(all).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}: ${value}`);
  writeFileSync(file, `---\n${lines.join('\n')}\n---\n# ${path.split('/').at(-1).replace(/\.md$/, '')}\n\n${body}\n`);
  return all.id;
}

function fixture(t, config = {}) {
  const vault = mkdtempSync(join(tmpdir(), 'cairn-doubts-'));
  t.after(() => rmSync(vault, { recursive: true, force: true }));
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({ schema_version: 2, vault_id: 't', owner: 'o', ...config }));
  note(vault, 'Systems/Billing export.md', { created: '2026-12-01', summary: 'How the billing export turns invoices into the monthly ledger file.' },
    'The export runs every night.\n\nPending: the currency converter for the billing export and the ledger.');
  note(vault, 'Systems/Currency converter.md', { created: '2026-12-14', summary: 'The currency converter of the billing export: rates, rounding and the ledger columns it fills.' },
    'The converter reads the rates once a day and fills the ledger.');
  note(vault, 'Systems/Holiday calendar.md', { created: '2026-12-15', summary: 'Which public holidays the planning screen leaves out, by country.' }, 'Holidays come from a list.');
  return vault;
}

const of = (report, rule) => report.findings.filter((item) => item.rule === rule);

test('open claims: states that end are found in both languages, rules and facts are not', () => {
  for (const text of [
    'The reader is not merged yet.', '- Pending: the reader.', 'Still open: the reader.', 'Wiring into install is pending.', 'Waiting for the owner.',
    'Le lecteur n’est pas encore fusionné.', 'La décision est en attente.', '- Open: the transcript reader.', 'Kiro isolation: in a branch, not merged on 2026-12-17.',
  ]) assert.equal(openClaims(text).length, 1, text);
  for (const text of [
    'Unsigned commits are not merged.', 'The job does not run on drafts.', 'Files under docs are not shipped, so no line is needed.', 'Open the app.',
    'The button stays busy while the promise is pending, failure included.', 'It was merged on Monday.', '```\nnot merged yet\n```',
  ]) assert.deepEqual(openClaims(text), [], text);
});

test('garden: an old "not done yet" with a newer note on the subject is out of date, and a check clears it', (t) => {
  const vault = fixture(t);
  const [found, ...rest] = of(gardenBrain(vault, { now: NOW }), 'out-of-date');
  assert.equal(rest.length, 0);
  assert.equal(found.path, 'Systems/Billing export.md');
  assert.equal(found.newer.path, 'Systems/Currency converter.md');
  assert.match(found.why, /Pending: the currency converter/);
  assert.equal(found.severity, 'warn');
  const file = join(vault, 'Systems/Billing export.md');
  writeFileSync(file, readFileSync(file, 'utf8').replace('created: 2026-12-01', 'created: 2026-12-01\nverified: 2026-12-22'));
  assert.equal(of(gardenBrain(vault, { now: NOW }), 'out-of-date').length, 0);
});

test('garden: alone it is only listed as old, a recent one is left alone, and the delay is a setting', (t) => {
  const vault = fixture(t);
  note(vault, 'Systems/Search page.md', { created: '2026-12-02' }, 'Still open: whether synonyms belong in the glossary panel.');
  note(vault, 'Systems/New idea.md', { created: '2026-12-22' }, 'Not decided yet.');
  const report = gardenBrain(vault, { now: NOW });
  assert.deepEqual(of(report, 'open-claim').map((item) => [item.path, item.severity]), [['Systems/Search page.md', 'info']]);
  assert.equal(gardenSettings({ openDays: null }).openDays, null);
  assert.equal(gardenSettings({ openDays: 0 }).problems.length, 1);
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({ schema_version: 2, vault_id: 't', owner: 'o', garden: { openDays: null } }));
  assert.equal(of(gardenBrain(vault, { now: NOW }), 'out-of-date').length, 0);
});

test('a pull request a note waits for, said merged in a newer note, settles it; a release record is never doubted', (t) => {
  const vault = fixture(t);
  note(vault, 'Decisions/Order.md', { type: 'decision', created: '2026-12-03' }, 'Three fixes were still open (PRs 117, 118).');
  note(vault, 'Decisions/Later.md', { type: 'decision', created: '2026-12-16' }, 'PR #118 merged in the evening.');
  note(vault, 'Releases/1.0.md', { created: '2026-12-03', kind: 'release' }, 'Pending: the currency converter for the billing export and the ledger.');
  const paths = of(gardenBrain(vault, { now: NOW }), 'out-of-date').map((item) => [item.path, item.newer.by]);
  assert.deepEqual(paths, [['Decisions/Order.md', 'pull-request'], ['Systems/Billing export.md', 'subject']]);
});

test('garden: a note said replaced by a newer one but still current is named', (t) => {
  const vault = fixture(t);
  note(vault, 'Decisions/Use Redis.md', { type: 'decision', created: '2026-12-03' });
  note(vault, 'Decisions/Use Postgres.md', { type: 'decision', created: '2026-12-16', supersedes: '"[[Use Redis]]"' });
  const [found] = of(gardenBrain(vault, { now: NOW }), 'replaced-current');
  assert.equal(found.path, 'Decisions/Use Redis.md');
  assert.match(found.command, /status=superseded superseded_by="\[\[Use Postgres\]\]"/);
});

test('garden: a link inside a table is a link, and folder index notes are not near-duplicates', (t) => {
  const vault = fixture(t);
  note(vault, 'Maps/Table.md', { type: 'topic' }, '| Note |\n|---|\n| [[Systems/Currency converter\\|the converter]] |');
  for (const zone of ['Alpha', 'Beta']) note(vault, `${zone}/${zone}.md`, { type: 'topic', summary: `Index of the ${zone} zone, saying what belongs here, what does not and how to write it well.` });
  const report = gardenBrain(vault, { now: NOW });
  assert.equal(of(report, 'broken-link').length, 0);
  assert.equal(of(report, 'similar-notes').length, 0);
});

test('an answer marks the passage that may be out of date, inside its budget, for the CLI and over MCP', async (t) => {
  const vault = fixture(t);
  const { pack } = await buildContextPack(vault, 'billing export pending currency converter', { budget: 800, now: NOW });
  const hit = pack.results.find((result) => result.path === 'Systems/Billing export.md');
  assert.match(hit.doubt, /^May be out of date: "Pending: the currency converter/);
  assert.match(hit.doubt, /Systems\/Currency converter\.md is newer \(2026-12-14\)/);
  assert.ok(estimateTokens(JSON.stringify(pack)) <= 800);
  assert.equal(pack.results.find((result) => result.path === 'Systems/Currency converter.md').doubt, undefined);
  const answer = await callBrainTool(vault, 'brain_get', { note: 'Billing export', mode: 'section', section: 'Billing export' });
  assert.match(answer.doubt, /Currency converter/);
  for (const budget of [200, 260, 320, 400]) {
    const small = (await buildContextPack(vault, 'billing export pending currency converter', { budget })).pack;
    assert.ok(estimateTokens(JSON.stringify(small)) <= budget, `budget ${budget}`);
  }
});

test('a private or confidential newer note is never named to a reader who may not see it', (t) => {
  const vault = fixture(t);
  const file = join(vault, 'Systems/Currency converter.md');
  const texts = new Map([['Systems/Billing export.md', 'Pending: the currency converter for the billing export and the ledger.']]);
  writeFileSync(file, readFileSync(file, 'utf8').replace('privacy: orange', 'privacy: red'));
  assert.equal(doubtsOnAnswer(vault, texts, { mcp: true, now: NOW }).size, 0);
  assert.equal(doubtsOnAnswer(vault, texts, { mcp: false, now: NOW }).size, 1);
  writeFileSync(file, readFileSync(file, 'utf8').replace('privacy: red', 'privacy: orange').replace('classification: internal', 'classification: restricted'));
  assert.equal(doubtsOnAnswer(vault, texts, { mcp: true, audience: 'internal', now: NOW }).size, 0);
});

test('a check that fails never breaks the answer', () => {
  assert.equal(doubtsOnAnswer(join(tmpdir(), 'no-such-brain'), new Map([['a.md', 'Not merged yet.']])).size, 0);
});

test('use: the ledger keeps opaque keys, the garden ranks doubts by use and names notes never given', (t) => {
  const vault = fixture(t);
  const ledger = join(vault, 'usage.jsonl');
  const env = { CAIRN_RETRIEVAL_LEDGER: ledger };
  const used = note(vault, 'Systems/Search page.md', { created: '2026-09-02' }, 'Still open: whether synonyms belong in the glossary panel.');
  note(vault, 'Systems/Forgotten.md', { created: '2026-09-02' }, 'Not decided yet, about gardens.');
  const sources = sourceSizes([{ path: 'Systems/Search page.md' }], () => vault);
  assert.deepEqual(sources.keys, [useKey(used)]);
  for (let index = 0; index < UNUSED_MIN_QUESTIONS; index += 1) {
    recordRetrieval({ op: 'ask', surface: 'cli', answer: 10, results: 1, sources }, { env, now: new Date(Date.parse('2026-10-01T10:00:00Z') + index * 3_600_000) });
  }
  const raw = readFileSync(ledger, 'utf8');
  assert.ok(!raw.includes('Search page') && !raw.includes(used), 'the ledger names no note');
  const use = noteUse({ env, now: NOW });
  assert.equal(use.questions, UNUSED_MIN_QUESTIONS);
  const report = gardenBrain(vault, { now: NOW, use });
  assert.deepEqual(of(report, 'open-claim').map((item) => [item.path, item.served ?? 0]), [['Systems/Search page.md', 100], ['Systems/Forgotten.md', 0]]);
  assert.deepEqual(of(report, 'never-used').map((item) => item.path), ['Systems/Forgotten.md']);
  assert.equal(of(gardenBrain(vault, { now: NOW, use: { counts: new Map(), questions: 3, since: '2026-12-20T00:00:00Z' } }), 'never-used').length, 0, 'too few questions to tell');
});

test('findOpenClaims and doubtLine stay short', () => {
  const long = `Not merged yet: ${'word '.repeat(80)}`;
  const notes = [{ path: 'a.md', props: { created: '2026-12-01' }, body: long, type: 'reference', title: 'a', summary: '', retired: false }];
  const [doubt] = findOpenClaims(notes, { now: NOW });
  assert.ok(doubt.quote.length <= 200);
  assert.ok(doubtLine({ ...doubt, newer: { path: 'b.md', date: '2026-12-20' } }).length < 230);
});
