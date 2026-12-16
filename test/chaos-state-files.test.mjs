// Chaos suite, state-file matrix: every JSON state file Cairn keeps under ~/.cairn, times every way it is
// found damaged in the field (missing, empty, spaces, BOM, cut in half, `null`, an array, fields of the
// wrong type, 5 MB, keys from a newer Cairn, read-only, a folder in its place), read by every command that
// reads it. Each scenario starts from a real home installed by `cairn setup --yes`.
//
// For every call: no stack trace, an exit code in the documented set (0, 1, 2), `--json` prints JSON on
// stdout; for content Cairn cannot use, the file or a rule is named by at least one reader; and no
// read-only command ever changes the file (hash before and after).
import assert from 'node:assert/strict';
import { basename, join } from 'node:path';
import { after, before, test } from 'node:test';

import { runCliBatch, STACK_TRACE } from './support/cli-batch.mjs';
import { CORRUPTIONS, STATE_FILES, corrupt, hashPath, makeTemplate } from './support/chaos-home.mjs';

const BASE = [['doctor'], ['doctor', '--json'], ['brief', '--json']];
// The read-only commands that read each file, on top of BASE.
const READERS = {
  config: [['install', '--dry-run'], ['check'], ['config', 'list'], ['config', 'get', 'vault'], ['service', 'status'], ['changelog'], ['brief'], ['usage', 'report'], ['statusline']],
  'packs-lock': [['install', '--dry-run'], ['check'], ['config', 'list'], ['pack', 'list']],
  'install-manifest': [['install', '--dry-run'], ['verify', '--json'], ['uninstall', '--json'], ['doctor', '--fix', '--json']],
  'hub-settings': [['service', 'status', '--json']],
  maintenance: [['service', 'status', '--json'], ['brief']],
  'maintenance-state': [['service', 'status', '--json'], ['brief'], ['doctor', '--report', '--json']],
  'log-config': [['logs', 'status', '--json']],
  service: [['service', 'status'], ['service', 'status', '--json']],
  'hub-sessions': [['usage', 'report']],
  'changelog-seen': [['changelog'], ['changelog', '--json'], ['brief']],
  'app-update-request': [['brief']],
  'audit-latest': [['statusline'], ['brief']],
  'pack-updates': [['brief'], ['pack', 'list']],
  'github-quota': [['usage', 'report']],
  proposal: [['propose', 'list', '--json'], ['propose', 'list'], ['statusline']],
  'usage-ledger': [['usage', 'report'], ['usage', 'report', '--json'], ['statusline']],
  'brains-registry-copy': [['brain', 'list', '--json']],
};

// A file or rule named in the output: the file's name, its folder-qualified path, or a rule that names it.
const named = (file, output) => output.includes(file.path) || output.includes(file.path.split('/').pop());

// Cairn tolerates these on purpose, without a word: caches it rebuilds and requests it only acts on.
// Each is documented where the file is read (see the comment next to the reader).
const SILENT_OK = new Set([
  'hub-sessions', // core/hub/usage.mjs: a summary cache, rebuilt on the next read
  'app-update-request', // core/install/update.mjs: a one-shot request the desktop app consumes
]);

// The untouched file: what a BOM-prefixed copy must read like.
const VALID = { id: 'valid', content: (file, valid) => (file.jsonl ? `${valid.map((row) => JSON.stringify(row)).join('\n')}\n` : `${JSON.stringify(valid, null, 2)}\n`) };

// Output with the scenario's own folder, dates and durations taken out, to compare two scenarios.
// Windows prints the root in several spellings (8.3 short or long, JSON-escaped): the box's own folder name
// is the only part that differs between two boxes.
const normal = (box, text) => text.split(box.root).join('<root>').split(basename(box.root)).join('<box>')
  .replace(/\d{4}-\d\d-\d\dT[\d:.-]+Z/g, '<time>').replace(/\b\d+(\.\d+)? ?ms\b/g, '<ms>');

let world;
const scenarios = [];

