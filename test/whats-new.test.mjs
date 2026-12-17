// What's new: the release notes shaped for the hub page (core/release/whats-new.mjs), for GitHub releases
// (core/release/github-notes.mjs, scripts/release-notes.mjs --github), the hub routes, the view model and
// the CI check that keeps Unreleased current (scripts/changelog-check.mjs).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { markSeen, readSeen } from '../core/release/changelog.mjs';
import { githubReleaseNotes, previousVersion } from '../core/release/github-notes.mjs';
import { linkTarget, rewriteLinks, sectionItems, splitLead, whatsNewReport } from '../core/release/whats-new.mjs';
import { createHub } from '../core/hub/server.mjs';
import { whatsNewButton, whatsNewModel, whatsNewOffer, versionId } from '../hub/ui/lib/model-whats-new.mjs';
import { changelogVerdict, unreleasedItems } from '../scripts/changelog-check.mjs';
import { parseInline } from '../hub/ui/lib/model-brain.mjs';

const CHANGELOG = `# Changelog

<!-- github-only -->
<p align="center">banner</p>
<!-- /github-only -->

## [Unreleased]

### Added
- **Already out.** Shipped in 1.0.0-rc.1 and kept for the final release.
- **Brand new.** Merged after the pre-release.

## [2.0.0] - 2027-03-01

### Added
- From the future.

## [1.0.0-rc.1] - 2027-02-01 (pre-release)

### Why update
- **The big one.** It is big ([Stability](docs/STABILITY.md#scope)).
- Also new: small things.

### Compatibility
- Brains, packs and settings are kept.
  - Even old ones.

### Added
- **Already out.** Shipped in 1.0.0-rc.1 and kept for the final release.
- A plain line with \`code\`.

### Fixed
- **A fix.** Details.

### Security
- **A guard.** Details, see [the threat model](docs/THREAT-MODEL.md) and [not a page](docs/workspace/DESIGN.md).

## [0.12.0] - 2027-01-05

### Added
- **Old feature.** Old details.
`;

// Stories live in hub/ui/releases; the fixture tests read none unless they say so.
const NO_STORIES = join(tmpdir(), 'cairn-no-stories-here');

function home(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cairn-whats-new-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return join(root, '.cairn');
}

test('whats-new: items, bold leads and links read the way the changelog is written', () => {
  assert.deepEqual(sectionItems('- one\n  more\n- two\n  - nested\n\nA paragraph.'), ['one more', 'two; nested', 'A paragraph.']);
  assert.deepEqual(splitLead('**Lead sentence.** The rest.'), { title: 'Lead sentence', body: 'The rest.' });
  assert.deepEqual(splitLead('No lead.'), { title: null, body: 'No lead.' });
  assert.equal(linkTarget('docs/STABILITY.md#scope', { docs: 'local' }), '/docs/reference/stability/#scope');
  assert.equal(linkTarget('docs/workspace/DESIGN.md', { docs: 'local' }), 'https://github.com/Nathan2BLK/C.A.I.R.N/blob/main/docs/workspace/DESIGN.md', 'not a site page: GitHub');
  assert.equal(linkTarget('docs/STABILITY.md', { docs: 'github', ref: 'v1.0.0' }), 'https://github.com/Nathan2BLK/C.A.I.R.N/blob/v1.0.0/docs/STABILITY.md');
  assert.equal(linkTarget('https://example.org/x'), 'https://example.org/x');
  assert.equal(rewriteLinks('![pic](docs/a.png) [a](docs/STABILITY.md)', { docs: 'local' }), '![pic](docs/a.png) [a](/docs/reference/stability/)');
});

