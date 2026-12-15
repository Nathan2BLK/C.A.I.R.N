// The app's Preview channel (scripts/preview-channel.mjs, desktop.yml, test-builds-cleanup.yml):
// test builds carry a version above the one they start from, only a newer version replaces the
// channel's manifest, and a channel that names a removed test build goes back to the last release.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareVersions, isPreviewBuild, previewNotes, previewVersion, shouldReplace, testBuildTag } from '../scripts/preview-channel.mjs';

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

test('desktop workflow: test builds get a preview version and reach the Preview channel; releases too', () => {
  const workflow = read('.github', 'workflows', 'desktop.yml');
  assert.match(workflow, /preview-channel\.mjs version --base \$base --run \$\{\{ github\.run_number \}\} --pr/);
  assert.match(workflow, /\$stageArgs \+= @\('--version', \$preview\)/);
  // Signed with the version the app was built with (the overlay's), never tauri.conf.json's alone.
  const collect = workflow.slice(workflow.indexOf('- name: Collect'));
  assert.ok(collect.indexOf('bundle-stage/tauri.bundle.json') < collect.indexOf('signer sign'));
  assert.match(collect, /releases\/download\/test-pr-\$\{\{ github\.event\.pull_request\.number \}\}\/Cairn-setup-x64\.exe/);
  const testBuild = workflow.slice(workflow.indexOf('- name: Publish a test build'), workflow.indexOf('- name: Publish on the release'));
  assert.match(testBuild, /preview-channel\.mjs publish --repo/);
  const release = workflow.slice(workflow.indexOf('- name: Publish on the release'));
  assert.ok(release.indexOf("--draft=false --prerelease=false --latest") < release.indexOf('preview-channel.mjs publish'), 'the channel is updated once the release is out');
  const cleanup = read('.github', 'workflows', 'test-builds-cleanup.yml');
  assert.match(cleanup, /preview-channel\.mjs repair --repo/);
  assert.doesNotMatch(cleanup, /release delete "?preview/);
});

test('the app: a Preview versions switch, a command the update window may call, the preview manifest', () => {
  const updates = read('desktop', 'src-tauri', 'src', 'updates.rs');
  assert.match(updates, /releases\/download\/preview\/latest\.json/);
  assert.match(read('desktop', 'src-tauri', 'src', 'main.rs'), /"preview-updates"/);
  assert.match(read('desktop', 'src-tauri', 'build.rs'), /"set_update_channel"/);
  assert.match(read('desktop', 'src-tauri', 'capabilities', 'update.json'), /"allow-set-update-channel"/);
  assert.match(read('scripts', 'desktop-stage.mjs'), /overlay\.version = version/);
});
