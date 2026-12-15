// The Rust crates' licence notices that ship in the desktop installer (scripts/rust-notices.mjs):
// every crate of the build is listed, each licence text is kept once, the app itself is left out,
// and desktop-stage puts the file in the installer.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { crateNotices, formatNotices, writeRustNotices } from '../scripts/rust-notices.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-rust-notices-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const crate = (name, version, files) => {
    const path = join(dir, `${name}-${version}`);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'Cargo.toml'), '[package]\n');
    for (const [file, text] of Object.entries(files)) writeFileSync(join(path, file), text);
    return join(path, 'Cargo.toml');
  };
  const mit = 'MIT License\r\n\r\nCopyright (c) The Example Authors\r\n';
  const metadata = {
    packages: [
      { id: 'app', name: 'cairn-desktop', version: '0.12.1', license: 'Apache-2.0', manifest_path: crate('cairn-desktop', '0.12.1', { LICENSE: 'own' }) },
      { id: 'a', name: 'alpha', version: '1.0.0', license: 'MIT OR Apache-2.0', repository: 'https://example.com/alpha', manifest_path: crate('alpha', '1.0.0', { 'LICENSE-MIT': mit, 'LICENSE-APACHE': 'Apache License\nVersion 2.0\n', 'README.md': 'not a licence' }) },
      { id: 'b', name: 'beta', version: '2.1.0', license: 'MIT', manifest_path: crate('beta', '2.1.0', { 'license.txt': mit }) },
      { id: 'c', name: 'gamma', version: '0.3.0', license: 'BSD-3-Clause', manifest_path: crate('gamma', '0.3.0', {}) },
      { id: 'other', name: 'linux-only', version: '1.0.0', license: 'MIT', manifest_path: crate('linux-only', '1.0.0', { LICENSE: mit }) },
    ],
    resolve: { root: 'app', nodes: [{ id: 'app' }, { id: 'a' }, { id: 'b' }, { id: 'c' }] },
  };
  return { dir, metadata };
}

test('rust notices: the crates of the build, their licence files, each text once, never the app itself', (t) => {
  const { dir, metadata } = fixture(t);
  const crates = crateNotices(metadata);
  assert.deepEqual(crates.map(({ name }) => name), ['alpha', 'beta', 'gamma'], 'the app and crates outside the target build are left out');
  assert.deepEqual(crates[0].files.map(({ name }) => name), ['LICENSE-APACHE', 'LICENSE-MIT']);
  assert.deepEqual(crates[2].files, []);
  const text = formatNotices(crates);
  assert.match(text, /^alpha 1\.0\.0: MIT OR Apache-2\.0 <https:\/\/example\.com\/alpha>$/m);
  assert.match(text, /^gamma 0\.3\.0: BSD-3-Clause \(no licence file in the crate package\)$/m);
  assert.equal(text.match(/Copyright \(c\) The Example Authors/g).length, 1, 'the same MIT text is printed once');
  assert.match(text, /Used by: alpha 1\.0\.0 \(LICENSE-MIT\), beta 2\.1\.0 \(license\.txt\)/);
  assert.ok(!text.includes('\r'));
  assert.ok(!text.includes('cairn-desktop'));
  const out = join(dir, 'THIRD-PARTY-NOTICES.txt');
  assert.deepEqual(writeRustNotices(out, { metadata }), { crates: 3, withoutFile: ['gamma'] });
  assert.equal(readFileSync(out, 'utf8'), text);
});

test('rust notices: desktop-stage ships THIRD-PARTY-NOTICES.txt, and only a local test stage may go without', () => {
  const stage = readFileSync(new URL('../scripts/desktop-stage.mjs', import.meta.url), 'utf8');
  assert.match(stage, /writeRustNotices\(join\(stage, 'THIRD-PARTY-NOTICES\.txt'\)/);
  assert.match(stage, /'bundle-stage\/THIRD-PARTY-NOTICES\.txt': 'THIRD-PARTY-NOTICES\.txt'/);
  assert.match(stage, /if \(!localNode\) throw new Error\(`Could not write the Rust third-party notices/);
  const workflow = readFileSync(new URL('../.github/workflows/desktop.yml', import.meta.url), 'utf8');
  assert.match(workflow, /scripts\/rust-notices\.mjs --target x86_64-pc-windows-msvc/);
  assert.match(workflow, /THIRD-PARTY-NOTICES\.txt \(Rust crate licences\) is not in/);
});

// With cargo and the registry at hand (the desktop CI job, a developer machine), the real build's list.
test('rust notices: the real locked build lists tauri and serde with their licence files', (t) => {
  try { execFileSync('cargo', ['--version'], { stdio: 'ignore' }); } catch { t.skip('cargo is not installed'); return; }
  let crates;
  try {
    crates = crateNotices(JSON.parse(execFileSync('cargo', ['metadata', '--format-version', '1', '--locked', '--offline', '--manifest-path',
      fileURLToPath(new URL('../desktop/src-tauri/Cargo.toml', import.meta.url)), '--filter-platform', 'x86_64-pc-windows-msvc'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })));
  } catch { t.skip('the crates are not in the local cargo registry (offline)'); return; }
  for (const name of ['tauri', 'serde', 'winreg']) {
    const crate = crates.find((item) => item.name === name);
    assert.ok(crate, `${name} is in the build`);
    assert.ok(crate.files.length > 0, `${name} ships a licence file`);
  }
  assert.ok(!crates.some(({ name }) => name === 'cairn-desktop'));
});
