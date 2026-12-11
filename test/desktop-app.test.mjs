import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// Static guards on the desktop app (desktop/): the Rust side is tested with cargo in the
// desktop workflow; these checks keep its security settings and version from drifting
// without a Rust toolchain.

const root = fileURLToPath(new URL('..', import.meta.url));
const tauriDir = join(root, 'desktop', 'src-tauri');
const read = (...parts) => readFileSync(join(...parts), 'utf8');
const conf = JSON.parse(read(tauriDir, 'tauri.conf.json'));
const pkg = JSON.parse(read(root, 'package.json'));

test('the desktop app carries the package version', () => {
  assert.equal(conf.version, pkg.version);
  assert.match(read(tauriDir, 'Cargo.toml'), new RegExp(`^version = "${pkg.version.replaceAll('.', '\\.')}"`, 'm'));
  assert.match(read(tauriDir, 'Cargo.lock'), new RegExp(`name = "cairn-desktop"\\r?\\nversion = "${pkg.version.replaceAll('.', '\\.')}"`));
});

test('the desktop window keeps a strict content security policy', () => {
  const csp = conf.app.security.csp;
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|\*/);
  assert.equal(conf.app.security.freezePrototype, true);
  assert.notEqual(conf.app.security.dangerousDisableAssetCspModification, true);
  assert.deepEqual(conf.app.windows, [], 'the window is built in Rust, where navigation is locked');
});

test('the desktop app installs per user and ships no updater key or endpoint in the repo', () => {
  assert.equal(conf.bundle.windows.nsis.installMode, 'currentUser');
  assert.equal(conf.plugins?.updater, undefined, 'the updater is configured at build time, from CI variables');
  assert.equal(conf.bundle.createUpdaterArtifacts, undefined);
});

test('only the bundled start page gets app commands, and only five of them', () => {
  const dir = join(tauriDir, 'capabilities');
  const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
  assert.deepEqual(files, ['default.json']);
  const capability = JSON.parse(read(dir, 'default.json'));
  assert.deepEqual(capability.windows, ['main']);
  assert.equal(capability.remote, undefined, 'no remote origin (the hub page) may call the app');
  assert.deepEqual(capability.permissions.sort(), [
    'allow-get-state',
    'allow-open-download',
    'allow-pick-repo',
    'allow-retry',
    'allow-use-default-repo',
    'core:event:allow-listen',
    'core:event:allow-unlisten',
  ]);
  const cargo = read(tauriDir, 'Cargo.toml');
  assert.doesNotMatch(cargo, /tauri-plugin-shell|tauri-plugin-fs|tauri-plugin-http/, 'no plugin that hands the page a shell, files or network');
});

test('the start page never builds markup from strings', () => {
  const script = read(root, 'desktop', 'ui', 'start.js');
  assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
  const html = read(root, 'desktop', 'ui', 'index.html');
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/, 'no inline script');
  assert.doesNotMatch(html, /\son[a-z]+=/i, 'no inline event handler');
  assert.doesNotMatch(html, /\sstyle=/i, 'no inline style');
});
