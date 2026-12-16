import assert from 'node:assert/strict';
import { win32 } from 'node:path';

const { join } = win32;
import test from 'node:test';
import { appShimDir, cairnOnPath, cairnOnPathFindings, launcherTargetOf, npmPackageOf } from '../core/install/cairn-on-path.mjs';

const LOCAL = join('C', 'Users', 'me', 'AppData', 'Local');
const SHIM = join(LOCAL, 'Cairn', 'bin');
const NPM = join('C', 'Users', 'me', 'AppData', 'Roaming', 'npm');
const env = (path) => ({ LOCALAPPDATA: LOCAL, PATH: path, PATHEXT: '.EXE;.CMD' });
const files = (...paths) => (p) => paths.includes(p);

test('an older cairn before the app launcher on PATH is reported (new commands "Unknown", old MCP server)', () => {
  const result = cairnOnPath({ env: env(`${NPM};${SHIM}`), platform: 'win32', exists: files(join(NPM, 'cairn.cmd'), join(NPM, 'cairn.ps1'), join(SHIM, 'cairn.cmd')) });
  assert.equal(result.status, 'shadowed');
  assert.equal(result.path, join(NPM, 'cairn.ps1'), 'PowerShell runs cairn.ps1 first');
  assert.equal(result.appShim, join(SHIM, 'cairn.cmd'));
  const [finding] = cairnOnPathFindings(result);
  assert.equal(finding.rule, 'cairn-shadowed');
  assert.equal(finding.severity, 'warn');
  assert.match(finding.fix, /npm ls -g --depth=0/, 'no package name known: says how to find it');
});

test('the doctor names the npm package behind the older cairn (npm uninstall -g cairn said "up to date")', () => {
  const cmd = '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%_prog%"  "%dp0%\\node_modules\\c.a.i.r.n\\cli\\bin\\cairn.mjs" %*\r\n';
  assert.equal(npmPackageOf(cmd), 'c.a.i.r.n');
  assert.equal(npmPackageOf('exec node "$basedir/node_modules/@scope/cairn-cli/bin/cairn.mjs" "$@"'), '@scope/cairn-cli');
  assert.equal(npmPackageOf('nothing here'), null);
  const result = cairnOnPath({ env: env(`${NPM};${SHIM}`), platform: 'win32', exists: files(join(NPM, 'cairn.cmd'), join(SHIM, 'cairn.cmd')), read: () => cmd });
  assert.equal(result.npmPackage, 'c.a.i.r.n');
  assert.match(cairnOnPathFindings(result)[0].fix, /npm uninstall -g c\.a\.i\.r\.n/);
});

test('the app launcher first, no app, nothing on PATH, other platforms', () => {
  assert.equal(cairnOnPath({ env: env(`${SHIM};${NPM}`), platform: 'win32', exists: files(join(SHIM, 'cairn.cmd'), join(NPM, 'cairn.cmd')) }).status, 'app');
  assert.equal(cairnOnPath({ env: env(`"${SHIM}\\"`), platform: 'win32', exists: files(join(SHIM, 'cairn.cmd')) }).status, 'app', 'quotes and a trailing slash');
  assert.equal(cairnOnPath({ env: env(NPM), platform: 'win32', exists: files(join(NPM, 'cairn.cmd')) }).status, 'other');
  assert.equal(cairnOnPath({ env: env(''), platform: 'win32', exists: () => false }).status, 'absent');
  assert.equal(appShimDir({ env: { LOCALAPPDATA: LOCAL }, platform: 'linux' }), null);
  assert.deepEqual(cairnOnPathFindings({ status: 'other' }), []);
  assert.equal(cairnOnPath({ env: { PATH: '/usr/local/bin' }, platform: 'linux', exists: files('/usr/local/bin/cairn') }).status, 'other');
});

test('a hand-written launcher to an old clone is named, with the files to delete (npm does not know it)', () => {
  const cmd = '@ECHO OFF\r\nnode "C:\\Users\\me\\Repos\\cairn\\cli\\bin\\cairn.mjs" %*\r\n';
  assert.equal(launcherTargetOf(cmd), 'C:\\Users\\me\\Repos\\cairn\\cli\\bin\\cairn.mjs');
  assert.equal(launcherTargetOf('"%dp0%\\node_modules\\cairn\\cli\\bin\\cairn.mjs"'), null);
  const result = cairnOnPath({ env: env(`${NPM};${SHIM}`), platform: 'win32', exists: files(join(NPM, 'cairn.cmd'), join(SHIM, 'cairn.cmd')), read: () => cmd });
  assert.equal(result.npmPackage, null);
  assert.match(cairnOnPathFindings(result)[0].fix, /hand-written launcher .*Repos.*cairn\.mjs.*Delete the `cairn` launchers/);
});

test('cairn absent from PATH: an info finding that says to open a new terminal, with the full path, when the app launcher exists', () => {
  const [withApp] = cairnOnPathFindings({ status: 'absent', appShim: 'C:\\Users\\u\\AppData\\Local\\Cairn\\bin\\cairn.cmd' });
  assert.equal(withApp.rule, 'cairn-absent');
  assert.equal(withApp.severity, 'info');
  assert.match(withApp.fix, /Open a new terminal.*AppData\\Local\\Cairn\\bin\\cairn\.cmd" --version/);
  assert.match(withApp.message, /AI tools are not affected/);
  assert.deepEqual(cairnOnPathFindings({ status: 'absent', appShim: null }), [], 'a clone without the app: doctor prints its own line');
});
