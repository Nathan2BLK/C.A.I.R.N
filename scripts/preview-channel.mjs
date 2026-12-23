#!/usr/bin/env node
// The app's Preview channel: people who turn on "Preview versions" in the app's tray menu are offered
// test builds of pull requests and release candidates before a final release, as updates, with the
// same signature checks as final releases. Installed apps on the default (Stable) channel never see
// them: they read releases/latest/download/latest.json, and GitHub's "latest" is never a pre-release.
//
// The channel is one GitHub pre-release on tag `preview` (never latest) with two update manifests that
// preview apps read: latest.json, the newest test build of a same-repository pull request, signed with
// the preview key that only those apps trust; release.json, the newest release candidate or release,
// signed with the release key. desktop.yml replaces each only when the new version is higher.
// test-builds-cleanup.yml removes latest.json when the test build it names is gone.
//
//   node scripts/preview-channel.mjs version --base <x.y.z[-pre]> --run <n> --pr <n>
//   node scripts/preview-channel.mjs notes --pr <n> [--title <text>] [--changelog <path>]
//   node scripts/preview-channel.mjs publish --repo <owner/name> --manifest <file> --asset latest.json|release.json
//   node scripts/preview-channel.mjs repair --repo <owner/name>
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { versionSection } from '../core/release/notes.mjs';
import { parseJson } from '../core/fs/json.mjs';
import { mergeFragments, readFragments } from './changelog-fragments.mjs';

export const PREVIEW_TAG = 'preview';
export const PREVIEW_ASSET = 'latest.json';
export const RELEASES_ASSET = 'release.json';
export const ASSETS = [PREVIEW_ASSET, RELEASES_ASSET];
export const PREVIEW_NOTES = 'The Preview channel of the Cairn app: test builds of pull requests and release candidates, offered as updates only to apps where *Preview versions* is turned on (tray menu). Not a release: its files are the update manifests those apps read (latest.json: the newest test build, signed with the preview key; release.json: the newest release candidate or release). Final releases stay the default download.';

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
 * 0.12.2 -> 0.12.3-preview.<run>.pr<n>; 1.0.0-rc.1 -> 1.0.0-rc.1.preview.<run>.pr<n>; a manual
 * run on main (pr "main") ends in .main instead. The workflow run
 * number only grows, so a newer build is always a higher version.
 */
export function previewVersion(base, run, pr, { release = false } = {}) {
  const v = parseVersion(base);
  if (!v) throw new Error(`not a version: ${base}`);
  if (!/^\d+$/.test(String(run))) throw new Error('the run must be a number');
  if (String(pr) !== 'main' && !/^\d+$/.test(String(pr))) throw new Error('the pull request must be a number, or main');
  const tail = `preview.${Number(run)}.${String(pr) === 'main' ? 'main' : `pr${Number(pr)}`}`;
  if (release) {
    // A release PR already carries the version it will release. Its test build must rank below that version,
    // or the apps that installed it are never offered the release itself:
    // 1.1.0-rc.3 -> 1.1.0-rc.2.preview..., 1.1.0-rc.1 -> 1.1.0-preview..., 1.1.0 -> 1.1.0-rc.preview... (above every rc.N).
    const core = `${v.major}.${v.minor}.${v.patch}`;
    if (!v.pre.length) return `${core}-rc.${tail}`;
    const [name, n] = v.pre;
    return v.pre.length === 2 && /^\d+$/.test(n) && Number(n) > 1 ? `${core}-${name}.${Number(n) - 1}.${tail}` : `${core}-${tail}`;
  }
  return v.pre.length ? `${v.major}.${v.minor}.${v.patch}-${v.pre.join('.')}.${tail}` : `${v.major}.${v.minor}.${v.patch + 1}-${tail}`;
}

/** Whether a pull request title is the one of the release of `base`: `chore: release v<base>`, then nothing or a space. */
export const isReleaseTitle = (title, base) => `${title ?? ''} `.startsWith(`chore: release v${base} `);

export const isPreviewBuild = (version) => (parseVersion(version)?.pre ?? []).includes('preview');

