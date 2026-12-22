// The Feedback screen: what leaves the computer is cleaned first, and nothing is sent by Cairn itself.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ROUTES } from '../hub/ui/lib/router.mjs';
import {
  FEEDBACK_KINDS, URL_LIMIT, scrubText, normalizeTerms, termProblem, prepareIssue, issueText, issueUrl, issueReadiness, foundSummary,
} from '../hub/ui/lib/feedback.mjs';
import { validateSettings, DEFAULT_SETTINGS, SETTINGS_SCHEMA } from '../core/hub/settings.mjs';

const ui = (path) => readFileSync(new URL(`../hub/ui/${path}`, import.meta.url), 'utf8');
const base = () => ({ ...JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), schema: SETTINGS_SCHEMA, layout: [] });

test('feedback: own words are taken out in any case, with or without spaces, with or without accents', () => {
  const terms = ['Acme Cloud', 'Zoé', 'QX'];
  const out = scrubText('Works at ACME-CLOUD, ticket AcmeCloud-12, met zoe and ZOÉ. QX ok but the QXtable stays.', { terms });
  assert.ok(!/acme/i.test(out.text), out.text);
  assert.ok(!/zo[eé]/i.test(out.text), out.text);
  assert.match(out.text, /QXtable stays/, 'a short word only counts on its own');
  assert.ok(out.found.some((f) => f.id === 'term:Acme Cloud' && f.count === 2));
});

test('feedback: keys, tokens, emails, internal links and addresses, and paths are removed', () => {
  const text = [
    `token: ${'ghp'}_abcdefghijklmnopqrstuvwxyz0123456789`,
    'mail me at jane.doe@example-corp.com',
    'see https://wiki.example-corp.com/page and https://github.com/Nathan2BLK/C.A.I.R.N/issues/1',
    `server ${['build01', 'corp', 'internal'].join('.')} and 10.20.30.40, local 127.0.0.1`,
    'file C:\\Users\\jane\\Projects\\secret-app\\a.txt and /home/jane/work/x.js and \\\\fileserver\\share\\doc.docx',
  ].join('\n');
  const { text: out, found } = scrubText(text);
  for (const leak of ['ghp_', 'jane', 'example-corp', 'wiki', 'build01', '10.20.30.40', 'secret-app', 'fileserver']) assert.ok(!out.includes(leak), `${leak} left in: ${out}`);
  assert.ok(out.includes('https://github.com/Nathan2BLK/C.A.I.R.N/issues/1'), 'a GitHub link is kept');
  assert.ok(out.includes('127.0.0.1'), 'loopback is kept');
  const ids = found.map((f) => f.id);
  for (const id of ['secret', 'email', 'link', 'host', 'path']) assert.ok(ids.includes(id), `${id} reported`);
});

test('feedback: ordinary words, versions and the Cairn commands are left alone', () => {
  const text = 'cairn doctor says 1.1.0 failed at step 3, the Brain tab shows 120 notes (about 4.5 MB).';
  assert.equal(scrubText(text).text, text);
  assert.equal(foundSummary(scrubText(text).found), null);
});

test('feedback: the word list is cleaned, limited and checked the same way on both sides', () => {
  assert.deepEqual(normalizeTerms([' Acme  Cloud ', 'acme cloud', 'x', 5, 'Zoé']), ['Acme Cloud', 'Zoé']);
  assert.equal(termProblem('a'), 'Use at least 2 characters.');
  assert.match(termProblem('Zoé', ['zoé']), /Already/);
  assert.equal(termProblem('Fine', []), null);
  const ok = validateSettings({ ...base(), feedbackTerms: ['Acme', 'Project X'] });
  assert.deepEqual(ok.feedbackTerms, ['Acme', 'Project X']);
  assert.deepEqual(validateSettings(base()).feedbackTerms, []);
  assert.throws(() => validateSettings({ ...base(), feedbackTerms: ['a'] }), /feedbackTerms\[0\]/);
  assert.throws(() => validateSettings({ ...base(), feedbackTerms: 'Acme' }), /list of words/);
  assert.throws(() => validateSettings({ ...base(), feedbackTerms: Array.from({ length: 51 }, (_, i) => `word${i}`) }), /at most/);
});

test('feedback: an issue is cleaned field by field and the link fills GitHub\'s own form', () => {
  const issue = prepareIssue('bug', {
    title: 'Crash on Acme sync', values: { what: 'Opening C:\\Work\\Acme\\brain failed', steps: '1. click sync' },
    terms: ['Acme'], system: { version: '1.1.0', line: 'Cairn 1.1.0, Windows' },
  });
  assert.equal(issue.title, 'Crash on [removed] sync');
  assert.ok(!/Acme|Work/.test(issueText(issue)));
  assert.equal(issue.version, '1.1.0');
  assert.ok(issue.fields.steps.endsWith('(Cairn 1.1.0, Windows)'));
  const { url, tooLong } = issueUrl(issue);
  assert.equal(tooLong, false);
  assert.ok(url.startsWith('https://github.com/Nathan2BLK/C.A.I.R.N/issues/new?template=bug_report.yml&title='));
  assert.ok(url.includes('&what=') && url.includes('&steps=') && url.includes('&version=1.1.0'));
  assert.ok(!url.includes('Acme'));
  const idea = prepareIssue('limit', { title: 'no custom roles', values: { need: 'x' } });
  assert.equal(idea.title, 'Limit: no custom roles');
  assert.ok(issueUrl(idea).url.includes('template=feature_request.yml'));
});

