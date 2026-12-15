import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { missingSections, releaseNotes } from '../scripts/release-notes.mjs';
import { USAGE, bumpDesktopText, isPrerelease, nextVersion, packsRefusing, releaseChangelog } from '../scripts/release-version.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('release version: patch, minor and major from a release', () => {
  assert.deepEqual(nextVersion('0.12.1', 'patch'), { version: '0.12.2', prerelease: false });
  assert.deepEqual(nextVersion('0.12.1', 'minor'), { version: '0.13.0', prerelease: false });
  assert.deepEqual(nextVersion('0.12.1', 'major'), { version: '1.0.0', prerelease: false });
  assert.deepEqual(nextVersion('1.4.2', 'major'), { version: '2.0.0', prerelease: false });
});

test('release version: an explicit version or pre-release, which must be newer', () => {
  assert.deepEqual(nextVersion('0.12.1', '1.0.0'), { version: '1.0.0', prerelease: false });
  assert.deepEqual(nextVersion('0.12.1', '1.0.0-rc.1'), { version: '1.0.0-rc.1', prerelease: true });
  assert.deepEqual(nextVersion('0.12.1', 'v1.0.0-beta.2'), { version: '1.0.0-beta.2', prerelease: true });
  assert.deepEqual(nextVersion('1.0.0-rc.1', '1.0.0-rc.2'), { version: '1.0.0-rc.2', prerelease: true });
  assert.deepEqual(nextVersion('1.0.0-rc.9', '1.0.0-rc.10'), { version: '1.0.0-rc.10', prerelease: true }, 'numeric identifiers compare as numbers');
  assert.deepEqual(nextVersion('1.0.0-rc.2', '1.0.0'), { version: '1.0.0', prerelease: false });
  assert.throws(() => nextVersion('1.0.0-rc.2', '1.0.0-rc.1'), /not newer/);
  assert.throws(() => nextVersion('1.0.0', '1.0.0-rc.1'), /not newer/, 'a pre-release sorts before its release');
  assert.throws(() => nextVersion('0.12.1', '0.12.1'), /not newer/);
  for (const bad of ['huge', '1.0', '1.0.0+build.1', '01.0.0', '1.0.0-rc..1', '1.0.0-01', '', undefined]) assert.throws(() => nextVersion('0.12.1', bad), (error) => error.message === USAGE, String(bad));
});

test('release version: patch, minor and major finish a pre-release (npm semantics)', () => {
  assert.equal(nextVersion('1.0.0-rc.2', 'major').version, '1.0.0');
  assert.equal(nextVersion('1.0.0-rc.2', 'minor').version, '1.0.0');
  assert.equal(nextVersion('1.0.0-rc.2', 'patch').version, '1.0.0');
  assert.equal(nextVersion('1.1.0-rc.1', 'major').version, '2.0.0');
  assert.equal(nextVersion('1.1.1-rc.1', 'minor').version, '1.2.0');
  assert.throws(() => nextVersion('banana', 'patch'), /Unsupported package version/);
});

test('release version: isPrerelease', () => {
  assert.equal(isPrerelease('1.0.0-rc.1'), true);
  assert.equal(isPrerelease('1.0.0-beta.1'), true);
  assert.equal(isPrerelease('1.0.0'), false);
  assert.equal(isPrerelease('not-a-version'), false);
});

const CHANGELOG = '# Changelog\n\n## [Unreleased]\n\n### Why update\n- Faster.\n\n### Compatibility\n- Safe.\n\n### Fixed\n- A bug.\n\n## [0.12.1] - 2026-12-15\n\n### Fixed\n- Old.\n';

