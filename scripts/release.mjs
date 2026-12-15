#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { missingSections } from './release-notes.mjs';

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
// Each release ships a documentation site built for it (docs-site/dist, served by the hub at /docs).
if (!existsSync(resolve(root, 'docs-site', 'node_modules', 'astro', 'bin', 'astro.mjs'))) {
  console.error('Release stopped before any change: the documentation build tool is not installed. Run once: npm ci --prefix docs-site (needs the npm registry), then release again.');
  process.exit(1);
}

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
run(npm, ['test']);
run(npm, ['run', 'lint']);
// Every release keeps the hub within its performance budgets (many brains, notes, agents, a large ledger).
run(process.execPath, ['scripts/hub-stress.mjs', '--preset', 'ci']);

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
// The desktop app proposes each version with these notes; people decide from them whether to update.
const missing = missingSections(unreleased[1]);
if (missing.length) throw new Error(`CHANGELOG.md Unreleased section needs ${missing.map((title) => `"### ${title}"`).join(' and ')}: why this version is worth installing, and what it means for brains, packs and settings (see CONTRIBUTING.md, Releases)`);
const date = new Date().toISOString().slice(0, 10);
const released = changelog.replace(
  /^## \[Unreleased\]\r?\n[\s\S]*?(?=^## \[)/m,
  `## [Unreleased]\n\n## [${version}] - ${date}\n\n${unreleased[1].trim()}\n\n`,
);
writeFileSync(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`);
writeFileSync(changelogPath, released);

// The desktop app carries the same version: the installer, its updater manifest and the
// tag all name one number.
const desktopFiles = bumpDesktopVersion(version);

// Rebuild the site for this version (regenerates the reference pages, including the changelog) and check it.
try {
  run(npm, ['run', 'docs:build']);
  run(npm, ['run', 'docs:check:release']);
} catch (error) {
  console.error('Release stopped: the documentation build or its check failed. Nothing is committed; restore with: git checkout -- . && git clean -fd docs-site');
  throw error;
}

git('add', 'package.json', 'CHANGELOG.md', 'docs-site', ...desktopFiles);
git('commit', '-m', `chore: release v${version}`);
git('tag', `v${version}`);
console.log(`Released v${version}`);

function bumpDesktopVersion(next) {
  const files = [
    ['desktop/src-tauri/tauri.conf.json', /("version":\s*")\d+\.\d+\.\d+(")/],
    ['desktop/src-tauri/Cargo.toml', /^(version\s*=\s*")\d+\.\d+\.\d+(")/m],
    ['desktop/src-tauri/Cargo.lock', /(name = "cairn-desktop"\r?\nversion = ")\d+\.\d+\.\d+(")/],
  ];
  const changed = [];
  for (const [file, pattern] of files) {
    const path = resolve(root, file);
    let text;
    try { text = readFileSync(path, 'utf8'); } catch { continue; }
    if (!pattern.test(text)) throw new Error(`Cannot find the version in ${file}`);
    writeFileSync(path, text.replace(pattern, `$1${next}$2`));
    changed.push(file);
  }
  return changed;
}
