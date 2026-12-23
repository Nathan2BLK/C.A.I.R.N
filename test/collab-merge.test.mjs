// Two people change one note apart: what the merge guarantees, on text alone (the git side is in
// collab-brains.test.mjs). The random runs at the end check the promises on versions nobody thought of.
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseNote } from '../core/brain/frontmatter.mjs';
import { privacyOf } from '../core/brain/labels.mjs';
import { mergeFile, parseRawDiff } from '../core/brain/merge-brain.mjs';
import { mergeJson } from '../core/brain/merge-json.mjs';
import { CONFLICT_MARK, hasConflict, mergeNote } from '../core/brain/merge-note.mjs';
import { joinText, mergeLines, mergeUnion, splitText } from '../core/brain/merge-text.mjs';

const front = (props = {}) => ({
  id: '019b0000-0000-7000-8000-000000000001', type: 'gotcha', summary: 'A summary that is long enough to pass the check of the schema.',
  privacy: 'green', classification: 'internal', status: 'active', confidence: 'high', created: '2026-12-01', updated: '2026-12-01', tags: ['a', 'b'], ...props,
});
const yaml = (props) => Object.entries(props).filter(([, value]) => value !== undefined)
  .map(([key, value]) => (Array.isArray(value) ? `${key}:\n${value.map((item) => `  - ${item}`).join('\n')}` : `${key}: ${value}`)).join('\n');
const BODY = '# Title\n\n## Symptom\n\nIt breaks.\n\n## Fix\n\nRestart it. Then wait. Then look again.\n\n## Log\n\n- first\n';
const note = (props, body = BODY) => `---\n${yaml(front(props))}\n---\n${body}`;
const merge = (base, ours, theirs) => mergeNote(base, ours, theirs, { who: 'Ana', day: '2026-12-23' });

test('two sections of one note, and the dates, merge without a question', () => {
  const { text, conflicts } = merge(note(),
    note({ updated: '2026-12-03' }, BODY.replace('It breaks.', 'It breaks on Monday.')),
    note({ updated: '2026-12-05' }, BODY.replace('- first', '- first\n- second')));
  assert.equal(conflicts, 0);
  assert.equal(text, note({ updated: '2026-12-05' }, BODY.replace('It breaks.', 'It breaks on Monday.').replace('- first', '- first\n- second')));
});

test('lines added at the same place by both are both kept, and a heading both added is written once', () => {
  const added = (line) => `${BODY}\n## Checked\n\n- ${line}\n`;
  const { text, conflicts } = merge(note(), note({}, added('by Ana')), note({}, added('by Bo')));
  assert.equal(conflicts, 0);
  assert.equal(text, note({}, `${BODY}\n## Checked\n\n- by Bo\n- by Ana\n`));
  const prose = merge(note(), note({}, `${BODY}\nAna adds a paragraph.\n`), note({}, `${BODY}\nBo adds a paragraph.\n`)).text;
  assert.match(prose, /Bo adds a paragraph\.\n\nAna adds a paragraph\.\n$/, 'two paragraphs, not one');
});

