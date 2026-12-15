import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { appShimDir, cairnOnPath, cairnOnPathFindings } from '../core/install/cairn-on-path.mjs';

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
  assert.match(finding.fix, /npm unlink -g cairn/);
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
