#!/usr/bin/env node
// The app's Preview channel: people who turn on "Preview versions" in the app's tray menu are offered
// test builds of pull requests and release candidates before a final release, as updates, with the
// same signature checks as final releases. Installed apps on the default (Stable) channel never see
// them: they read releases/latest/download/latest.json, and GitHub's "latest" is never a pre-release.
//
// The channel is one GitHub pre-release on tag `preview` (never latest) whose only asset is the
// latest.json that preview apps read. desktop.yml replaces it after each test build of a same-repository
// pull request, each release candidate and each final release, only when the new version is higher.
// test-builds-cleanup.yml repoints it at the last final release when the test build it named is gone.
//
//   node scripts/preview-channel.mjs version --base <x.y.z[-pre]> --run <n> --pr <n>
//   node scripts/preview-channel.mjs notes --pr <n> [--title <text>] [--changelog <path>]
//   node scripts/preview-channel.mjs publish --repo <owner/name> --manifest <latest.json>
//   node scripts/preview-channel.mjs repair --repo <owner/name>
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { versionSection } from '../core/release/notes.mjs';

export const PREVIEW_TAG = 'preview';
export const PREVIEW_ASSET = 'latest.json';
export const PREVIEW_NOTES = 'The Preview channel of the Cairn app: test builds of pull requests and release candidates, offered as updates only to apps where *Preview versions* is turned on (tray menu). Not a release: its only file is the update manifest those apps read. Final releases stay the default download.';

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseVersion(text) {
  const match = SEMVER.exec(String(text ?? '').trim().replace(/^v/, ''));
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre: match[4] ? match[4].split('.') : [] };
}

/** Semver precedence: negative when a < b, 0 when equal, positive when a > b. Throws on a non-version. */
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`not a version: ${!x ? a : b}`);
  for (const key of ['major', 'minor', 'patch']) if (x[key] !== y[key]) return x[key] - y[key];
  if (!x.pre.length || !y.pre.length) return (y.pre.length ? 1 : 0) - (x.pre.length ? 1 : 0);
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i += 1) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) { if (Number(p) !== Number(q)) return Number(p) - Number(q); continue; }
    if (pn !== qn) return pn ? -1 : 1;
    if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}

/**
 * The version a test build carries: above the version it starts from, below the next final release.
 * 0.12.2 -> 0.12.3-preview.<run>.pr<n>; 1.0.0-rc.1 -> 1.0.0-rc.1.preview.<run>.pr<n>. The workflow run
 * number only grows, so a newer build is always a higher version.
 */
export function previewVersion(base, run, pr) {
  const v = parseVersion(base);
  if (!v) throw new Error(`not a version: ${base}`);
  if (!/^\d+$/.test(String(run)) || !/^\d+$/.test(String(pr))) throw new Error('run and pull request must be numbers');
  const tail = `preview.${Number(run)}.pr${Number(pr)}`;
  return v.pre.length ? `${v.major}.${v.minor}.${v.patch}-${v.pre.join('.')}.${tail}` : `${v.major}.${v.minor}.${v.patch + 1}-${tail}`;
}

export const isPreviewBuild = (version) => (parseVersion(version)?.pre ?? []).includes('preview');

/** What the update window shows for a test build: which pull request, then the unreleased changes. */
export function previewNotes({ pr, title, changelog }) {
  const head = `**Test build of pull request #${pr}**${title ? `: ${String(title).trim().slice(0, 200)}` : ''}. Not a release: it comes from the Preview channel. Turn *Preview versions* off in the tray menu to go back to the last final release.`;
  const unreleased = changelog ? versionSection(changelog, 'Unreleased') : null;
  return unreleased ? `${head}\n\n${unreleased}` : head;
}

/** Whether `next` should replace the channel's manifest `current` (absent or unreadable: yes). */
export function shouldReplace(current, next) {
  const now = current && typeof current.version === 'string' ? parseVersion(current.version) : null;
  if (!now) return true;
  return compareVersions(next.version, current.version) > 0;
}

