// The Waymark Brain screens: cairns, strata, waymarks and the empty (no brain yet) answer of /api/brain/brains.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHub } from '../core/hub/server.mjs';
import {
  brainsModel, cairnPaths, cardIssue, cairnStones, characterModel, humanName, repoLabel, routeExamples, strataModel, strataSummary, STRATA_SERIES, timelineModel,
} from '../hub/ui/lib/model-brain.mjs';

const mock = (name) => JSON.parse(readFileSync(new URL(`../hub/ui/mock/${name}`, import.meta.url), 'utf8'));

test('cairnStones grows with the notes, 1 to 6, and 0 when unknown', () => {
  assert.equal(cairnStones(null), 0);
  assert.equal(cairnStones(0), 1);
  assert.ok(cairnStones(10) < cairnStones(1000));
  assert.equal(cairnStones(10_000_000), 6);
});

test('cairnPaths draws the same stones for the same id, one per stone, the top marked', () => {
  const a = cairnPaths('life', 4);
  assert.equal(a.length, 4);
  assert.deepEqual(a, cairnPaths('life', 4), 'seeded: stable between renders');
  assert.notDeepEqual(a, cairnPaths('team-docs', 4));
  assert.deepEqual(a.map((p) => p.top), [false, false, false, true]);
  for (const p of a) { assert.match(p.d, /^M[\d. C-]+Z$/, 'a rounded outline: curves only, no corners'); assert.ok(p.face && p.edge); }
});

test('humanName and repoLabel: the human name first, owner/name for a GitHub remote', () => {
  assert.equal(humanName('team-docs'), 'Team docs');
  assert.equal(humanName('Life admin'), 'Life admin');
  assert.deepEqual(repoLabel('https://github.com/example/life-brain.git'), { host: 'github.com', path: 'example/life-brain', github: true });
  assert.deepEqual(repoLabel('git@gitlab.com:team/brain.git'), { host: 'gitlab.com', path: 'team/brain', github: false });
  assert.equal(repoLabel('C:/Users/alex/brain'), null);
});

test('strataModel: one band per zone, else per note type; small bands fold into Other; series never a status', () => {
  const m = brainsModel(mock('brain-brains.json'));
  const life = m.brains.find((b) => b.id === 'life');
  const s = strataModel(life);
  assert.equal(s.source, 'zones');
  assert.equal(s.total, life.zones.reduce((a, z) => a + (z.files || 0), 0));
  // Every drawn band takes the next series colour (1..8); only the folded "Other" band is the neutral series 0.
  assert.ok(s.bands.every((b, i) => (b.other ? b.series === 0 : b.series === (i % STRATA_SERIES) + 1)));
  const own = m.brains.find((b) => b.own);
  assert.equal(strataModel(own).bands.length, 0, 'no zones and no counts: nothing invented');
  const typed = strataModel(own, { concept: 50, gotcha: 40, daily: 1, decision: 9, source: 1 });
  assert.equal(typed.source, 'types');
  assert.equal(typed.bands[0].label, 'Concept');
  assert.ok(typed.bands.some((b) => b.other && b.count === 2));
});

const zonesCard = (counts) => ({ zones: counts.map((files, i) => ({ folder: `Z${i}`, title: `Zone ${i}`, privacy: 'green', files })) });

test('strataModel: the card\'s zones are counted, not the drawn bands (12 zones, some folded into Other, one empty)', () => {
  // 12 zones: 6 big ones, 5 tiny ones (under 3 % of the notes together or apart) and one without notes.
  const s = strataModel(zonesCard([300, 250, 200, 150, 100, 90, 3, 2, 2, 1, 1, 0]));
  assert.equal(s.source, 'zones');
  assert.equal(s.count, 12, 'the real number of zones on the card');
  assert.equal(s.bands.length, 7, '6 zones + "Other" are drawn: this is what the label used to print as the zone count');
  assert.equal(s.grouped, 5);
  assert.deepEqual(s.groupedLabels, ['Zone 6', 'Zone 7', 'Zone 8', 'Zone 9', 'Zone 10']);
  assert.equal(s.empty, 1, 'a zone without notes has no band: it is counted, not silently dropped');
  const other = s.bands.find((b) => b.other);
  assert.equal(other.count, 9);
  assert.equal(other.series, 0);
  assert.equal(s.bands.reduce((a, b) => a + b.count, 0), s.total, 'no note is lost by the folding');
  // A card with 8 zones, 4 of them small: 4 bands + Other drawn, still 8 zones.
  const pack = strataModel(zonesCard([400, 300, 200, 90, 4, 3, 2, 1]));
  assert.equal(pack.count, 8);
  assert.equal(pack.bands.length, 5);
  assert.equal(pack.grouped, 4);
});

