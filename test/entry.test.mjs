import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isEntry, plainWindowsPath, samePath } from '../core/entry.mjs';

test('plainWindowsPath drops the extended-length prefix', () => {
  assert.equal(plainWindowsPath('\\\\?\\E:\\Code\\Cairn\\cairn\\cli\\bin\\cairn.mjs'), 'E:\\Code\\Cairn\\cairn\\cli\\bin\\cairn.mjs');
  assert.equal(plainWindowsPath('\\\\?\\UNC\\srv\\share\\cairn.mjs'), '\\\\srv\\share\\cairn.mjs');
  assert.equal(plainWindowsPath('C:\\x\\cairn.mjs'), 'C:\\x\\cairn.mjs');
  assert.equal(plainWindowsPath('/opt/cairn.mjs'), '/opt/cairn.mjs');
});

test('samePath ignores prefix and case on Windows only', () => {
  assert.ok(samePath('\\\\?\\E:\\Code\\Cairn\\a.mjs', 'e:\\code\\cairn\\A.mjs', 'win32'));
  assert.ok(!samePath('/a/B.mjs', '/a/b.mjs', 'linux'));
});

test('isEntry accepts the app launcher spelling of the script path', () => {
  if (process.platform === 'win32') {
    const script = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
    assert.ok(isEntry(pathToFileURL(script).href, `\\\\?\\${script}`));
    assert.ok(isEntry(pathToFileURL(script).href, script.toUpperCase()));
  } else {
    assert.ok(isEntry('file:///opt/cairn/cli/bin/cairn.mjs', '/opt/cairn/cli/bin/cairn.mjs', 'linux'));
  }
  const cairnUrl = new URL('../cli/bin/cairn.mjs', import.meta.url).href;
  assert.ok(!isEntry(cairnUrl, fileURLToPath(new URL('../cli/bin/brain.mjs', import.meta.url))));
  assert.ok(!isEntry(cairnUrl, undefined));
});

test('the CLI prints its version when run as a script', () => {
  const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [process.platform === 'win32' ? `\\\\?\\${cli}` : cli, '--version'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /\d+\.\d+\.\d+/);
});