/** The test build a manifest points at (`test-pr-<n>`), or null for a release. */
export function testBuildTag(manifest) {
  const url = Object.values(manifest?.platforms ?? {})[0]?.url ?? '';
  return /\/releases\/download\/(test-pr-\d+)\//.exec(url)?.[1] ?? null;
}

// ---- GitHub, through the gh CLI (the workflows' token) ----

function gh(args, { allowFail = false } = {}) {
  try {
    return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    if (allowFail) return null;
    throw new Error(`gh ${args.slice(0, 3).join(' ')} failed: ${(error.stderr || error.message || '').toString().trim()}`);
  }
}

function readChannel(repo, dir) {
  if (gh(['release', 'download', PREVIEW_TAG, '--repo', repo, '--pattern', PREVIEW_ASSET, '--dir', dir, '--clobber'], { allowFail: true }) === null) return null;
  try { return JSON.parse(readFileSync(join(dir, PREVIEW_ASSET), 'utf8')); } catch { return null; }
}

function writeChannel(repo, manifest, dir) {
  const file = join(dir, 'upload', PREVIEW_ASSET);
  mkdirSync(join(dir, 'upload'), { recursive: true });
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  if (gh(['release', 'view', PREVIEW_TAG, '--repo', repo, '--json', 'tagName'], { allowFail: true }) === null) {
    gh(['release', 'create', PREVIEW_TAG, '--repo', repo, '--prerelease', '--latest=false', '--title', 'Preview channel (test builds)', '--notes', PREVIEW_NOTES, file]);
  } else {
    gh(['release', 'upload', PREVIEW_TAG, file, '--repo', repo, '--clobber']);
  }
}

function publish(repo, manifestPath) {
  const next = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (!parseVersion(next.version)) throw new Error(`${manifestPath} has no version`);
  const dir = mkdtempSync(join(tmpdir(), 'cairn-preview-'));
  try {
    const current = readChannel(repo, dir);
    if (!shouldReplace(current, next)) return `kept ${current.version} (not lower than ${next.version})`;
    writeChannel(repo, next, dir);
    return `preview channel now offers ${next.version}${current?.version ? ` (was ${current.version})` : ''}`;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

function repair(repo) {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-preview-'));
  try {
    const current = readChannel(repo, dir);
    const tag = testBuildTag(current);
    if (!tag) return `nothing to do (${current?.version ?? 'no manifest'})`;
    if (gh(['release', 'view', tag, '--repo', repo, '--json', 'tagName'], { allowFail: true }) !== null) return `nothing to do (${tag} is still there)`;
    gh(['release', 'download', '--repo', repo, '--pattern', PREVIEW_ASSET, '--dir', join(dir, 'stable'), '--clobber']);
    const stable = JSON.parse(readFileSync(join(dir, 'stable', PREVIEW_ASSET), 'utf8'));
    writeChannel(repo, stable, dir);
    return `${tag} is gone: preview channel back on the last final release ${stable.version}`;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

function main(argv) {
  const [command, ...rest] = argv;
  const option = (name) => { const at = rest.indexOf(name); return at === -1 ? null : rest[at + 1]; };
  switch (command) {
    case 'version': return previewVersion(option('--base'), option('--run'), option('--pr'));
    case 'notes': {
      const path = option('--changelog') ? resolve(option('--changelog')) : fileURLToPath(new URL('../CHANGELOG.md', import.meta.url));
      let changelog = null;
      try { changelog = readFileSync(path, 'utf8'); } catch { /* notes without the changelog */ }
      return previewNotes({ pr: option('--pr'), title: option('--title') ?? process.env.PR_TITLE ?? '', changelog });
    }
    case 'publish': return publish(option('--repo'), option('--manifest'));
    case 'repair': return repair(option('--repo'));
    default: throw new Error('usage: node scripts/preview-channel.mjs version|notes|publish|repair ...');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.stdout.write(`${main(process.argv.slice(2))}\n`); } catch (error) { console.error(error.message); process.exit(1); }
}
