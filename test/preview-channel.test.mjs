// The app's Preview channel (scripts/preview-channel.mjs, desktop.yml, test-builds-cleanup.yml):
// test builds carry a version above the one they start from, only a newer version replaces the
// channel's manifest, and a channel that names a removed test build goes back to the last release.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareVersions, isPreviewBuild, isReleaseTitle, offer, previewNotes, previewVersion, shouldReplace, testBuildTag } from '../scripts/preview-channel.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (...parts) => readFileSync(join(root, ...parts), 'utf8');

test('a test build is above the version it starts from and below the next release', () => {
  assert.equal(previewVersion('0.12.2', 57, 98), '0.12.3-preview.57.pr98');
  assert.equal(previewVersion('1.0.0-rc.1', 57, 98), '1.0.0-rc.1.preview.57.pr98');
  assert.ok(compareVersions('0.12.3-preview.57.pr98', '0.12.2') > 0);
  assert.ok(compareVersions('0.12.3', '0.12.3-preview.57.pr98') > 0);
  assert.ok(compareVersions('1.0.0-rc.1.preview.57.pr98', '1.0.0-rc.1') > 0);
  assert.ok(compareVersions('1.0.0-rc.2', '1.0.0-rc.1.preview.57.pr98') > 0);
  // A later workflow run is a higher version, whatever the pull request.
  assert.ok(compareVersions('0.12.3-preview.100.pr1', '0.12.3-preview.99.pr200') > 0);
  assert.ok(isPreviewBuild('0.12.3-preview.57.pr98'));
  assert.ok(!isPreviewBuild('1.0.0-rc.1'));
  assert.equal(previewVersion('1.0.0-rc.1', 130, 'main'), '1.0.0-rc.1.preview.130.main');
  assert.ok(compareVersions('1.0.0-rc.1.preview.130.main', '1.0.0-rc.1.preview.129.pr112') > 0);
  assert.throws(() => previewVersion('1.0.0', 1, 'dev'));
  assert.throws(() => previewVersion('main', 1, 2));
  assert.throws(() => previewVersion('0.12.2', '1; rm', 2));
});

test('only a newer version replaces the channel manifest', () => {
  assert.ok(shouldReplace(null, { version: '0.12.3-preview.1.pr2' }));
  assert.ok(shouldReplace({ version: '0.12.3-preview.1.pr2' }, { version: '0.12.3-preview.2.pr3' }));
  assert.ok(shouldReplace({ version: '0.12.3-preview.9.pr2' }, { version: '0.12.3' }));
  assert.ok(!shouldReplace({ version: '0.12.3-preview.9.pr2' }, { version: '0.12.2' }));
  assert.ok(!shouldReplace({ version: '0.12.3' }, { version: '0.12.3' }));
});