test('feedback: a text too long for an address falls back to the blank form', () => {
  const long = prepareIssue('idea', { title: 't', values: { need: 'word '.repeat(1200), idea: 'more '.repeat(1200) } });
  const { url, tooLong } = issueUrl(long);
  assert.equal(tooLong, true);
  assert.ok(url.length < URL_LIMIT && !url.includes('need='));
  assert.ok(URL_LIMIT <= 2083, 'Windows does not open a longer address');
  const accents = prepareIssue('idea', { title: '日'.repeat(120), values: { need: '本'.repeat(500) } });
  assert.ok(issueUrl(accents).url.length <= URL_LIMIT);
  const usual = prepareIssue('bug', { title: 'Sync fails after an update', values: { what: 'word '.repeat(120), steps: 'step '.repeat(60) } });
  assert.equal(issueUrl(usual).tooLong, false, 'a usual report still fits');
});

test('feedback: sending needs the required boxes and a fresh "I read it" tick', () => {
  const empty = prepareIssue('bug', { title: '', values: {} });
  assert.equal(issueReadiness(empty, { confirmed: true }).ready, false);
  assert.match(issueReadiness(empty).why, /title/);
  const filled = prepareIssue('bug', { title: 'x', values: { what: 'a', steps: 'b' } });
  assert.equal(issueReadiness(filled, { confirmed: false }).ready, false);
  assert.equal(issueReadiness(filled, { confirmed: true }).ready, true);
});

test('feedback: every kind points at a real issue form with the ids it fills', () => {
  for (const kind of FEEDBACK_KINDS) {
    const form = readFileSync(new URL(`../.github/ISSUE_TEMPLATE/${kind.template}`, import.meta.url), 'utf8');
    for (const field of kind.fields) assert.ok(form.includes(`id: ${field.id}`), `${kind.template} has ${field.id}`);
  }
  assert.ok(readFileSync(new URL('../.github/ISSUE_TEMPLATE/bug_report.yml', import.meta.url), 'utf8').includes('id: version'));
});

test('feedback: the screen is on the rail with a free key, and sends nothing by itself', () => {
  const route = ROUTES.find((r) => r.name === 'feedback');
  assert.ok(route && route.group === 'system' && !route.feature);
  assert.equal(new Set(ROUTES.map((r) => r.key)).size, ROUTES.length);
  const screen = ui('screens/feedback.mjs');
  assert.ok(!/\bfetch\(|\baction\(|XMLHttpRequest|sendBeacon/.test(screen), 'the screen makes no request');
  assert.ok(ui('app.mjs').includes('feedback: (route)'));
  assert.ok(ui('index.html').includes('styles/screens/feedback.css'));
});

test('feedback: an own word inside an email address takes the whole address with it', () => {
  const out = scrubText('write to jane.doe@acme.com please', { terms: ['Acme'] });
  assert.ok(!/jane|acme/i.test(out.text), out.text);
});

test('feedback: a name does not survive in a folder with spaces, another repository or an address without https', () => {
  for (const text of [
    'open C:\\Users\\Jane Doe\\OneDrive - Contoso\\brain\\a.md failed', 'in C:\\Users\\Jane\\OneDrive - Contoso failed',
    "C:\\Users\\O'Contoso\\x failed", '"/Users/jane contoso/Work Stuff/a.md" failed', '\\\\srv01\\Contoso Share\\plan v2 final.docx failed',
    'file:///C:/Users/Jane Contoso/x.md failed', 'https://github.com/contoso/secret-app/pull/4 failed', 'github.com/contoso/secret-app failed',
    ['git', 'github.com:contoso/secret-app.git failed'].join('@'), 'wiki.contoso.com failed', 'wiki.contoso.com/page failed',
    ['https://jane:pw', 'github.com/contoso/x failed'].join('@'), 'https://github.com/Nathan2BLK/C.A.I.R.N-contoso failed',
  ]) {
    const out = scrubText(text).text;
    assert.ok(!/contoso|jane|doe|srv01|secret-app|plan v2/i.test(out), `${text} => ${out}`);
    assert.match(out, /failed$/, `${text} => ${out}`);
  }
  assert.equal(scrubText('C:\\Users\\jane\\brain failed, mail jane@acme.com').text, '[path removed] failed, mail [email removed]', 'the words after a path stay');
  const plain = 'node.js, README.md and hub/ui/app.mjs, then 3 and/or 4: Setup > Packs.';
  assert.equal(scrubText(plain).text, plain);
});

test('feedback: cleaning stays fast on long hostile text', () => {
  const start = performance.now();
  for (const text of ['a.'.repeat(4000), 'C:\\' + 'a b '.repeat(2000), '\\\\s\\' + 'a - '.repeat(2000), 'a@' + 'b.'.repeat(4000), 'C:\\a '.repeat(1500), '/home/' + 'x/'.repeat(4000)]) scrubText(text, { terms: ['Acme Cloud'] });
  assert.ok(performance.now() - start < 1500, `${performance.now() - start} ms`);
});