test('strataModel: bands get distinct colours from an 8-step palette, "Other" the neutral one, never a status colour', () => {
  assert.ok(STRATA_SERIES >= 8);
  const s = strataModel(zonesCard(Array.from({ length: 10 }, (_, i) => 200 - i * 10)));
  assert.equal(s.bands.length, 10);
  assert.deepEqual(s.bands.slice(0, 8).map((b) => b.series), [1, 2, 3, 4, 5, 6, 7, 8], 'eight bands, eight colours');
  assert.deepEqual(s.bands.slice(8).map((b) => b.series), [1, 2], 'past the palette it starts again, never the neutral one');
  assert.ok(s.bands.every((b, i) => i === 0 || b.series !== s.bands[i - 1].series), 'two neighbours never share a colour');
  assert.ok(s.bands.every((b) => b.series >= 1 && b.series <= STRATA_SERIES));
  const withOther = strataModel(zonesCard([300, 250, 200, 150, 100, 90, 80, 70, 60, 3, 2, 1]));
  const last = withOther.bands[withOther.bands.length - 1];
  assert.ok(last.other && last.series === 0);
  assert.equal(withOther.bands.filter((b) => b.series === 0).length, 1, 'the neutral colour is for "Other" only');
});

test('strataModel: the palette exists in the design tokens and the CSS, in both themes, and is not a status colour', () => {
  const css = (f) => readFileSync(new URL(`../hub/ui/styles/${f}`, import.meta.url), 'utf8');
  const tokens = css('tokens.css');
  const band = css('screens/brain.css');
  for (let n = 1; n <= STRATA_SERIES; n++) {
    const declared = tokens.match(new RegExp(`^\\s+--series-${n}:`, 'gm')).length;
    assert.ok(n <= 4 ? declared >= 2 : declared === 2, `--series-${n} is declared in the dark and in the light theme`);
    assert.match(band, new RegExp(`\\.strata-band\\.series-${n} \\{ fill: var\\(--series-${n}\\); \\}`), `strata band ${n} is coloured`);
    assert.match(band, new RegExp(`\\.strata-layer\\.series-${n} \\.strata-fill`), `strata layer ${n} is coloured`);
  }
  for (const line of tokens.split('\n').filter((l) => /^\s+--series-\d:/.test(l))) {
    assert.doesNotMatch(line, /--(ok|warn|error|attention)|p-(jade|amber|rose|blaze)/, `a series is never a status colour: ${line.trim()}`);
  }
});

test('strataSummary: the label counts the zones on the card and says what was grouped; the bar\'s name lists every band', () => {
  const s = strataModel(zonesCard([300, 250, 200, 150, 100, 90, 3, 2, 2, 1, 1, 0]));
  const sum = strataSummary(s);
  assert.equal(sum.text, '12 zones');
  assert.equal(sum.note, '5 small zones grouped as Other; 1 empty zone not drawn');
  assert.match(sum.aria, /^12 zones\. Zone 0 300 notes, Zone 1 250 notes/);
  assert.match(sum.aria, /Other 9 notes\. 5 small zones grouped as Other/);
  // Nothing folded: no note, so no tooltip; a single zone is singular.
  assert.equal(strataSummary(strataModel(zonesCard([5, 4]))).note, null);
  assert.equal(strataSummary(strataModel(zonesCard([5]))).text, '1 zone');
  // Note types and folders keep their wording, with the real count.
  const typed = strataSummary(strataModel({}, { concept: 50, gotcha: 40, daily: 1, decision: 9, source: 1, a: 20, b: 30 }));
  assert.equal(typed.text, '7 note types');
  assert.match(typed.note, /small note types grouped as Other/);
  const folders = strataSummary(strataModel({ folders: [{ folder: 'Platform', files: 9 }, { folder: 'Docs', files: 3 }] }));
  assert.equal(folders.text, '2 folders, no zones on its card');
  assert.equal(strataSummary(strataModel({})), null, 'no band: the screen says "No zones described"');
});
test('characterModel: notes, backup waymark, health waymark and where it is kept, from the sample brains', () => {
  const m = brainsModel(mock('brain-brains.json'));
  const by = Object.fromEntries(m.brains.map((b) => [b.id, characterModel(b)]));
  assert.equal(by.own.sync.kind, 'check');
  assert.equal(by.own.sync.word, '3 not saved');
  assert.equal(by.life.sync.kind, 'ok');
  assert.deepEqual(by.life.kept, { kind: 'github', label: 'example/life-brain', host: 'github.com' });
  assert.equal(by['team-docs'].sync.word, 'To pull');
  assert.equal(by['data-pod'].health.kind, 'problem');
  assert.equal(by['data-pod'].stones, 0);
  assert.ok(by['data-pod'].health.detail, 'the reason and the fix stay one hover away');
  assert.equal(by.own.privacy.word, 'Personal'); // B1: words that say what it means, not policy colours
});

