import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  brainOnPath, brainOnPathFindings, vaultContractFindings, vaultContractLegacyLines,
} from '../core/brain/legacy.mjs';
import { doctorReport } from '../core/doctor.mjs';

function fakePath(t) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-brain-path-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = (name) => {
    const path = join(root, name);
    mkdirSync(path, { recursive: true });
    return path;
  };
  return { root, dir };
}

const legacyShim = '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\brain-cli\\scripts\\brain.mjs" %*\r\n';
const cairnShim = '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\cairn\\cli\\bin\\brain.mjs" %*\r\n';

test('brain on PATH: the first hit decides, in PATH then PATHEXT order', (t) => {
  const { dir } = fakePath(t);
  const legacy = dir('npm');
  const cairn = dir('cairn');
  const other = dir('other');
  const empty = dir('empty');
  writeFileSync(join(legacy, 'brain.cmd'), legacyShim);
  writeFileSync(join(cairn, 'brain.cmd'), cairnShim);
  writeFileSync(join(other, 'brain.exe'), 'MZ binary');
  const win = (...dirs) => brainOnPath({ env: { PATH: dirs.join(';'), PATHEXT: '.COM;.EXE;.BAT;.CMD' }, platform: 'win32' });
  const first = (result) => ({ status: result.status, path: result.path });
  assert.deepEqual(first(win(empty, legacy, cairn)), { status: 'legacy', path: join(legacy, 'brain.cmd') });
  assert.deepEqual(win(empty, legacy, cairn).candidates.map(({ status }) => status), ['legacy', 'cairn'], 'every candidate is classified');
  assert.deepEqual(first(win(cairn, legacy)), { status: 'cairn', path: join(cairn, 'brain.cmd') });
  assert.equal(win(other).status, 'other');
  assert.deepEqual(win(empty), { status: 'absent', path: null, candidates: [] });
  assert.equal(brainOnPath({ env: { PATH: '' }, platform: 'win32' }).status, 'absent');
  writeFileSync(join(other, 'brain'), '#!/bin/sh\nexec node "$basedir/../lib/node_modules/brain-cli/scripts/brain.mjs" "$@"\n');
  assert.equal(brainOnPath({ env: { PATH: other }, platform: 'linux' }).status, 'legacy');

  const [finding] = brainOnPathFindings(win(legacy));
  assert.equal(finding.rule, 'brain-on-path');
  assert.equal(finding.severity, 'warn');
  assert.match(finding.message, /legacy brain-cli/);
  assert.match(finding.fix, /never give agents bare `brain` commands/);
  assert.deepEqual(brainOnPathFindings(win(cairn)), []);
  assert.equal(brainOnPathFindings(win(other))[0].severity, 'info');
});

test('brain on PATH: quoted entries, PowerShell order (.ps1, PATHEXT, extensionless) and every candidate reported', (t) => {
  const { dir } = fakePath(t);
  const npm = dir('npm dir');
  const later = dir('later');
  writeFileSync(join(npm, 'brain.ps1'), '#!/usr/bin/env pwsh\n& node "$basedir/node_modules/brain-cli/scripts/brain.mjs" $args\n');
  writeFileSync(join(npm, 'brain.cmd'), legacyShim);
  writeFileSync(join(npm, 'brain'), '#!/bin/sh\nexec node "$basedir/node_modules/brain-cli/scripts/brain.mjs" "$@"\n');
  writeFileSync(join(later, 'brain.cmd'), cairnShim);
  const result = brainOnPath({ env: { PATH: ` "${npm}" ;${later};""`, PATHEXT: '.COM;.EXE;.BAT;.CMD' }, platform: 'win32' });
  assert.equal(result.status, 'legacy');
  assert.equal(result.path, join(npm, 'brain.ps1'), 'PowerShell runs the .ps1 shim first');
  assert.deepEqual(result.candidates.map(({ path, status, runnable }) => [path, status, runnable]), [
    [join(npm, 'brain.ps1'), 'legacy', true],
    [join(npm, 'brain.cmd'), 'legacy', true],
    [join(npm, 'brain'), 'legacy', false],
    [join(later, 'brain.cmd'), 'cairn', true],
  ]);
  const findings = brainOnPathFindings(result);
  assert.deepEqual(findings.map(({ severity }) => severity), ['warn', 'info']);
  assert.match(findings[1].message, /brain\.cmd \[legacy\].*brain \[legacy, not run by Windows\].*later.brain\.cmd \[cairn\]/);
});

test('vault contract: bare legacy brain commands are flagged by line, marked legacy lines are not', (t) => {
  const { dir } = fakePath(t);
  const vault = dir('vault');
  writeFileSync(join(vault, 'AGENTS.md'), [
    '# Vault contract',
    'Agents read with `brain search <query>` first.',
    'From a shell use `cairn brain search <query>`.',
    'Mark ingested pages with `brain ingest done`.',
    'Run `brain doctor` (legacy, until ported).',
    'Use brain_search and brain_get.',
  ].join('\r\n'));
  const result = vaultContractLegacyLines(vault);
  assert.deepEqual(result.lines, [2, 4]);
  const [finding] = vaultContractFindings(result);
  assert.equal(finding.rule, 'vault-contract-legacy-cli');
  assert.match(finding.message, /2 line\(s\) \(2, 4\)/);
  assert.doesNotMatch(finding.message, /ingest|search/, 'the finding names lines, not content');
  assert.equal(vaultContractLegacyLines(dir('no-contract')), null);
  assert.deepEqual(vaultContractFindings(null), []);
});

test('doctor: brain on PATH and the vault contract are findings in the report', (t) => {
  const { root, dir } = fakePath(t);
  const npm = dir('npm');
  writeFileSync(join(npm, process.platform === 'win32' ? 'brain.cmd' : 'brain'), legacyShim);
  const vault = dir('vault');
  writeFileSync(join(vault, 'AGENTS.md'), 'Search with `brain search x`.\n');
  const report = doctorReport({ home: join(root, '.cairn'), vault, env: { PATH: npm, PATHEXT: '.CMD' } });
  assert.equal(report.brainOnPath.status, 'legacy');
  const rules = report.findings.map(({ check, rule }) => `${check}:${rule}`);
  assert.ok(rules.includes('brain:brain-on-path'), rules.join(', '));
  assert.ok(rules.includes('vault:vault-contract-legacy-cli'), rules.join(', '));
});