test('the manifest names its test build, and the notes say what the build is', () => {
  const at = (url) => ({ platforms: { 'windows-x86_64': { url } } });
  assert.equal(testBuildTag(at('https://github.com/o/r/releases/download/test-pr-98/Cairn-setup-x64.exe')), 'test-pr-98');
  assert.equal(testBuildTag(at('https://github.com/o/r/releases/download/v0.12.2/Cairn_0.12.2_x64-setup.exe')), null);
  const notes = previewNotes({ pr: 98, title: 'Preview channel', changelog: '# Changelog\n\n## [Unreleased]\n\n### Added\n\n- A thing.\n\n## [0.12.2] - 2026-12-15\n\nOld.\n' });
  assert.match(notes, /^\*\*Test build of pull request #98\*\*: Preview channel\./);
  assert.match(notes, /- A thing\./);
  assert.doesNotMatch(notes, /Old\./);
});

test('desktop workflow: test builds get a preview version, the preview key, and reach the Preview channel; releases too', () => {
  const workflow = read('.github', 'workflows', 'desktop.yml');
  assert.match(workflow, /preview-channel\.mjs version --base \$version --run \$env:RUN --pr \$env:PR/);
  assert.match(workflow, /\$stageArgs \+= @\('--version', \$version\)/);
  assert.match(workflow, /CAIRN_PREVIEW_PUBKEY: \$\{\{ vars\.CAIRN_PREVIEW_PUBKEY \}\}/, 'the preview public key is built in');
  // The preview key signs test builds only, in its own job and environment; the release key never reaches a pull request.
  const signPreview = workflow.slice(workflow.indexOf('\n  sign-preview:'), workflow.indexOf('\n  test-build:'));
  assert.match(signPreview, /environment: preview/);
  assert.match(signPreview, /secrets\.TAURI_PREVIEW_SIGNING_PRIVATE_KEY\b/);
  assert.doesNotMatch(signPreview, /secrets\.TAURI_SIGNING_PRIVATE_KEY\b/);
  assert.match(signPreview, /signer sign --app-version \$version/);
  assert.match(signPreview, /releases\/download\/test-pr-\$env:PR\/Cairn-setup-x64\.exe/);
  const sign = workflow.slice(workflow.indexOf('\n  sign:'), workflow.indexOf('\n  publish:'));
  assert.match(sign, /if: >-\n\s+startsWith\(github\.ref, 'refs\/tags\/v'\) && /);
  const testBuild = workflow.slice(workflow.indexOf('\n  test-build:'));
  // Label "no preview": built and published on its page, never signed for the channel, so never offered.
  assert.match(signPreview, /!contains\(github\.event\.pull_request\.labels\.\*\.name, 'no preview'\)/);
  assert.match(testBuild, /needs\.windows\.result == 'success'/);
  assert.doesNotMatch(testBuild.slice(0, testBuild.indexOf('steps:')), /needs\.sign-preview\.result/);
  assert.match(testBuild, /if \(Test-Path preview\/latest\.json\)/);
  assert.match(testBuild, /preview-channel\.mjs publish --repo \$env:REPOSITORY --manifest preview\/latest\.json --asset latest\.json/);
  const publish = workflow.slice(workflow.indexOf('\n  publish:'), workflow.indexOf('\n  sign-preview:'));
  assert.ok(publish.indexOf('--draft=false --prerelease=false --latest') < publish.indexOf('preview-channel.mjs publish'), 'the channel is updated once the release is out');
  assert.match(publish, /--asset release\.json/);
  // A manual run on main publishes a preview build of main.
  assert.match(workflow, /github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /PR: \$\{\{ github\.event\.pull_request\.number \|\| 'main' \}\}/);
  assert.match(previewNotes({ pr: 'main', changelog: null }), /^\*\*Preview build of main\*\*/);
  const cleanup = read('.github', 'workflows', 'test-builds-cleanup.yml');
  assert.match(cleanup, /preview-channel\.mjs repair --repo/);
  assert.doesNotMatch(cleanup, /release delete "?preview/);
});

test('the app: a Preview versions switch, a command the update window may call, the preview manifest', () => {
  const updates = read('desktop', 'src-tauri', 'src', 'updates.rs');
  assert.match(updates, /releases\/download\/preview\/latest\.json/);
  assert.match(updates, /releases\/download\/preview\/release\.json/);
  assert.match(updates, /option_env!\("CAIRN_PREVIEW_PUBKEY"\)/);
  assert.match(read('desktop', 'src-tauri', 'src', 'main.rs'), /"preview-updates"/);
  assert.match(read('desktop', 'src-tauri', 'build.rs'), /"set_update_channel"/);
  assert.match(read('desktop', 'src-tauri', 'capabilities', 'update.json'), /"allow-set-update-channel"/);
  assert.match(read('scripts', 'desktop-stage.mjs'), /overlay\.version = version/);
});

test('a release PR build ranks below the release it prepares, above the one before', () => {
  const rc2 = previewVersion('1.1.0-rc.2', 232, 153, { release: true });
  assert.equal(rc2, '1.1.0-rc.1.preview.232.pr153');
  assert.ok(compareVersions(rc2, '1.1.0-rc.2') < 0);
  assert.ok(compareVersions(rc2, '1.1.0-rc.1') > 0);
  const rc1 = previewVersion('1.1.0-rc.1', 5, 145, { release: true });
  assert.ok(compareVersions(rc1, '1.1.0-rc.1') < 0 && compareVersions(rc1, '1.0.0') > 0);
  const final = previewVersion('1.1.0', 300, 160, { release: true });
  assert.equal(final, '1.1.0-rc.preview.300.pr160');
  assert.ok(isPreviewBuild(final));
  assert.ok(compareVersions(final, '1.1.0') < 0 && compareVersions(final, '1.1.0-rc.12') > 0);
  // An app left on the build of the abandoned rc.2 is offered rc.3's test build, then rc.3.
  const rc3 = previewVersion('1.1.0-rc.3', 260, 170, { release: true });
  assert.ok(compareVersions(rc3, '1.1.0-rc.2.preview.232.pr153') > 0 && compareVersions('1.1.0-rc.3', rc3) > 0);
  assert.equal(previewVersion('1.1.0-rc.2', 9, 155), '1.1.0-rc.2.preview.9.pr155');
  assert.ok(isReleaseTitle('chore: release v1.1.0-rc.2 (pre-release)', '1.1.0-rc.2'));
  assert.ok(isReleaseTitle('chore: release v1.1.0', '1.1.0'));
  assert.ok(!isReleaseTitle('chore: release v1.1.0-rc.2 (pre-release)', '1.1.0'));
  assert.ok(!isReleaseTitle('feat: something', '1.1.0-rc.2'));
  assert.ok(!isReleaseTitle(undefined, '1.1.0-rc.2'));
});

test('two builds writing the Preview channel at the same moment: the newest one ends up on it', async () => {
  const wait = async () => {};
  const older = { version: '1.1.0-rc.3.preview.300.pr1' };
  const newer = { version: '1.1.0-rc.3.preview.301.pr2' };

  // Refused once because the other build has just uploaded: tried again from a fresh read.
  let channel = null;
  let writes = 0;
  const refusedOnce = (next) => { writes += 1; if (writes === 1) { channel = older; throw new Error('HTTP 422 already exists'); } channel = next; };
  assert.deepEqual(await offer({ read: () => channel, write: refusedOnce, next: newer, wait }), { replaced: true, before: null });
  assert.equal(channel, newer);

  // The other build is newer: this one stops without an error.
  channel = null;
  assert.equal((await offer({ read: () => channel, write: () => { channel = newer; throw new Error('HTTP 422 already exists'); }, next: older, wait })).replaced, false);
  assert.equal(channel, newer);

  // The asset is missing for a moment while it is replaced: not taken for an empty channel.
  const reads = [null, newer];
  assert.equal((await offer({ read: () => reads.shift(), write: () => assert.fail('must not write'), next: older, wait })).replaced, false);

  // A real failure is still reported.
  await assert.rejects(offer({ read: () => null, write: () => { throw new Error('HTTP 403'); }, next: newer, tries: 3, wait }), /403/);
});