test('a card that needs a fix says which problem and the exact fix, in the row, the detail page and the hover', () => {
  const sample = mock('brain-brains.json');
  const problem = 'privacyCeiling "restricted" is not green, orange or red. "restricted" is a note classification, not a privacy level. The most private level is red. Set it to green, orange or red (for "restricted": red); until then orange is used.';
  const life = (sample.data || sample).brains.find((b) => b.id === 'life');
  life.cardProblems = [problem, 'scope must be a sentence'];
  life.cardFix = 'edit _brain/card.json in the brain, then run cairn brain card sync';
  const b = brainsModel(sample).brains.find((x) => x.id === 'life');
  const health = characterModel(b).health;
  assert.equal(health.kind, 'check');
  assert.equal(health.word, 'Card needs a fix');
  assert.equal(health.reason, 'privacyCeiling "restricted" is not green, orange or red. (and 1 more)', 'the row shows the first sentence of the first problem');
  assert.ok(health.detail.includes('"restricted" is a note classification, not a privacy level'));
  assert.ok(health.detail.includes('The most private level is red.'));
  assert.ok(health.detail.endsWith('scope must be a sentence. Fix: edit _brain/card.json in the brain, then run cairn brain card sync.'));
  const issue = cardIssue(b);
  assert.deepEqual(issue.problems, [problem, 'scope must be a sentence.']);
  assert.equal(issue.text, health.detail, 'the detail page row says the same as the hover');
  // Without a server fix the model still says where to look; without problems there is no issue.
  assert.match(cardIssue({ cardProblems: ['x'] }).text, /Fix: edit _brain\/card\.json in the brain\.$/);
  assert.equal(cardIssue({ cardProblems: [] }), null);
  assert.equal(characterModel(brainsModel(mock('brain-brains.json')).brains.find((x) => x.id === 'life')).health.reason, undefined, 'a healthy brain has no reason line');
});

test('routeExamples: at most four questions, from the brains’ topics first', () => {
  const m = brainsModel(mock('brain-brains.json'));
  const ex = routeExamples(m.brains);
  assert.ok(ex.length <= 4 && ex.length >= 3);
  assert.match(ex[0], /administration/i);
});

test('GET /api/brain/brains without a brain answers an empty list (200), so the screen invites instead of erroring', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-brains-empty-'));
  const hub = createHub({ home: join(root, 'home'), vault: null, roots: {}, uiDir: join(root, 'ui'), ledgerPath: join(root, 'ledger.jsonl') });
  const { port } = await hub.listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/brain/brains`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.data.brains, []);
    assert.equal(body.data.connected, false);
    assert.equal(brainsModel(body).connected, false);
    assert.equal(brainsModel(mock('firstrun/brain-brains.json')).connected, false, 'the first-run sample matches');
    assert.equal(brainsModel(mock('brain-brains.json')).connected, true);
  } finally {
    await hub.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('brainAddProblem (B3): a failed clone is one plain line, git\'s own words kept for Details', async () => {
  const { brainAddProblem } = await import('../hub/ui/lib/model-brain.mjs');
  const auth = brainAddProblem({ code: 'repo_auth', message: 'Reading https://github.com/ex/nope failed (fatal: could not read Username for \'https://github.com\': terminal prompts disabled).' }, 'ex/nope');
  assert.equal(auth.kind, 'auth'); assert.match(auth.title, /ex\/nope/); assert.ok(auth.help && auth.help.cmd); assert.match(auth.raw, /could not read Username/);
  assert.doesNotMatch(auth.body, /fatal|Username/, 'the plain line hides git output');
  assert.equal(brainAddProblem({ code: 'repo_network', message: 'Could not resolve host: github.com' }).kind, 'network');
  assert.equal(brainAddProblem({ message: 'Refused: remote: Repository not found.' }, 'https://github.com/a/b.git').title, 'Cairn cannot find a/b');
  assert.equal(brainAddProblem({ code: 'ref_missing', message: 'Refused: x has no branch or tag named dev.' }).kind, 'ref');
  assert.equal(brainAddProblem({ message: 'Something else' }).raw, null);
});

test('timelineModel: newest first, grouped by month, a kind filter, hidden notes counted', () => {
  const env = mock('brain-timeline.json');
  const t = timelineModel(env);
  assert.equal(t.total, 7);
  assert.deepEqual(t.counts, { all: 7, decision: 4, release: 2, milestone: 1 });
  assert.equal(t.groups[0].label, 'December 2026');
  assert.equal(t.groups[0].items[0].title, 'Cairn 0.9');
  assert.equal(t.hidden, 2);
  assert.equal(t.undated, 1);
  const decisions = timelineModel(env, { kind: 'decision' });
  assert.ok(decisions.groups.every((g) => g.items.every((e) => e.kind === 'decision')));
  const retired = decisions.groups.flatMap((g) => g.items).find((e) => e.retired);
  assert.equal(retired.replacedBy, 'Shared index with brain filters');
  assert.equal(retired.mark, 'pending');
  assert.deepEqual(timelineModel({ data: { entries: [] } }).empty, true);
  assert.deepEqual(timelineModel(null).groups, []);
});