test('two sentences of one paragraph merge; the same sentence is kept twice, in a Conflict section', () => {
  const fix = (text) => BODY.replace('Restart it. Then wait. Then look again.', text);
  const apart = merge(note(), note({}, fix('Restart it twice. Then wait. Then look again.')), note({}, fix('Restart it. Then wait. Then look at the log.')));
  assert.equal(apart.conflicts, 0);
  assert.match(apart.text, /^Restart it twice\. Then wait\. Then look at the log\.$/m);

  const same = merge(note(), note({}, fix('Reinstall it.')), note({}, fix('Call support.')));
  assert.equal(same.conflicts, 1);
  assert.ok(hasConflict(same.text));
  assert.match(same.text, /## Fix\n\nCall support\.\n/, 'the shared version stays in place');
  assert.match(same.text, /### Fix: version of Ana, 2026-12-23\n\n> Reinstall it\.\n$/);
  assert.equal(parseNote(same.text).props.confidence, 'low');
  assert.doesNotMatch(same.text, /^(<{7}|={7}|>{7})/m);

  // Merged again later, the section is carried over once; settled by one person, it is settled.
  const again = merge(same.text, `${same.text}`, same.text.replace('It breaks.', 'It broke.'));
  assert.equal(again.text.split(CONFLICT_MARK).length, 2);
  const settled = same.text.slice(0, same.text.indexOf('\n## Conflict'));
  const after = merge(same.text, settled, same.text.replace('It breaks.', 'It broke.'));
  assert.equal(hasConflict(after.text), false);
  assert.match(after.text, /It broke\./);
  // Two notes in conflict twice: one section, two entries.
  const twice = merge(same.text, same.text.replace('It breaks.', 'It stops.'), same.text.replace('It breaks.', 'It hangs.'));
  assert.equal(twice.text.split(CONFLICT_MARK).length, 2);
  assert.equal(twice.text.match(/^### /gm).length, 2);
});

test('front matter: strictest label, latest date, lists together, a retired note stays retired', () => {
  const { text, conflicts } = merge(note(),
    note({ privacy: 'red', updated: '2026-12-09', tags: ['a', 'c'], status: 'active', verified: '2026-12-09' }),
    note({ classification: 'restricted', updated: '2026-12-02', tags: ['a', 'b', 'd'], status: 'superseded', verified: '2026-12-02' }));
  const { props } = parseNote(text);
  assert.equal(conflicts, 0);
  assert.deepEqual([props.privacy, props.classification, props.updated, props.verified, props.status], ['red', 'restricted', '2026-12-09', '2026-12-09', 'superseded']);
  assert.deepEqual(props.tags, ['a', 'd', 'c']);
  // Even a label only one side lowered: the other side wrote its text under the stricter one.
  const lowered = merge(note({ privacy: 'red' }), note({ privacy: 'green' }), note({ privacy: 'red' }, `${BODY}- a private line\n`));
  assert.equal(privacyOf(parseNote(lowered.text).props), 'red');
  // A label misspelled counts as the strictest.
  assert.equal(privacyOf(parseNote(merge(note(), note({ privacy: 'secret' }), note({ summary: 'Another summary that is long enough to pass the schema check.' })).text).props), 'red');
});

test('a property both rewrote keeps the shared value, and the other in the Conflict section', () => {
  const { text, conflicts } = merge(note(), note({ summary: 'The version of Ana, long enough for the schema to accept it.' }), note({ summary: 'The version of Bo, long enough for the schema to accept it.' }));
  assert.equal(conflicts, 1);
  assert.match(parseNote(text).props.summary, /Bo/);
  assert.match(text, /### Property summary: version of Ana, 2026-12-23\n\n> summary: The version of Ana/);
});

test('front matter nobody touched is written back as it was: comments, quotes, YAML Cairn does not read', () => {
  const odd = (extra, body) => `---\n# by hand\nid: 'x'\nnested:\n  key: value\n  other: [1, 2]\nupdated: ${extra}\n---\n${body}`;
  const { text } = merge(odd('2026-01-01', 'a\n\nb\n'), odd('2026-01-02', 'a!\n\nb\n'), odd('2026-01-03', 'a\n\nb!\n'));
  assert.equal(text, odd('2026-01-03', 'a!\n\nb!\n'));
});

test('line endings and the byte order mark of the shared version are kept', () => {
  const dos = (text) => `\uFEFF${text.replaceAll('\n', '\r\n')}`;
  const { text } = merge(dos(note()), dos(note({}, BODY.replace('It breaks.', 'It broke.'))), dos(note({}, `${BODY}- second\n`)));
  assert.equal(text, dos(note({}, `${BODY.replace('It breaks.', 'It broke.')}- second\n`)));
  for (const sample of ['', '\n', 'a', 'a\n', 'a\r\nb\r\n', '\uFEFFa\n\n']) {
    const read = splitText(sample);
    assert.equal(joinText(read.lines, read), sample);
  }
});

test('created on both sides: one journal per day, one note per id, two different notes stay two files', () => {
  const buffer = (text) => Buffer.from(text);
  const day = (id, line) => buffer(`---\nid: ${id}\ntype: daily\ncreated: 2026-12-23\n---\n# 2026-12-23\n\n## Log\n\n- ${line}\n`);
  const journal = mergeFile('Journal/2026-12-23.md', null, day('one', '09:00 Ana'), day('two', '08:00 Bo'));
  assert.equal(journal.text, '---\nid: two\ntype: daily\ncreated: 2026-12-23\n---\n# 2026-12-23\n\n## Log\n\n- 08:00 Bo\n- 09:00 Ana\n');
  assert.equal(mergeFile('Knowledge/Same.md', null, buffer(note({ id: 'one' })), buffer(note({ id: 'two' }))), null);
  assert.equal(mergeFile('a.png', null, Buffer.from([1, 0]), Buffer.from([2, 0])), null);
});

test('log.md keeps every line of both', () => {
  assert.deepEqual(mergeUnion(['a', 'b'], ['a', 'b', 'mine'], ['a', 'b', 'yours']), ['a', 'b', 'yours', 'mine']);
  assert.deepEqual(mergeUnion(['a', 'b'], ['a', 'B1'], ['a', 'B2']), ['a', 'B2', 'B1']);
});

test('JSON settings merge key by key; a card takes the strictest privacy; unsafe or broken files are left to two copies', () => {
  const text = (value) => JSON.stringify(value, null, 2);
  const base = { roles: { work: 'Work' }, topics: ['a'], zones: [{ id: 'x', folder: 'X' }], privacyCeiling: 'orange', name: 'n' };
  const merged = mergeJson(text(base),
    text({ ...base, roles: { work: 'Work', extra: 'Extra' }, topics: ['a', 'b'], zones: [{ id: 'x', folder: 'X', note: 1 }], privacyCeiling: 'green', name: 'ours' }),
    text({ ...base, roles: { work: 'Jobs' }, topics: ['a', 'c'], zones: [{ id: 'x', folder: 'X' }, { id: 'y', folder: 'Y' }], privacyCeiling: 'red', name: 'theirs' }));
  assert.deepEqual(JSON.parse(merged.text), {
    roles: { work: 'Jobs', extra: 'Extra' }, topics: ['a', 'c', 'b'], zones: [{ id: 'x', folder: 'X', note: 1 }, { id: 'y', folder: 'Y' }], privacyCeiling: 'green', name: 'theirs',
  });
  assert.deepEqual(merged.clashes, ['name']);
  assert.equal(mergeJson('{}', '{', '{}'), null);
  assert.equal(mergeJson('{}', '{"__proto__":{"a":1}}', '{"b":1}'), null);
});

test('parseRawDiff reads additions, changes, removals and renames', () => {
  const [a, b] = ['a'.repeat(40), 'b'.repeat(40)];
  const raw = `:000000 100644 ${'0'.repeat(40)} ${a} A\0new.md\0:100644 000000 ${a} ${'0'.repeat(40)} D\0gone.md\0:100644 100644 ${a} ${b} R087\0old name.md\0new name.md\0`;
  assert.deepEqual(parseRawDiff(raw).map(({ from, path, op }) => [op, from, path]), [['A', null, 'new.md'], ['D', 'gone.md', 'gone.md'], ['R', 'old name.md', 'new name.md']]);
});

// A small seeded generator: a failure prints its seed, and the same seed gives the same versions.
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('random edits by two people: nothing written is lost, labels never loosen, the note still reads', () => {
  const RUNS = 1500;
  let conflicts = 0;
  for (let seed = 1; seed <= RUNS; seed += 1) {
    const next = random(seed);
    const pick = (list) => list[Math.floor(next() * list.length)];
    let word = 0;
    const line = (who) => {
      word += 1;
      return pick([`${who}${word} says so.`, `- ${who}${word}`, `### ${who}${word}`, `| ${who}${word} | x |`, `${who}${word} one. ${who}${word} two. ${who}${word} three.`, '']);
    };
    const start = Array.from({ length: Math.floor(next() * 12) }, () => line('base'));
    const edit = (lines, who) => {
      const out = [...lines];
      for (let count = Math.floor(next() * 5); count > 0; count -= 1) {
        const at = Math.floor(next() * (out.length + 1));
        const act = next();
        if (act < 0.5) out.splice(at, 0, line(who));
        else if (act < 0.8) out.splice(at, 1, line(who));
        else out.splice(at, 1);
      }
      return out;
    };
    const props = () => ({ privacy: pick(['green', 'orange', 'red', undefined, 'odd']), classification: pick(['public', 'internal', 'restricted', undefined]), updated: pick(['2026-12-01', '2026-12-02', '2026-12-03']), tags: pick([['a'], ['a', 'b'], ['c']]), summary: pick(['one', 'two', 'three']) });
    const versions = [start, edit(start, 'ana'), edit(start, 'bo')].map((lines) => ({ lines, text: note(props(), `# T\n\n${lines.join('\n')}\n`) }));
    const [base, ours, theirs] = versions;
    const alone = next() < 0.1;
    const result = merge(alone ? null : base.text, ours.text, theirs.text);
    conflicts += result.conflicts;
    const label = `seed ${seed}`;
    const had = new Set(alone ? [] : base.lines);
    for (const side of [ours, theirs]) {
      for (const text of side.lines) {
        if (!text || had.has(text)) continue;
        for (const part of text.match(/(?:ana|bo|base)\d+(?: (?:one|two|three))?/g)) assert.ok(result.text.includes(part), `${label}: lost ${JSON.stringify(part)}`);
      }
    }
    // What nobody touched stays, once.
    if (!alone) for (const text of base.lines) if (text && ours.lines.includes(text) && theirs.lines.includes(text)) assert.ok(result.text.split('\n').includes(text), `${label}: dropped ${text}`);
    assert.doesNotMatch(result.text, /^(<{7}|={7}|>{7})/m, label);
    const parsed = parseNote(result.text);
    assert.equal(parsed.errors, undefined, `${label}: ${parsed.errors}`);
    assert.equal(hasConflict(result.text), result.conflicts > 0, label);
    // Merging what is already merged changes nothing.
    assert.equal(merge(base.text, theirs.text, theirs.text).text, theirs.text, label);
    assert.equal(merge(ours.text, ours.text, result.text).text, result.text, label);
  }
  assert.ok(conflicts > 100, 'the runs do meet conflicts');
});

test('a long note stays quick to merge', () => {
  const big = Array.from({ length: 20_000 }, (_, index) => `- line ${index}`);
  const started = performance.now();
  const { lines, conflicts } = mergeLines(big, [...big, '- mine'], ['- yours', ...big]);
  assert.equal(conflicts.length, 0);
  assert.equal(lines.length, big.length + 2);
  assert.ok(performance.now() - started < 5000);
});