/** What the update window shows for a test build: which pull request, then the unreleased changes. */
export function previewNotes({ pr, title, changelog }) {
  const what = String(pr) === 'main' ? '**Preview build of main**: everything merged so far, before its release' : `**Test build of pull request #${pr}**${title ? `: ${String(title).trim().slice(0, 200)}` : ''}`;
  const head = `${what}. Not a release: it comes from the Preview channel. Turn *Preview versions* off in the tray menu to go back to the last final release.`;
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

function readChannel(repo, dir, asset) {
  if (gh(['release', 'download', PREVIEW_TAG, '--repo', repo, '--pattern', asset, '--dir', dir, '--clobber'], { allowFail: true }) === null) return null;
  try { return parseJson(readFileSync(join(dir, asset), 'utf8')); } catch { return null; }
}

function writeChannel(repo, manifest, dir, asset) {
  const file = join(dir, 'upload', asset);
  mkdirSync(join(dir, 'upload'), { recursive: true });
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  if (gh(['release', 'view', PREVIEW_TAG, '--repo', repo, '--json', 'tagName'], { allowFail: true }) === null) {
    gh(['release', 'create', PREVIEW_TAG, '--repo', repo, '--prerelease', '--latest=false', '--title', 'Preview channel (test builds)', '--notes', PREVIEW_NOTES, file]);
  } else {
    gh(['release', 'upload', PREVIEW_TAG, file, '--repo', repo, '--clobber']);
  }
}

const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });

/**
 * Puts `next` on the channel unless it already offers that version or a newer one. Two builds can write
 * at the same moment: an upload with --clobber deletes the asset then sends it, so the other build can
 * find it missing (which looks like an empty channel) or be refused ("already exists"). So an empty read
 * is read again, and each write is checked, then tried again from a fresh read.
 */
export async function offer({ read, write, next, tries = 6, wait = (attempt) => pause(attempt * 2000 + Math.random() * 2000) }) {
  let before = null;
  let failure = null;
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    let current = read();
    if (!current) { await wait(attempt); current = read(); }
    if (!shouldReplace(current, next)) {
      return attempt > 1 && current.version === next.version ? { replaced: true, before } : { replaced: false, before: current };
    }
    if (attempt === 1) before = current;
    try {
      write(next);
      failure = null;
      if (!shouldReplace(read(), next)) return { replaced: true, before };
    } catch (error) { failure = error; }
    if (attempt < tries) await wait(attempt);
  }
  throw failure ?? new Error(`the preview channel does not show ${next.version} after ${tries} tries`);
}

async function publish(repo, manifestPath, asset) {
  if (!ASSETS.includes(asset)) throw new Error(`--asset must be one of ${ASSETS.join(', ')}`);
  const next = parseJson(readFileSync(manifestPath, 'utf8'));
  if (!parseVersion(next.version)) throw new Error(`${manifestPath} has no version`);
  const dir = mkdtempSync(join(tmpdir(), 'cairn-preview-'));
  try {
    const { replaced, before } = await offer({
      read: () => readChannel(repo, dir, asset),
      write: (manifest) => writeChannel(repo, manifest, dir, asset),
      next,
    });
    if (!replaced) return `kept ${asset} ${before.version} (not lower than ${next.version})`;
    return `preview channel ${asset} now offers ${next.version}${before?.version ? ` (was ${before.version})` : ''}`;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

function repair(repo) {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-preview-'));
  try {
    const current = readChannel(repo, dir, PREVIEW_ASSET);
    const tag = testBuildTag(current);
    if (!tag) return `nothing to do (${current?.version ?? 'no test build on the channel'})`;
    if (gh(['release', 'view', tag, '--repo', repo, '--json', 'tagName'], { allowFail: true }) !== null) return `nothing to do (${tag} is still there)`;
    // Preview apps then get the newest release (release.json) until the next test build.
    gh(['release', 'delete-asset', PREVIEW_TAG, PREVIEW_ASSET, '--repo', repo, '--yes']);
    return `${tag} is gone: removed it from the preview channel`;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

async function main(argv) {
  const [command, ...rest] = argv;
  const option = (name) => { const at = rest.indexOf(name); return at === -1 ? null : rest[at + 1]; };
  switch (command) {
    case 'version': return previewVersion(option('--base'), option('--run'), option('--pr'), { release: isReleaseTitle(option('--title') ?? process.env.PR_TITLE ?? '', option('--base')) });
    case 'notes': {
      const path = option('--changelog') ? resolve(option('--changelog')) : fileURLToPath(new URL('../CHANGELOG.md', import.meta.url));
      let changelog = null;
      try { changelog = readFileSync(path, 'utf8'); } catch { /* notes without the changelog */ }
      if (changelog && !option('--changelog')) {
        try { changelog = mergeFragments(changelog, readFragments(fileURLToPath(new URL('..', import.meta.url)))); } catch { /* the notes of the changelog alone */ }
      }
      return previewNotes({ pr: option('--pr'), title: option('--title') ?? process.env.PR_TITLE ?? '', changelog });
    }
    case 'publish': return publish(option('--repo'), option('--manifest'), option('--asset') ?? PREVIEW_ASSET);
    case 'repair': return repair(option('--repo'));
    default: throw new Error('usage: node scripts/preview-channel.mjs version|notes|publish|repair ...');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.stdout.write(`${await main(process.argv.slice(2))}\n`); } catch (error) { console.error(error.message); process.exit(1); }
}