test('whats-new: versions up to the running one, newest first; Unreleased minus what is already released', (t) => {
  const cairn = home(t);
  const report = whatsNewReport({ changelog: CHANGELOG, current: '1.0.0-rc.1', home: cairn, docs: 'local', storiesDir: NO_STORIES });
  assert.equal(report.schema, 'cairn.whats-new/1');
  assert.deepEqual(report.versions.map((v) => v.version), ['1.0.0-rc.1', '0.12.0']);
  assert.equal(report.newerInFile, 1, '2.0.0 is not installed yet');
  const [rc] = report.versions;
  assert.equal(rc.installed, true);
  assert.equal(rc.prerelease, true);
  assert.equal(rc.isNew, true, 'nothing read yet: the running version is new');
  assert.equal(report.versions[1].isNew, false);
  assert.equal(report.unread, 1);
  assert.deepEqual(rc.highlights[0], { title: 'The big one', body: 'It is big ([Stability](/docs/reference/stability/#scope)).' });
  assert.deepEqual(rc.highlights[1], { title: null, body: 'Also new: small things.' });
  assert.deepEqual(rc.compatibility, ['Brains, packs and settings are kept.; Even old ones.']);
  assert.deepEqual(rc.sections.map((s) => [s.title, s.kind, s.items.length]), [['Added', 'added', 2], ['Fixed', 'fixed', 1], ['Security', 'security', 1]]);
  assert.equal(rc.total, 4);
  assert.deepEqual(report.upcoming.sections, [{ title: 'Added', kind: 'added', items: [{ title: 'Brand new', body: 'Merged after the pre-release.' }] }]);
  assert.equal(report.upcoming.total, 1);

  markSeen({ home: cairn, version: '0.12.0' });
  const after = whatsNewReport({ changelog: CHANGELOG, current: '1.0.0-rc.1', home: cairn, storiesDir: NO_STORIES });
  assert.equal(after.lastSeen, '0.12.0');
  assert.deepEqual(after.versions.map((v) => v.isNew), [true, false]);
  assert.ok(after.versions[0].sections[2].items[0].body.includes('(https://github.com/Nathan2BLK/C.A.I.R.N/blob/main/docs/THREAT-MODEL.md)'));

  const released = whatsNewReport({ changelog: CHANGELOG.replace('- **Brand new.** Merged after the pre-release.\n', ''), current: '1.0.0-rc.1', home: cairn, storiesDir: NO_STORIES });
  assert.equal(released.upcoming, null, 'only lines already released: no Coming next');
});

test('whats-new: the GitHub release body', () => {
  const body = githubReleaseNotes(CHANGELOG, '1.0.0-rc.1', { repository: 'someone/fork', storiesDir: NO_STORIES });
  assert.ok(body.includes('"https://raw.githubusercontent.com/someone/fork/v1.0.0-rc.1/docs/readme/release-notes-light.svg"'));
  assert.match(body, /> \[!NOTE\]\n> \*\*Pre-release, for testing\.\*\*/);
  assert.match(body, /## Why update\n\n- \*\*The big one\.\*\* It is big \(\[Stability\]\(https:\/\/github\.com\/someone\/fork\/blob\/v1\.0\.0-rc\.1\/docs\/STABILITY\.md#scope\)\)\./);
  assert.match(body, /## Your brains, packs and settings\n\n- Brains, packs and settings are kept\./);
  assert.match(body, /<details>\n<summary><b>Added<\/b> \(2\)<\/summary>/);
  assert.match(body, /<details open>\n<summary><b>Security<\/b> \(1\)<\/summary>/);
  assert.match(body, /\[Every commit since 0\.12\.0\]\(https:\/\/github\.com\/someone\/fork\/compare\/v0\.12\.0\.\.\.v1\.0\.0-rc\.1\)/);
  assert.doesNotMatch(body, /\*\*Install\*\*/, 'a pre-release has no install line');
  const final = githubReleaseNotes(CHANGELOG, '0.12.0', { storiesDir: NO_STORIES });
  assert.match(final, /\*\*Install\*\*: download `Cairn-setup-x64\.exe`/);
  assert.doesNotMatch(final, /Every commit since/, 'no older version to compare with');
  assert.equal(previousVersion(CHANGELOG, '2.0.0'), '1.0.0-rc.1');
  assert.throws(() => githubReleaseNotes(CHANGELOG, '9.9.9'), /no section for 9\.9\.9/);
});

test('whats-new: scripts/release-notes.mjs --github prints the GitHub body; without it, the app notes', (t) => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cairn-notes-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'CHANGELOG.md'), CHANGELOG);
  const script = fileURLToPath(new URL('../scripts/release-notes.mjs', import.meta.url));
  const github = spawnSync(process.execPath, [script, '1.0.0-rc.1', '--changelog', join(dir, 'CHANGELOG.md'), '--github', '--repo', 'a/b'], { encoding: 'utf8' });
  assert.equal(github.status, 0, github.stderr);
  assert.match(github.stdout, /^<p align="center">/);
  const plain = spawnSync(process.execPath, [script, '1.0.0-rc.1', '--changelog', join(dir, 'CHANGELOG.md')], { encoding: 'utf8' });
  assert.match(plain.stdout, /^### Why update/);
  const bad = spawnSync(process.execPath, [script, '1.0.0-rc.1', '--changelog', join(dir, 'CHANGELOG.md'), '--github', '--repo', 'a b; rm'], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /--repo needs owner\/name/);
});