before(async () => {
  world = await makeTemplate();
  const calls = [];
  for (const file of STATE_FILES) {
    for (const corruption of [VALID, ...CORRUPTIONS]) {
      // Folder names of one length: doctor's table is as wide as the longest path.
      const box = world.copy(`s${String(scenarios.length).padStart(4, '0')}`);
      const valid = world.valid(file, box);
      const path = corrupt(box, file, corruption, valid);
      const commands = [...BASE, ...(READERS[file.id] ?? [])];
      const scenario = { file, corruption, box, path, before: hashPath(path), first: calls.length, count: commands.length };
      for (const args of commands) calls.push({ args, root: box.root, home: box.home, timeoutMs: 30_000 });
      scenarios.push(scenario);
    }
  }
  // The budget grows with the calls: each new state file adds one scenario per corruption (a fixed
  // 170 s, x3 on Windows, was passed once logs/config.json joined the list).
  const workers = 4;
  const results = await runCliBatch(calls, { workers, timeoutMs: Math.max(170_000, Math.ceil(calls.length / workers) * 1_000) });
  for (const scenario of scenarios) {
    scenario.results = results.slice(scenario.first, scenario.first + scenario.count);
    scenario.after = hashPath(scenario.path);
  }
});

after(() => world?.cleanup());

/** Open items owned by another thread (brain registry): `todo` with the note, never skipped silently. */
const TODO = new Map([
]);

function firstDifference(a, b) {
  let at = 0;
  while (at < a.length && a[at] === b[at]) at += 1;
  return `${JSON.stringify(a.slice(Math.max(0, at - 60), at + 60))} vs ${JSON.stringify(b.slice(Math.max(0, at - 60), at + 60))}`;
}

function problems(scenario) {
  const found = [];
  const { file, corruption } = scenario;
  for (const result of scenario.results) {
    const label = `${result.args.join(' ')}`;
    const output = `${result.stdout}\n${result.stderr}`;
    if (result.crash.length) found.push(`${label}: crashed: ${result.crash[0].split('\n').slice(0, 3).join(' | ')}`);
    if (STACK_TRACE.test(output)) found.push(`${label}: stack trace: ${output.match(STACK_TRACE)[0].trim()}`);
    if (![0, 1, 2].includes(result.code)) found.push(`${label}: exit ${result.code}`);
    if (result.args.includes('--json')) {
      try { JSON.parse(result.stdout); } catch { found.push(`${label}: --json stdout is not JSON: ${result.stdout.slice(0, 120)}`); }
    }
  }
  if (corruption.id === 'bom') {
    const plain = scenarios.find((item) => item.file === file && item.corruption === VALID);
    scenario.results.forEach((result, index) => {
      const expected = plain.results[index];
      if (normal(scenario.box, `${result.code}\n${result.stdout}`) !== normal(plain.box, `${expected.code}\n${expected.stdout}`)) {
        found.push(`${result.args.join(' ')}: a UTF-8 BOM changes the result (exit ${expected.code} -> ${result.code}): ${firstDifference(normal(plain.box, expected.stdout), normal(scenario.box, result.stdout))}`);
      }
    });
  }
  if (scenario.before !== scenario.after) found.push(`${file.path} was changed by a read-only command`);
  if (corruption.invalid && !SILENT_OK.has(file.id)) {
    const any = scenario.results.some((result) => named(file, `${result.stdout}\n${result.stderr}`));
    if (!any) found.push(`no reader names ${file.path} (${scenario.results.map(({ args }) => args.join(' ')).join('; ')})`);
  }
  return found;
}

for (const file of STATE_FILES) {
  for (const corruption of CORRUPTIONS) {
    const key = `${file.id}/${corruption.id}`;
    const todo = TODO.get(key);
    test(`state file ${file.path} ${corruption.id}: readers stay calm, name the problem, change nothing`, { todo }, () => {
      const scenario = scenarios.find((item) => item.file === file && item.corruption === corruption);
      assert.ok(scenario?.results, 'the scenario ran');
      assert.deepEqual(problems(scenario), []);
    });
  }
}
