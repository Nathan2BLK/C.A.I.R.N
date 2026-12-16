import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runAction } from '../core/hub/actions.mjs';
import { openSupportReport, supportOpenPlan } from '../core/support/open.mjs';

const FILE = 'cairn-report-2026-12-16T21-57-42-314Z.json';
function home(t) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-support-open-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'support'), { recursive: true });
  writeFileSync(join(root, 'support', FILE), '{}\n');
  return root;
}

test('support-open: the folder with the file selected, or the file, per system; never a shell', (t) => {
  const root = home(t);
  const path = join(root, 'support', FILE);
  assert.deepEqual(supportOpenPlan(root, { file: FILE, open: 'folder' }, { platform: 'win32' }).args, [`/select,"${path}"`]);
  assert.equal(supportOpenPlan(root, { file: FILE, open: 'file' }, { platform: 'win32' }).verbatim, true);
  assert.deepEqual(supportOpenPlan(root, { file: FILE, open: 'folder' }, { platform: 'darwin' }).args, ['-R', path]);
  assert.deepEqual(supportOpenPlan(root, { file: FILE, open: 'folder' }, { platform: 'linux' }).args, [join(root, 'support')]);
  const calls = [];
  const result = openSupportReport(root, { file: FILE, open: 'file' }, {
    platform: 'linux', resolve: (name) => `/usr/bin/${name}`,
    spawnProcess: (program, args, options) => { calls.push({ program, args, options }); return { on() {}, unref() {} }; },
  });
  assert.equal(result.path, path);
  assert.equal(calls.length, 1);
  assert.deepEqual([calls[0].program, calls[0].args, calls[0].options.shell], ['/usr/bin/xdg-open', [path], false]);
});

test('support-open: only a report file name in the support folder', (t) => {
  const root = home(t);
  for (const file of ['../config.json', '..\\config.json', 'notes.json', `sub/${FILE}`, 'cairn-report-x".json', '', null]) {
    assert.throws(() => supportOpenPlan(root, { file, open: 'file' }), /support report/, String(file));
  }
  assert.throws(() => supportOpenPlan(root, { file: FILE, open: 'run' }), /open must be/);
  assert.throws(() => supportOpenPlan(root, { file: 'cairn-report-2020-01-01T00-00-00-000Z.json', open: 'file' }), /not in the support folder/);
});

test('support-open: the hub action previews, opens through the seam and answers 404 for a gone file', async (t) => {
  const root = home(t);
  const opened = [];
  const hub = { home: root, data: {}, supportOpen: { platform: 'darwin', resolve: (name) => `/usr/bin/${name}`, spawnProcess: (program, args) => { opened.push([program, args]); return { on() {}, unref() {} }; } } };
  const preview = await runAction('support-open', { file: FILE, open: 'folder', preview: true }, hub);
  assert.equal(preview.data.preview, true);
  assert.deepEqual(opened, []);
  const done = await runAction('support-open', { file: FILE, open: 'folder' }, hub);
  assert.equal(done.data.result.open, 'folder');
  assert.deepEqual(opened, [['/usr/bin/open', ['-R', join(root, 'support', FILE)]]]);
  await assert.rejects(runAction('support-open', { file: 'cairn-report-2020-01-01T00-00-00-000Z.json', open: 'file' }, hub), (error) => error.status === 404);
  await assert.rejects(runAction('support-open', { file: '../x.json', open: 'file' }, hub), (error) => error.status === 400);
  await assert.rejects(runAction('support-open', { file: FILE, open: 'file', extra: 1 }, hub), (error) => error.status === 400);
});
