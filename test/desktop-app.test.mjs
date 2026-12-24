import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { assessNodeVersion } from '../core/security/node-policy.mjs';
import { download, EXCLUDED_PREFIXES, shippedFiles } from '../scripts/desktop-stage.mjs';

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
  // freezePrototype stays off: it would also freeze the hub page (see the test below).
  assert.notEqual(conf.app.security.dangerousDisableAssetCspModification, true);
  assert.deepEqual(conf.app.windows, [], 'the window is built in Rust, where navigation is locked');
});

test('the desktop app installs per user and ships no updater key or endpoint in the repo', () => {
  assert.equal(conf.bundle.windows.nsis.installMode, 'currentUser');
  assert.equal(conf.plugins?.updater, undefined, 'the updater is configured at build time, from CI variables');
  assert.equal(conf.bundle.createUpdaterArtifacts, undefined);
});

test('only the bundled start page gets app commands, and only three of them', () => {
  const dir = join(tauriDir, 'capabilities');
  const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
  assert.deepEqual(files.sort(), ['default.json', 'update.json']);
  const capability = JSON.parse(read(dir, 'default.json'));
  assert.deepEqual(capability.windows, ['main']);
  assert.equal(capability.remote, undefined, 'no remote origin (the hub page) may call the app');
  assert.deepEqual(capability.permissions.sort(), [
    'allow-export-diagnostics',
    'allow-get-state',
    'allow-retry',
    'core:event:allow-listen',
    'core:event:allow-unlisten',
  ]);
  const cargo = read(tauriDir, 'Cargo.toml');
  assert.doesNotMatch(cargo, /tauri-plugin-shell|tauri-plugin-fs|tauri-plugin-http|tauri-plugin-dialog/, 'no plugin that hands the page a shell, files or network');
});

test('the app pages never build markup from strings', () => {
  for (const [page, script] of [['index.html', 'start.js'], ['update.html', 'update.js']]) {
    assert.doesNotMatch(read(root, 'desktop', 'ui', script), /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/, script);
    const html = read(root, 'desktop', 'ui', page);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/, `${page}: no inline script`);
    assert.doesNotMatch(html, /\son[a-z]+=/i, `${page}: no inline event handler`);
    assert.doesNotMatch(html, /\sstyle=/i, `${page}: no inline style`);
  }
});

