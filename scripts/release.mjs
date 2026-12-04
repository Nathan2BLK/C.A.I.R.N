#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const kind = process.argv[2];

function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function run(command, args) {
  execFileSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32' && command.endsWith('.cmd'),
  });
}

if (!['patch', 'minor'].includes(kind)) {
  console.error('Usage: npm run release -- <patch|minor>');
  process.exit(2);
}
if (git('branch', '--show-current') !== 'main') throw new Error('Releases must run on the main branch');
if (git('status', '--porcelain')) throw new Error('Working tree must be clean before release');

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
run(npm, ['test']);
run(npm, ['run', 'lint']);

const packagePath = resolve(root, 'package.json');
const packageJson = JSON.parse(readFileSync(packagePath, 'utf8'));
const match = packageJson.version.match(/^(\d+)\.(\d+)\.(\d+)$/);
if (!match) throw new Error(`Unsupported package version: ${packageJson.version}`);
const version = kind === 'minor'
  ? `${match[1]}.${Number(match[2]) + 1}.0`
  : `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
try {
  git('rev-parse', '--verify', `refs/tags/v${version}`);
  throw new Error(`Tag v${version} already exists`);
} catch (error) {
  if (error.message === `Tag v${version} already exists`) throw error;
}
packageJson.version = version;

const changelogPath = resolve(root, 'CHANGELOG.md');
const changelog = readFileSync(changelogPath, 'utf8');
const unreleased = changelog.match(/^## \[Unreleased\]\r?\n([\s\S]*?)(?=^## \[)/m);
if (!unreleased) throw new Error('CHANGELOG.md must contain an Unreleased section');
if (!unreleased[1].trim()) throw new Error('CHANGELOG.md Unreleased section is empty');
const date = new Date().toISOString().slice(0, 10);
const released = changelog.replace(
  /^## \[Unreleased\]\r?\n[\s\S]*?(?=^## \[)/m,
  `## [Unreleased]\n\n## [${version}] - ${date}\n\n${unreleased[1].trim()}\n\n`,
);
writeFileSync(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`);
writeFileSync(changelogPath, released);

git('add', 'package.json', 'CHANGELOG.md');
git('commit', '-m', `chore: release v${version}`);
git('tag', `v${version}`);
console.log(`Released v${version}`);
