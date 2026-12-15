import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { currentVersion } from '../version.mjs';
import { cairnHome, readJson } from './state.mjs';
import { fetchHint } from '../pack-source/add.mjs';

const sourceRepository = fileURLToPath(new URL('../..', import.meta.url));

function git(cwd, args, options = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  }).trim();
}

const SHA = /^[0-9a-f]{40}$/;
const INCOMING_MAX = 30;

// The network step: never waits on a password prompt; a failure says why in plain words.
function fetchUpstream(repository, remote) {
  try {
    git(repository, ['fetch', '--tags', '--prune', remote], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, timeout: 120_000 });
  } catch (error) {
    const stderr = String(error.stderr ?? error.message ?? '').replace(/https:\/\/[^/@\s]+@/g, 'https://');
    let url = '';
    try { url = git(repository, ['remote', 'get-url', remote]).replace(/https:\/\/[^/@\s]+@/g, 'https://'); } catch { /* no url */ }
    const hint = fetchHint(stderr, { url });
    const detail = stderr.trim().split('\n').at(-1) ?? '';
    throw Object.assign(new Error(`Could not fetch the Cairn upstream (${remote})${detail ? `: ${detail}` : ''}.${hint ? ` ${hint.text}` : ''}`), { code: 'fetch-failed', ...(hint ? { hint: hint.kind } : {}) });
  }
}

// The commits a fast-forward would bring, newest first: short id and subject.
function incomingCommits(repository, target) {
  const text = git(repository, ['log', '--format=%h%x09%s', `-n${INCOMING_MAX}`, `HEAD..${target}`]);
  return text ? text.split(/\r?\n/).map((line) => { const [id, ...subject] = line.split('\t'); return { id, subject: subject.join('\t') }; }) : [];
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

// The desktop app ships Cairn inside its installer and updates both together (signed app
// updates). It sets CAIRN_DISTRIBUTION=desktop-app for everything it starts, the `cairn`
// command included, so git updates are never attempted on the bundled copy.
export const DESKTOP_APP = 'desktop-app';
export const APP_MANAGED_MESSAGE = 'The Cairn app updates Cairn: it tells you when a new version is out, with its release notes, and installs it only when you choose (tray menu, Check for updates). Older versions stay on the releases page.';
export const appManaged = (env = process.env) => env.CAIRN_DISTRIBUTION === DESKTOP_APP;

// The hub page cannot reach the app (no IPC for 127.0.0.1): Setup › Updates › Check for updates leaves this
// file, and the app (0.12.1 and later, desktop/src-tauri/src/updates.rs `watch_requests`) takes it within a
// few seconds, checks and opens its update window, as the tray menu's Check for updates does.
export const APP_UPDATE_REQUEST = join('state', 'app-update-request.json');
export function requestAppUpdateCheck({ home, now = new Date() } = {}) {
  const path = join(cairnHome(home), APP_UPDATE_REQUEST);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ requestedAt: now.toISOString() })}\n`);
  return path;
}
export const APP_CHECK_REQUESTED = {
  message: 'Asked the Cairn app to check: its update window opens in a few seconds, with the release notes of any new version. Nothing installs without your click.',
  hint: 'No window after a few seconds? Use the Cairn icon in the taskbar tray: right-click, Check for updates. Apps before 0.12.1 only check there, two minutes after they start and every six hours.',
};

// `fetch: false` compares with the upstream ref as last fetched and makes no network call (the hub uses it).
export function checkUpdate({ manifest, repository = sourceRepository, env = process.env, fetch = true } = {}) {
  const source = manifest ?? env.CAIRN_UPDATE_MANIFEST;
  const current = currentVersion();
  if (!source && appManaged(env)) {
    return { current, available: null, update: false, managed: DESKTOP_APP, message: APP_MANAGED_MESSAGE, tone: 'ok', checked: true, offline: true };
  }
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

  // A dirty clone still reports what is available; only applying it is refused.
  const clean = git(repository, ['status', '--porcelain']) === '';
  const tracking = upstream(repository);
  if (fetch) fetchUpstream(repository, tracking.remote);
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
    upstreamCommit: git(repository, ['rev-parse', tracking.full]),
    incoming: incomingCommits(repository, tracking.full),
    changelog: changelogBetween(repository, latestTag, current),
    clean,
    checked: true,
    offline: false,
    fetched: fetch,
  };
}

export async function applyUpdate(options = {}) {
  const result = checkUpdate(options);
  if (result.managed) throw Object.assign(new Error(`Refused: ${APP_MANAGED_MESSAGE}`), { code: 'app-managed' });
  if (result.offline) {
    throw new Error('Applying a local update manifest is not supported. Use a git-clone install.');
  }
  if (!result.clean) throw new Error('Cairn clone has uncommitted changes. Commit or stash them before updating.');
  if (result.ahead > 0) throw new Error('Cairn clone is ahead of its upstream; refusing to update without fast-forwarding.');
  if (result.behind === 0) return { ...result, applied: false, install: null, reason: 'already up to date' };
  const repository = options.repository ?? sourceRepository;
  const tracking = upstream(repository);
  if (options.target !== undefined) {
    // Bring exactly the commit that was shown (the hub's preview), never what the upstream moved to since.
    if (!SHA.test(options.target)) throw new Error('target must be a full commit id.');
    if (options.target !== result.upstreamCommit) throw new Error(`The upstream moved since the preview (now ${result.upstreamCommit.slice(0, 12)}); check again before updating.`);
    git(repository, ['merge', '--ff-only', options.target]);
  } else {
    git(repository, ['pull', '--ff-only', tracking.remote, tracking.branch]);
  }
  const install = options.install ? await options.install() : null;
  return { ...result, applied: true, install };
}