test('updates are proposed, never imposed: the update window only reads, installs on a click, puts off or skips, switches the channel', () => {
  const capability = JSON.parse(read(tauriDir, 'capabilities', 'update.json'));
  assert.deepEqual(capability.windows, ['update']);
  assert.equal(capability.remote, undefined);
  assert.deepEqual(capability.permissions.sort(), [
    'allow-check-update', 'allow-get-compat', 'allow-get-update', 'allow-install-update', 'allow-later-update', 'allow-open-releases', 'allow-set-update-channel', 'allow-skip-update',
    'core:event:allow-listen', 'core:event:allow-unlisten',
  ]);
  const updates = read(tauriDir, 'src', 'updates.rs');
  // The only call that installs is behind the install_update command (the user's click).
  assert.equal((updates.match(/(?<!deb::)\binstall\(&/g) ?? []).length, 1);
  // A .deb is installed by the same click, from inside that install, and only after its signature is checked.
  assert.equal((updates.match(/deb::install\(/g) ?? []).length, 1);
  assert.equal((updates.match(/return install_deb\(/g) ?? []).length, 1);
  assert.match(updates, /async fn install_deb[\s\S]*?match found\.verify\(&bytes\) \{\s*Ok\(\(\)\) =>[^\n]*deb::install\(&bytes\)/);
  assert.doesNotMatch(read(tauriDir, 'src', 'deb.rs').replace(/^\/\/!.*$/gm, ''), /sudo|zenity|kdialog/, 'only the system asks for the password');
  assert.match(updates, /pub fn install_update[\s\S]*?install\(&app\)/);
  assert.doesNotMatch(updates, /download_and_install/);
  assert.equal(conf.bundle.windows.allowDowngrades, true, 'an older installer may replace a newer version');
});

test('the installer ships Cairn without its tests and tooling, and a pinned, supported Node.js', () => {
  const files = ['cli/bin/cairn.mjs', 'core/hub/server.mjs', 'hub/ui/index.html', 'packs/core/pack.json', 'test/hub.test.mjs', 'docs-site/package.json', 'docs-site/src/content/docs/index.mdx', 'docs-site/dist/index.html', 'desktop/ui/start.js', 'scripts/release.mjs', '.github/workflows/ci.yml'];
  assert.deepEqual(shippedFiles(files), ['cli/bin/cairn.mjs', 'core/hub/server.mjs', 'hub/ui/index.html', 'packs/core/pack.json', 'docs-site/dist/index.html'], 'the built documentation site ships, its sources do not');
  assert.ok(!EXCLUDED_PREFIXES.some((prefix) => ['cli/', 'core/', 'hub/', 'packs/', 'adapters/', 'vault-template/', 'brain-templates/'].includes(prefix)));
  const runtime = JSON.parse(read(root, 'desktop', 'node-runtime.json'));
  assert.equal(assessNodeVersion(runtime.version).supported, true);
  assert.match(runtime.files['win-x64'].sha256, /^[0-9a-f]{64}$/);
  assert.match(runtime.files['linux-x64'].sha256, /^[0-9a-f]{64}$/);
  assert.match(runtime.files['linux-x64'].member, /\/bin\/node$/);
});

test('uninstalling cleans up after the app, but an update does not', () => {
  assert.equal(conf.bundle.windows.nsis.installerHooks, 'windows/hooks.nsh');
  const hooks = read(tauriDir, 'windows', 'hooks.nsh');
  assert.match(hooks, /NSIS_HOOK_PREUNINSTALL[\s\S]*\$UpdateMode <> 1[\s\S]*--uninstall-cleanup/);
  assert.match(hooks, /NSIS_HOOK_PREINSTALL[\s\S]*service stop/);
  // A running node.exe (Cairn's MCP server for an AI tool) blocked updates: every program running from
  // the install folder is stopped, the folder passed through the environment, never in the command text.
  const preinstall = hooks.slice(hooks.indexOf('NSIS_HOOK_PREINSTALL'), hooks.indexOf('!macroend'));
  assert.match(preinstall, /stop-running\.ps1/);
  assert.match(preinstall, /-File "\$PLUGINSDIR\\cairn-stop-running\.ps1" -Folder "\$INSTDIR"/);
  const stop = read(tauriDir, 'windows', 'stop-running.ps1');
  assert.match(stop, /ExecutablePath\.StartsWith\(\$dir, \[StringComparison\]::OrdinalIgnoreCase\)/);
  assert.match(stop, /Stop-Process -Id/);
  const workflow = read(root, '.github', 'workflows', 'desktop.yml');
  assert.match(workflow, /Smoke test an update over a running Cairn/);
});

test('the app window does not freeze Object.prototype: the hub UI (Preact) assigns constructor and stays on placeholders when it is frozen', () => {
  assert.equal(conf.app.security.freezePrototype, false);
});

test('the updater signature carries the version, which the app requires (requireSignedVersion)', () => {
  const stage = readFileSync(join(root, 'scripts', 'desktop-stage.mjs'), 'utf8');
  assert.match(stage, /requireSignedVersion: true/);
  const workflow = readFileSync(join(root, '.github', 'workflows', 'desktop.yml'), 'utf8');
  const signs = workflow.split('\n').filter((line) => line.includes('signer sign'));
  assert.ok(signs.length > 0, 'the workflow signs the installer for the updater');
  for (const line of signs) assert.match(line, /--app-version \$version/, `signed without a version: ${line.trim()}`);
  assert.match(workflow, /`tversion:\$version/, 'the workflow checks the signed version before publishing');
});

// The release step of .github/workflows/desktop.yml (no YAML parser here: the order of the text is
// the order of the commands). A release is created as a draft, gets its assets, is checked, and is
// published last; a pre-release tag is never latest and never gets latest.json.
test('desktop workflow: tags run the Node tests first, and a release is published only once its assets are up', () => {
  const workflow = read(root, '.github', 'workflows', 'desktop.yml');
  const tests = workflow.slice(workflow.indexOf('\n  tests:'), workflow.indexOf('\n  windows:'));
  assert.match(tests, /if: startsWith\(github\.ref, 'refs\/tags\/v'\)/);
  assert.match(tests, /- run: npm test/);
  assert.match(workflow, /needs: \[rust, tests\]/);
  assert.match(workflow, /needs\.tests\.result == 'success' \|\| needs\.tests\.result == 'skipped'/);
  const publish = workflow.slice(workflow.indexOf('- name: Publish on the release'));
  const at = (pattern) => {
    const index = publish.search(pattern);
    assert.notEqual(index, -1, `missing ${pattern}`);
    return index;
  };
  assert.ok(at(/'--draft'/) < at(/gh release upload/), 'created as a draft before the upload');
  assert.ok(at(/gh release upload/) < at(/Assets missing after the upload/), 'the uploaded assets are checked');
  assert.ok(at(/Assets missing after the upload/) < at(/--draft=false --prerelease --latest=false/), 'published only after the check');
  assert.ok(at(/Assets missing after the upload/) < at(/--draft=false --prerelease=false --latest/));
  assert.doesNotMatch(publish.replace(/--latest=false/g, ''), /gh release create[^\n]*--latest/, 'never latest at creation');
  assert.match(publish, /\$prerelease = \$version\.Contains\('-'\)/);
  assert.match(publish, /-not \(\$prerelease -and \$_\.Name -eq 'latest\.json'\)/, 'a pre-release does not carry latest.json');
});

test('desktop stage: a dropped or busy download is tried again, a refusal is not, and the error says why', async () => {
  const answers = (...list) => { const calls = []; return { calls, fetchFn: async (url) => { calls.push(url); const next = list[Math.min(calls.length, list.length) - 1]; if (next instanceof Error) throw next; return next; } }; };
  const waits = [];
  const wait = async (ms) => { waits.push(ms); };
  const bytes = { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode('licence').buffer };
  const late = answers(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }), { ok: false, status: 429 }, bytes);
  assert.equal((await download('https://example.test/a', { fetchFn: late.fetchFn, wait })).toString(), 'licence');
  assert.deepEqual(waits, [2000, 4000]);
  const missing = answers({ ok: false, status: 404 });
  await assert.rejects(download('https://example.test/b', { fetchFn: missing.fetchFn, wait }), /HTTP 404/);
  assert.equal(missing.calls.length, 1);
  const down = answers({ ok: false, status: 503 });
  await assert.rejects(download('https://example.test/c', { fetchFn: down.fetchFn, wait }), /HTTP 503 \(try 4 of 4\)/);
  assert.equal(down.calls.length, 4);
});