test('whats-new: the repository changelog shapes, and its banner files exist', () => {
  const changelog = readFileSync(fileURLToPath(new URL('../CHANGELOG.md', import.meta.url)), 'utf8');
  const report = whatsNewReport({ changelog, current: '99.0.0', home: join(tmpdir(), 'cairn-whats-new-none') });
  assert.ok(report.versions.length > 10);
  for (const entry of report.versions) for (const s of entry.sections) assert.ok(s.items.every((item) => item.body || item.title), `${entry.version} ${s.title}`);
  for (const theme of ['dark', 'light']) assert.match(readFileSync(fileURLToPath(new URL(`../docs/readme/release-notes-${theme}.svg`, import.meta.url)), 'utf8'), /<title id="t">Cairn release notes<\/title>/);
  assert.match(changelog, /<!-- github-only -->[\s\S]*release-notes-light\.svg[\s\S]*<!-- \/github-only -->/);
});

test('whats-new: GET /api/changelog and POST /api/changelog/seen (token), the same state as cairn changelog --mark-seen', async (t) => {
  const cairn = home(t);
  mkdirSync(cairn, { recursive: true });
  writeFileSync(join(cairn, 'config.json'), JSON.stringify({ packs: [] }));
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cairn-notes-hub-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'CHANGELOG.md'), CHANGELOG.replaceAll('1.0.0-rc.1', process.env.CAIRN_TEST_VERSION || JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version));
  const none = join(dir, 'none');
  const hub = createHub({ home: cairn, changelogPath: join(dir, 'CHANGELOG.md'), docsDir: join(dir, 'no-docs'), roots: { copilot: none, kiro: none, claudeCode: none, vscode: none }, ledgerPath: join(dir, 'ledger.jsonl') });
  const { port } = await hub.listen(0);
  t.after(() => hub.close());
  const url = (path) => `http://127.0.0.1:${port}${path}`;
  const read = await (await fetch(url('/api/changelog'), { headers: { 'x-cairn-token': hub.token } })).json();
  assert.equal(read.resource, 'changelog');
  assert.equal(read.data.schema, 'cairn.whats-new/1');
  assert.equal(read.data.docs, 'github', 'no documentation site in this hub: links go to GitHub');
  assert.equal(read.data.unread, 1);
  const refused = await fetch(url('/api/changelog/seen'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(refused.status, 403);
  assert.equal(readSeen(cairn), null);
  const marked = await (await fetch(url('/api/changelog/seen'), { method: 'POST', headers: { 'content-type': 'application/json', 'x-cairn-token': hub.token }, body: '{}' })).json();
  assert.equal(marked.data.changed, true);
  assert.equal(readSeen(cairn).version, read.data.current);
  const again = await (await fetch(url('/api/changelog'), { headers: { 'x-cairn-token': hub.token } })).json();
  assert.equal(again.data.unread, 0);
});

