import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PACKAGES, addToManifest, collect, packageName, releaseFiles } from '../scripts/linux-release.mjs';
import { githubReleaseNotes } from '../core/release/github-notes.mjs';

const workflow = readFileSync(fileURLToPath(new URL('../.github/workflows/desktop.yml', import.meta.url)), 'utf8').replaceAll('\r\n', '\n');
const jobText = (name) => {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  const next = /\n {2}[a-z-]+:\n/.exec(workflow.slice(start + 1));
  return workflow.slice(start, next ? start + 1 + next.index : undefined);
};

const windows = { signature: 'windows-signature', url: 'https://github.com/o/r/releases/download/v1.2.0/Cairn_1.2.0_x64-setup.exe' };
const signature = (name, version) => Buffer.from(`untrusted comment: x\nabc\ntrusted comment: timestamp:1\tfile:${name}${version ? `\tversion:${version}` : ''}\ndef\n`).toString('base64');

function release(t, { version = '1.2.0', signedAs = version } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-linux-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [from, out] = [join(dir, 'from'), join(dir, 'out')];
  mkdirSync(from);
  mkdirSync(out);
  for (const { extension } of PACKAGES) writeFileSync(join(from, packageName(version, extension)), `package ${extension}`);
  writeFileSync(join(out, 'latest.json'), JSON.stringify({ version, notes: 'n', platforms: { 'windows-x86_64': windows } }));
  const sign = () => { for (const { extension } of PACKAGES) writeFileSync(join(out, `${packageName(version, extension)}.sig`), signature(packageName(version, extension), signedAs)); };
  return { from, out, version, sign };
}

test('a Linux release carries both packages, a name that never changes, a checksum and a signature', (t) => {
  const { from, out, version, sign } = release(t);
  collect({ from, out, version });
  sign();
  assert.deepEqual(readdirSync(out).sort(), [...releaseFiles(version), 'latest.json'].sort());
  assert.match(readFileSync(join(out, 'Cairn_1.2.0_amd64.deb.sha256'), 'utf8'), /^[0-9a-f]{64} {2}Cairn_1\.2\.0_amd64\.deb\n$/);
  assert.equal(readFileSync(join(out, 'Cairn-linux-x64.AppImage'), 'utf8'), 'package AppImage');
});

test('latest.json gains one entry per kind of package and keeps the Windows one as it was', (t) => {
  const { from, out, version, sign } = release(t);
  collect({ from, out, version });
  sign();
  addToManifest({ out, version, repo: 'o/r' });
  const manifest = JSON.parse(readFileSync(join(out, 'latest.json'), 'utf8'));
  assert.deepEqual(manifest.platforms['windows-x86_64'], windows);
  assert.equal(manifest.platforms['linux-x86_64-deb'].url, 'https://github.com/o/r/releases/download/v1.2.0/Cairn_1.2.0_amd64.deb');
  assert.equal(manifest.platforms['linux-x86_64-appimage'].url, 'https://github.com/o/r/releases/download/v1.2.0/Cairn_1.2.0_amd64.AppImage');
  assert.deepEqual([manifest.version, manifest.notes], ['1.2.0', 'n']);
});

test('a missing package, or a signature for no version or another one, refuses the release', (t) => {
  const missing = release(t);
  rmSync(join(missing.from, 'Cairn_1.2.0_amd64.AppImage'));
  assert.throws(() => collect(missing), /AppImage was not built/);
  for (const [signedAs, said] of [[null, /no version/], ['1.1.0', /version 1\.1\.0/], ['1.2.0-rc.1', /version 1\.2\.0-rc\.1/]]) {
    const wrong = release(t, { signedAs });
    collect(wrong);
    wrong.sign();
    assert.throws(() => addToManifest({ ...wrong, repo: 'o/r' }), said);
  }
});

test('the release body names the Linux downloads only when the release carries them', () => {
  const changelog = '## [1.2.0] - 2027-01-01\n\n### Why update\n- **A.** B\n\n### Compatibility\n- Same.\n';
  assert.doesNotMatch(githubReleaseNotes(changelog, '1.2.0'), /linux/i);
  assert.match(githubReleaseNotes(changelog, '1.2.0', { linux: true }), /`Cairn-linux-x64\.deb`.*`Cairn-linux-x64\.AppImage`/);
});

test('desktop workflow: without CAIRN_LINUX_RELEASES a release has no Linux step, with it the packages must be there', () => {
  assert.match(jobText('linux'), /if: startsWith\(github\.ref, 'refs\/tags\/v'\) && vars\.CAIRN_LINUX_RELEASES == 'true'/);
  assert.doesNotMatch(jobText('linux'), /secrets\.|secrets: /);
  const sign = jobText('sign');
  assert.match(sign, /needs\.linux\.result == 'success' \|\| needs\.linux\.result == 'skipped'/, 'a failed Linux build stops the release');
  for (const step of sign.split(/\n {6}- /).filter((text) => /linux-release\.mjs|unsigned-linux/.test(text))) {
    assert.match(step, /if: needs\.linux\.result == 'success'/, step.split('\n')[0]);
  }
  const publish = jobText('publish');
  assert.match(publish, /needs\.windows\.result == 'success' && needs\.sign\.result == 'success'/);
  assert.match(publish, /if \(\$env:LINUX -eq 'success'\) \{\n\s+foreach \(\$package in/);
});

test('the Linux workflow opens, installs, removes and updates what a release ships, as the Windows one does', () => {
  const linux = readFileSync(fileURLToPath(new URL('../.github/workflows/desktop-linux.yml', import.meta.url)), 'utf8');
  for (const script of ['desktop-ui-smoke-webdriver.mjs', 'desktop-install-smoke.mjs', 'desktop-distro-smoke.sh', 'desktop-update-smoke.mjs', 'desktop-password-smoke.sh']) {
    assert.ok(linux.includes(`scripts/${script}`), `${script} runs`);
  }
  assert.doesNotMatch(linux, /continue-on-error/, 'a failed check fails the build');
});

test('removing the .deb stops Cairn, updating it does not, and it brings the certificates its updates need', () => {
  const file = (path) => readFileSync(fileURLToPath(new URL(`../desktop/src-tauri/${path}`, import.meta.url)), 'utf8');
  const { deb } = JSON.parse(file('tauri.linux.conf.json')).bundle.linux;
  assert.ok(deb.depends.includes('ca-certificates'));
  assert.match(file(deb.preRemoveScript), /^#!\/bin\/sh\n[\s\S]*\n\[ "\$1" = remove \] \|\| exit 0\n/);
});
