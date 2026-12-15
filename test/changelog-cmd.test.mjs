import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { changelogReport, formatChangelog, markSeen, readSeen, seenPath } from '../core/release/changelog.mjs';
import { changelogVersions, releaseNotes } from '../core/release/notes.mjs';
import * as script from '../scripts/release-notes.mjs';

const fixturePath = fileURLToPath(new URL('./fixtures/changelog/CHANGELOG.md', import.meta.url));
const changelog = readFileSync(fixturePath, 'utf8');
const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));

function home(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cairn-changelog-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return join(root, '.cairn');
}

const shown = (report) => report.versions.map(({ version }) => version);

test('changelog: without a seen version, only the running version; every other section is listed as not shown', (t) => {
  const report = changelogReport({ changelog, current: '0.12.1', home: home(t) });
  assert.deepEqual(shown(report), ['0.12.1']);
  assert.equal(report.window.mode, 'current');
  assert.deepEqual(report.skipped.map(({ version }) => version), ['Unreleased', '0.13.0', '3 older versions']);
  assert.deepEqual(report.versions[0].missing, ['Why update', 'Compatibility']);
  assert.match(formatChangelog(report), /No Why update or Compatibility section/);
});

test('changelog: after --mark-seen, the versions after the seen one up to the running one, newest first', (t) => {
  const cairn = home(t);
  assert.equal(readSeen(cairn), null);
  const marked = markSeen({ home: cairn, version: '0.11.0', now: new Date('2027-01-01T00:00:00Z') });
  assert.equal(marked.previous, null);
  assert.equal(marked.path, seenPath(cairn));
  assert.deepEqual(JSON.parse(readFileSync(marked.path, 'utf8')), { schemaVersion: 1, lastSeen: '0.11.0', markedAt: '2027-01-01T00:00:00.000Z' });
  const report = changelogReport({ changelog, current: '0.12.1', home: cairn });
  assert.equal(report.window.mode, 'last-seen');
  assert.equal(report.lastSeen, '0.11.0');
  assert.deepEqual(shown(report), ['0.12.1', '0.12.0']);
  assert.equal(markSeen({ home: cairn, version: '0.12.1' }).previous, '0.11.0');
  const upToDate = changelogReport({ changelog, current: '0.12.1', home: cairn });
  assert.deepEqual(shown(upToDate), []);
  assert.match(formatChangelog(upToDate), /up to date with 0\.12\.1/);
  assert.doesNotMatch(formatChangelog(upToDate), /--mark-seen/);
});

test('changelog: Why update and Compatibility come first, then Added, Changed, Fixed', (t) => {
  const [entry] = changelogReport({ changelog, current: '0.12.0', home: home(t) }).versions;
  assert.equal(entry.intro, 'Intro of 0.12.0.');
  assert.deepEqual(entry.sections.map(({ title }) => title), ['Why update', 'Compatibility', 'Added', 'Changed', 'Fixed']);
  assert.deepEqual(entry.missing, []);
  assert.equal(entry.date, '2027-01-05');
});

test('changelog: --since and --last windows, and their validation', (t) => {
  const cairn = home(t);
  assert.deepEqual(shown(changelogReport({ changelog, current: '0.12.1', home: cairn, since: '0.10.0' })), ['0.12.1', '0.12.0', '0.11.0']);
  assert.deepEqual(shown(changelogReport({ changelog, current: '0.12.1', home: cairn, last: 2 })), ['0.12.1', '0.12.0']);
  assert.deepEqual(shown(changelogReport({ changelog, current: '0.12.1', home: cairn, last: 99 })), ['0.12.1', '0.12.0', '0.11.0', '0.10.0']);
  assert.throws(() => changelogReport({ changelog, home: cairn, since: 'latest' }), /--since needs a version/);
  assert.throws(() => changelogReport({ changelog, home: cairn, last: 0 }), /--last needs/);
  assert.throws(() => changelogReport({ changelog, home: cairn, last: 1, since: '0.1.0' }), /cannot be combined/);
});

test('changelog: an unreadable seen file is treated as no seen version, never as an error', (t) => {
  const cairn = home(t);
  mkdirSync(join(cairn, 'state'), { recursive: true });
  writeFileSync(seenPath(cairn), '{ not json');
  assert.equal(readSeen(cairn), null);
  assert.equal(changelogReport({ changelog, current: '0.12.1', home: cairn }).window.mode, 'current');
});

test('release-notes script keeps working on the parser moved to core', () => {
  assert.equal(script.releaseNotes, releaseNotes);
  assert.deepEqual(changelogVersions(changelog).map(({ version }) => version), ['0.13.0', '0.12.1', '0.12.0', '0.11.0', '0.10.0']);
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/release-notes.mjs', import.meta.url)), '0.12.0', '--changelog', fixturePath], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.ok(run.stdout.startsWith('Intro of 0.12.0.\n\n### Why update'));
});

test('cairn changelog CLI: notes of the running Cairn, --json, --mark-seen, usage errors', (t) => {
  const cairn = home(t);
  const run = (...args) => spawnSync(process.execPath, [cli, 'changelog', '--home', cairn, ...args], { encoding: 'utf8' });
  const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  const first = run('--json');
  assert.equal(first.status, 0, first.stderr);
  const report = JSON.parse(first.stdout);
  assert.equal(report.current, version);
  assert.equal(report.window.mode, 'current');
  assert.ok(report.versions.length <= 1);
  const mark = run('--mark-seen');
  assert.equal(mark.status, 0, mark.stderr);
  assert.match(mark.stdout, new RegExp(`Marked Cairn ${version.replace(/\./g, '\\.')} as seen`));
  const after = run();
  assert.equal(after.status, 0, after.stderr);
  assert.match(after.stdout, /up to date/);
  assert.equal(run('--last', 'x').status, 1);
  assert.equal(run('--mark-seen', '--last', '2').status, 1);
  const bad = run('--bogus');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Unknown changelog option: --bogus/);
});
