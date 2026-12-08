import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { currentVersion } from '../version.mjs';
import { readJson } from './state.mjs';

const sourceRepository = fileURLToPath(new URL('../..', import.meta.url));

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function compare(left, right) {
  const values = (version) => version.split(/[.+-]/).slice(0, 3).map(Number);
  const a = values(left);
  const b = values(right);
  for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index] - b[index];
  return 0;
}

function versionFromTag(tag) {
  const match = tag.match(/^v?(\d+\.\d+\.\d+(?:[-+].+)?)$/);
  return match?.[1] ?? null;
}

function changelogBetween(repository, tag, current) {
  if (!tag) return [];
  let text;
  try {
    text = git(repository, ['show', `${tag}:CHANGELOG.md`]);
  } catch {
    return [];
  }
  const headings = [...text.matchAll(/^## \[([^\]]+)\](?: - (\d{4}-\d{2}-\d{2}))?[^\S\r\n]*(?:\r?\n|$)/gm)];
  const sections = headings.map((heading, index) => ({
    1: heading[1],
    2: heading[2],
    3: text.slice(heading.index + heading[0].length, headings[index + 1]?.index ?? text.length),
  }));
  return sections
    .filter(({ 1: version }) => version !== 'Unreleased'
      && compare(version, current) > 0
      && compare(version, versionFromTag(tag) ?? version) <= 0)
    .map(({ 1: version, 2: date, 3: content }) => ({
      version,
      ...(date ? { date } : {}),
      changes: content.trim(),
    }));
}

function requireClean(repository) {
  if (git(repository, ['status', '--porcelain'])) {
    throw new Error('Cairn clone has uncommitted changes. Commit or stash them before updating.');
  }
}

function upstream(repository) {
  let full;
  try {
    full = git(repository, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']);
  } catch {
    throw new Error('Cairn clone has no upstream branch. Configure a git remote and tracking branch first.');
  }
  const separator = full.indexOf('/');
  if (separator === -1) throw new Error(`Invalid upstream branch: ${full}`);
  return {
    full,
    remote: full.slice(0, separator),
    branch: full.slice(separator + 1),
  };
}

// `fetch: false` compares with the upstream ref as last fetched and makes no network call (the hub uses it).
export function checkUpdate({ manifest, repository = sourceRepository, env = process.env, fetch = true } = {}) {
  const source = manifest ?? env.CAIRN_UPDATE_MANIFEST;
  const current = currentVersion();
  if (source) {
    const data = readJson(source);
    if (!data || typeof data.version !== 'string') throw new Error('Update manifest must contain a version string');
    return {
      current,
      available: data.version,
      update: compare(data.version, current) > 0,
      type: data.version.split('.')[0] === current.split('.')[0] ? 'minor-or-patch' : 'major',
      hashPinned: typeof data.sha256 === 'string' && data.sha256.length === 64,
      evalPassed: data.evalPassed === true,
      checked: true,
      offline: true,
      source,
    };
  }

  requireClean(repository);
  const tracking = upstream(repository);
  if (fetch) git(repository, ['fetch', '--tags', '--prune', tracking.remote]);
  const counts = git(repository, ['rev-list', '--left-right', '--count', `HEAD...${tracking.full}`])
    .split(/\s+/).map(Number);
  const latestTag = git(repository, [
    'tag', '--merged', tracking.full, '--sort=-v:refname',
  ]).split(/\r?\n/).find((tag) => versionFromTag(tag));
  const available = latestTag ? versionFromTag(latestTag) : null;
  return {
    current,
    available,
    update: Boolean(available && compare(available, current) > 0) || counts[1] > 0,
    branch: git(repository, ['branch', '--show-current']),
    upstream: tracking.full,
    ahead: counts[0],
    behind: counts[1],
    latestTag: latestTag ?? null,
    changelog: changelogBetween(repository, latestTag, current),
    clean: true,
    checked: true,
    offline: false,
    fetched: fetch,
  };
}

export async function applyUpdate(options = {}) {
  const result = checkUpdate(options);
  if (result.offline) {
    throw new Error('Applying a local update manifest is not supported. Use a git-clone install.');
  }
  if (result.ahead > 0) throw new Error('Cairn clone is ahead of its upstream; refusing to update without fast-forwarding.');
  if (result.behind === 0) return { ...result, applied: false, install: null, reason: 'already up to date' };
  const tracking = upstream(options.repository ?? sourceRepository);
  git(options.repository ?? sourceRepository, ['pull', '--ff-only', tracking.remote, tracking.branch]);
  const install = options.install ? await options.install() : null;
  return { ...result, applied: true, install };
}
