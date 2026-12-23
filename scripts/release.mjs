#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { missingSections } from './release-notes.mjs';
import { applyStory, storyPlan } from './release-story.mjs';
import { mergeFragments, readFragments } from './changelog-fragments.mjs';
import { DESKTOP_VERSION_FILES, USAGE, bumpDesktopText, nextVersion, packsRefusing, releaseChangelog } from './release-version.mjs';
import { parseJson } from '../core/fs/json.mjs';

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

const packagePath = resolve(root, 'package.json');
const packageJson = parseJson(readFileSync(packagePath, 'utf8'));
// patch, minor, major or an explicit version (1.0.0, 1.0.0-rc.1): checked before anything runs.
let next;
try {
  next = nextVersion(packageJson.version, kind);
} catch (error) {
  console.error(error.message === USAGE ? USAGE : `${error.message}\n${USAGE}`);
  process.exit(2);
}
const { version, prerelease } = next;
// Every shipped pack must load on the version being released, and on the final release of a
// pre-release (a range "<1" accepts 1.0.0-rc.1 but refuses 1.0.0).
const refusing = [...new Set([version, version.replace(/-.*$/, '')].flatMap((candidate) => packsRefusing(root, candidate)))];
if (refusing.length) {
  console.error(`Release stopped before any change: these shipped packs refuse Cairn ${version}: ${refusing.join(', ')}. Widen their "cairn" range.`);
  process.exit(1);
}
if (git('branch', '--show-current') !== 'main') throw new Error('Releases must run on the main branch');
if (git('status', '--porcelain')) throw new Error('Working tree must be clean before release');
// Each release ships a documentation site built for it (docs-site/dist, served by the hub at /docs).
if (!existsSync(resolve(root, 'docs-site', 'node_modules', 'astro', 'bin', 'astro.mjs'))) {
  console.error('Release stopped before any change: the documentation build tool is not installed. Run once: npm ci --prefix docs-site (needs the npm registry), then release again.');
  process.exit(1);
}

// Checked before the long test run: the notes must say why to update and what it means for compatibility.
const changelogPath = resolve(root, 'CHANGELOG.md');
// The desktop app proposes each version with these notes; people decide from them whether to update.
const date = new Date().toISOString().slice(0, 10);
// The lines pull requests left in changelog.d/ join the changelog first.
const fragments = readFragments(root);
const released = releaseChangelog(mergeFragments(readFileSync(changelogPath, 'utf8'), fragments), version, date, { missing: missingSections });

// A final release that is not a patch opens What's new and its GitHub page with its story (hub/ui/releases/).
const story = storyPlan(root, version);
if (story.refuse) {
  console.error(story.refuse);
  process.exit(1);
}

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
run(npm, ['test']);
run(npm, ['run', 'lint']);
// Every release keeps the hub within its performance budgets (many brains, notes, agents, a large ledger).
run(npm, ['run', 'stress']);

try {
  git('rev-parse', '--verify', `refs/tags/v${version}`);
  throw new Error(`Tag v${version} already exists`);
} catch (error) {
  if (error.message === `Tag v${version} already exists`) throw error;
}
packageJson.version = version;

writeFileSync(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`);
writeFileSync(changelogPath, released);
if (fragments.length) git('rm', '-q', '--', ...fragments.map((fragment) => fragment.name));

// The desktop app carries the same version: the installer, its updater manifest and the
// tag all name one number.
const desktopFiles = bumpDesktopVersion(version);
const storyFiles = applyStory(story, version, { prerelease });

// Rebuild the site for this version (regenerates the reference pages, including the changelog) and check it.
try {
  run(npm, ['run', 'docs:build']);
  run(npm, ['run', 'docs:check:release']);
} catch (error) {
  console.error('Release stopped: the documentation build or its check failed. Nothing is committed; restore with: git checkout -- . && git clean -fd docs-site');
  throw error;
}

git('add', 'package.json', 'CHANGELOG.md', 'docs-site', ...desktopFiles, ...storyFiles);
git('commit', '-m', `chore: release v${version}${prerelease ? ' (pre-release)' : ''}`);
git('tag', `v${version}`);
console.log(`Released v${version}`);
// .github/workflows/desktop.yml publishes a tag with a pre-release suffix as a GitHub pre-release:
// never marked latest, and its latest.json is not offered to installed apps.
if (prerelease) console.log(`v${version} is a pre-release: it is published as a GitHub pre-release and installed apps are not offered it.`);

function bumpDesktopVersion(next) {
  const changed = [];
  for (const [file] of DESKTOP_VERSION_FILES) {
    const path = resolve(root, file);
    let text;
    try { text = readFileSync(path, 'utf8'); } catch { continue; }
    writeFileSync(path, bumpDesktopText(file, text, next));
    changed.push(file);
  }
  return changed;
}