test('whats-new: view model, top-bar dot and Home line', () => {
  const report = whatsNewReport({ changelog: CHANGELOG, current: '1.0.0-rc.1', home: join(tmpdir(), 'cairn-whats-new-none'), storiesDir: NO_STORIES });
  const m = whatsNewModel(report);
  assert.equal(m.entries[0].id, versionId('1.0.0-rc.1'));
  assert.equal(m.entries[0].id, 'v-1-0-0-rc-1');
  assert.deepEqual(m.entries[0].parts, { main: '1.0.0', tail: 'rc.1' });
  assert.equal(m.entries[0].summary, '4 changes: 2 new, 1 fixed, 1 security');
  assert.deepEqual(m.trail.map((x) => x.label), ['Coming next', '1.0.0-rc.1', '0.12.0']);
  assert.equal(m.recent.length, 2);
  assert.equal(m.earlier.length, 0);
  assert.deepEqual(m.entries[1].preview.map((p) => p.title), ['Old feature'], 'no Why update: the first changes stand in');
  assert.equal(m.headline, 'Cairn 1.0.0-rc.1 is new to you.');
  assert.deepEqual(whatsNewButton(report), { dot: true, label: "What's new: 1 version not read yet" });
  assert.equal(whatsNewOffer(report), null, 'a first install is not nagged on Home');
  assert.deepEqual(whatsNewOffer({ ...report, lastSeen: '0.12.0' }), { text: 'Cairn 1.0.0-rc.1 is installed: see what is new in it.', action: "See what's new" });
  assert.deepEqual(whatsNewButton({ unread: 0 }), { dot: false, label: "What's new" });
  // Links to the hub's own documentation render as links.
  assert.deepEqual(parseInline('[a](/docs/reference/x/)')[0], { t: 'link', href: '/docs/reference/x/', text: 'a' });
  assert.equal(parseInline('[a](/docs/../api/x)')[0].t, 'text');
});

test('changelog check: a pull request that changes what Cairn ships adds a line under Unreleased', () => {
  const before = '# C\n\n## [Unreleased]\n\n### Added\n- Old line.\n\n## [1.0.0] - 2027-01-01\n';
  const after = before.replace('- Old line.\n', '- Old line.\n- **New line.** Details.\n');
  assert.deepEqual([...unreleasedItems(after)], ['Old line.', '**New line.** Details.']);
  assert.equal(changelogVerdict({ files: ['core/x.mjs'], before, after }).ok, true);
  const missing = changelogVerdict({ files: ['core/x.mjs', 'test/x.test.mjs'], before, after: before });
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.shipped, ['core/x.mjs']);
  assert.equal(changelogVerdict({ files: ['docs/x.md', 'test/a.test.mjs', '.github/workflows/ci.yml', 'hub/ui/mock/a.json'], before, after: before }).ok, true, 'nothing shipped');
  assert.equal(changelogVerdict({ files: ['hub/ui/app.mjs'], before, after: before, labels: ['No Changelog'] }).ok, true);
  assert.equal(changelogVerdict({ files: ['package.json'], before, after: before, actor: 'dependabot[bot]' }).ok, true);
  const moved = before.replace('- Old line.', '- Old line, reworded.');
  assert.equal(changelogVerdict({ files: ['cli/x.mjs'], before, after: moved }).ok, true, 'a reworded line counts as new');
});