test('release changelog: a release moves the notes, keeping the Why update and Compatibility checks', () => {
  const out = releaseChangelog(CHANGELOG, '1.0.0', '2027-01-10', { missing: missingSections });
  assert.match(out, /^## \[Unreleased\]\n\n## \[1\.0\.0\] - 2027-01-10\n\n### Why update/m);
  assert.match(releaseNotes(out, '1.0.0'), /Faster[\s\S]*Safe[\s\S]*A bug/);
  assert.throws(() => releaseChangelog(CHANGELOG.replace('### Compatibility\n- Safe.\n\n', ''), '1.0.0', '2027-01-10', { missing: missingSections }), /"### Compatibility"/);
  assert.throws(() => releaseChangelog('## [Unreleased]\n\n## [0.1.0] - 2026-01-01\n', '1.0.0', 'd', { missing: missingSections }), /empty/);
  assert.throws(() => releaseChangelog('## [0.1.0] - 2026-01-01\n', '1.0.0', 'd'), /Unreleased section/);
  assert.throws(() => releaseChangelog(CHANGELOG, '0.12.1', 'd'), /already has a section/);
});

test('release changelog: a pre-release is marked and keeps the notes in Unreleased for the final release', () => {
  const rc = releaseChangelog(CHANGELOG, '1.0.0-rc.1', '2027-01-03', { missing: missingSections });
  assert.match(rc, /^## \[1\.0\.0-rc\.1\] - 2027-01-03 \(pre-release\)$/m);
  assert.match(releaseNotes(rc, '1.0.0-rc.1'), /Faster/);
  assert.match(releaseNotes(rc, 'Unreleased'), /Faster/, 'the final release still has the notes');
  const final = releaseChangelog(rc, '1.0.0', '2027-01-10', { missing: missingSections });
  assert.match(final, /## \[1\.0\.0\] - 2027-01-10\n[\s\S]*## \[1\.0\.0-rc\.1\] - 2027-01-03 \(pre-release\)/);
  assert.equal(releaseNotes(final, 'Unreleased').trim(), '');
});

test('release desktop files: the version is replaced, pre-releases included', () => {
  const conf = '{\n  "productName": "Cairn",\n  "version": "0.12.1",\n  "identifier": "x"\n}\n';
  assert.match(bumpDesktopText('desktop/src-tauri/tauri.conf.json', conf, '1.0.0-rc.1'), /"version": "1\.0\.0-rc\.1"/);
  const rc = bumpDesktopText('desktop/src-tauri/tauri.conf.json', conf, '1.0.0-rc.1');
  assert.match(bumpDesktopText('desktop/src-tauri/tauri.conf.json', rc, '1.0.0'), /"version": "1\.0\.0",/);
  const cargo = '[package]\nname = "cairn-desktop"\nversion = "1.0.0-rc.1"\nedition = "2021"\n\n[dependencies]\nserde = { version = "1.0.1" }\n';
  const bumped = bumpDesktopText('desktop/src-tauri/Cargo.toml', cargo, '1.0.0');
  assert.match(bumped, /^version = "1\.0\.0"$/m);
  assert.match(bumped, /serde = \{ version = "1\.0\.1" \}/, 'dependencies are left alone');
  const lock = '[[package]]\nname = "cairn-desktop"\r\nversion = "0.12.1"\n';
  assert.match(bumpDesktopText('desktop/src-tauri/Cargo.lock', lock, '1.0.0'), /version = "1\.0\.0"/);
  assert.throws(() => bumpDesktopText('desktop/src-tauri/Cargo.toml', 'nothing', '1.0.0'), /Cannot find the version/);
  assert.throws(() => bumpDesktopText('README.md', '', '1.0.0'), /Not a desktop version file/);
});

test('release packs: the shipped packs accept the next major, a pack with "<1" is named', (t) => {
  assert.deepEqual(packsRefusing(ROOT, '1.0.0'), []);
  const root = mkdtempSync(join(tmpdir(), 'cairn-release-packs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'packs', 'old'), { recursive: true });
  mkdirSync(join(root, 'packs', 'new'), { recursive: true });
  mkdirSync(join(root, 'packs', 'not-a-pack'), { recursive: true });
  writeFileSync(join(root, 'packs', 'old', 'pack.json'), JSON.stringify({ cairn: '>=0.1 <1' }));
  writeFileSync(join(root, 'packs', 'new', 'pack.json'), JSON.stringify({ cairn: '>=0.1 <2' }));
  assert.deepEqual(packsRefusing(root, '1.0.0'), ['old (>=0.1 <1)']);
  assert.deepEqual(packsRefusing(root, '1.0.0-rc.1'), [], 'why release.mjs also checks the final version of a pre-release');
});

test('release script: a wrong argument stops before anything runs', () => {
  const result = spawnSync(process.execPath, [join(ROOT, 'scripts', 'release.mjs'), 'huge'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /patch\|minor\|major\|X\.Y\.Z/);
});