test('release stories: every story is valid, its pictures exist, its Try it addresses are hub screens', async () => {
  const { STORIES_DIR, validateStory, readStory, needsStory } = await import('../core/release/stories.mjs');
  const { ROUTES } = await import('../hub/ui/lib/router.mjs');
  const { readdirSync } = await import('node:fs');
  const root = fileURLToPath(new URL('..', import.meta.url));
  const names = readdirSync(STORIES_DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
  // next.json exists only while the next release's story is being written: a final release moves it to its version.
  assert.ok(names.length > 0);
  for (const name of names) {
    const story = readStory(name);
    assert.deepEqual(validateStory(story, { version: name, root }), [], name);
    for (const h of story.highlights) {
      for (const href of [h.try?.href, h.image?.shot?.route].filter(Boolean)) {
        const screen = href.slice(2).split(/[/?]/)[0];
        assert.ok(ROUTES.some((r) => r.path === `/${screen}` || (screen === '' && r.path === '/')), `${name} ${h.id}: ${href} is a hub screen`);
      }
    }
  }
  // Every final minor or major release has its story (release.mjs refuses one without); earlier ones were redone.
  const changelog = readFileSync(fileURLToPath(new URL('../CHANGELOG.md', import.meta.url)), 'utf8');
  const { changelogVersions } = await import('../core/release/notes.mjs');
  for (const { version } of changelogVersions(changelog)) {
    if (needsStory(version) && !/^0\.[0-9]\./.test(version) && version !== '0.11.0') assert.ok(names.includes(version), `${version} has hub/ui/releases/${version}.json`);
  }
  for (const version of ['0.10.0', '0.11.1', '0.12.0', '1.0.0-rc.1']) assert.ok(names.includes(version), `${version} was redone`);
  assert.equal(needsStory('1.2.0'), true);
  assert.equal(needsStory('1.2.1'), false);
  assert.equal(needsStory('2.0.0-rc.1'), false);
});

test('release stories: what a broken story is told', async () => {
  const { validateStory } = await import('../core/release/stories.mjs');
  const problems = validateStory({ schema: 'x', version: 'next', headline: 'H', highlights: [
    { id: 'Bad Id', title: 'T', pitch: 'P', try: { label: 'Go', href: 'https://evil.example' }, docs: '../etc/passwd' },
    { id: 'b', title: 'T', pitch: 'P‮', image: { name: 'nope', alt: 'A' }, chart: { label: 'C', items: [{ label: 'a', value: -1 }] } },
  ] }, { version: 'next' });
  const text = problems.join('\n');
  for (const expected of [/schema must be/, /id must be lowercase/, /try\.href must be a hub address/, /docs must be a repository Markdown file/, /hidden character/, /picture releases\/img\/next\/nope-dark\.jpg is missing/, /chart\.items holds 2 to 8 bars/, /value must be a number of 0 or more/]) {
    assert.match(text, expected);
  }
});

test('release stories: the hub report and the GitHub body put the story first', async (t) => {
  const { storyView } = await import('../core/release/stories.mjs');
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cairn-stories-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const story = { schema: 'cairn.release-story/1', version: '1.0.0-rc.1', headline: 'Big', summary: 'S', highlights: [
    { id: 'map', title: 'A map', pitch: 'See it.', image: { name: 'map', alt: 'The map' }, try: { label: 'Open the Map', href: '#/brain/own?tab=map' }, docs: 'docs/STABILITY.md' },
    { id: 'tests', title: 'Tests', pitch: 'Many.', figures: [{ value: '320', label: 'tests' }], chart: { label: 'Tests', items: [{ label: 'a', value: 1 }, { label: 'b', value: 2 }] } },
  ] };
  writeFileSync(join(dir, '1.0.0-rc.1.json'), JSON.stringify(story));
  const report = whatsNewReport({ changelog: CHANGELOG, current: '1.0.0-rc.1', home: join(tmpdir(), 'cairn-whats-new-none'), docs: 'local', storiesDir: dir });
  const view = report.versions[0].story;
  assert.equal(view.headline, 'Big');
  assert.deepEqual(view.highlights[0].image, { alt: 'The map', dark: 'releases/img/1.0.0-rc.1/map-dark.jpg', light: 'releases/img/1.0.0-rc.1/map-light.jpg' });
  assert.equal(view.highlights[0].docs, '/docs/reference/stability/');
  assert.equal(report.versions[1].story, null);
  assert.deepEqual(storyView(null, 'x'), null);
  const m = whatsNewModel(report);
  assert.equal(m.entries[0].story.features[0].hero, true);
  assert.deepEqual(m.entries[0].preview, [], 'a story replaces the preview lines');
  const body = githubReleaseNotes(CHANGELOG, '1.0.0-rc.1', { repository: 'a/b', storiesDir: dir });
  assert.match(body, /## Big\n\nS\n\n### A map\n\n<picture>\n  <source media="\(prefers-color-scheme: light\)" srcset="https:\/\/raw\.githubusercontent\.com\/a\/b\/v1\.0\.0-rc\.1\/hub\/ui\/releases\/img\/1\.0\.0-rc\.1\/map-light\.jpg">/);
  assert.match(body, /In the app: \*\*Open the Map\*\* \| \[Read how it works\]\(https:\/\/github\.com\/a\/b\/blob\/v1\.0\.0-rc\.1\/docs\/STABILITY\.md\)/);
  assert.match(body, /\*\*320\*\* tests/);
  assert.match(body, /\| b \| `█{20}` 2 \|/);
  assert.match(body, /## In short\n/, 'the changelog summary follows the story');
});
