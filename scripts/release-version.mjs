// The pure steps of `npm run release` (scripts/release.mjs): which version comes next, how the
// changelog and the desktop files change, and which shipped packs would refuse that version.
// Nothing here touches the disk or git, so test/release-version.test.mjs covers every case.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { compareVersions, parseVersion, satisfies } from '../core/spec/semver.mjs';
import { parseJson } from '../core/fs/json.mjs';

export const RELEASE_KINDS = Object.freeze(['patch', 'minor', 'major']);
export const USAGE = 'Usage: npm run release -- <patch|minor|major|X.Y.Z|X.Y.Z-rc.N>';
// A release version: x.y.z with an optional pre-release (1.0.0-rc.1, 1.0.0-beta.2); no build metadata.
const RELEASE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?$/;
// The same, inside a larger text (the desktop files).
const VERSION_TEXT = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?`;

/** True for a pre-release version (1.0.0-rc.1): published as a GitHub pre-release, never as latest. */
export const isPrerelease = (version) => RELEASE_VERSION.test(version) && version.includes('-');

/**
 * The version `npm run release -- <arg>` makes from `current`. `patch`, `minor` and `major` follow
 * npm: from a pre-release (1.0.0-rc.2) they finish it (1.0.0) when it already is that kind of bump.
 * An explicit version (1.0.0, 1.0.0-rc.1) must be newer than `current`.
 * @returns {{version: string, prerelease: boolean}}
 */
export function nextVersion(current, arg) {
  const now = parseVersion(current);
  if (!now || !RELEASE_VERSION.test(current)) throw new Error(`Unsupported package version: ${current}`);
  let version;
  if (arg === 'major') version = now.pre && now.minor === 0 && now.patch === 0 ? `${now.major}.0.0` : `${now.major + 1}.0.0`;
  else if (arg === 'minor') version = now.pre && now.patch === 0 ? `${now.major}.${now.minor}.0` : `${now.major}.${now.minor + 1}.0`;
  else if (arg === 'patch') version = now.pre ? `${now.major}.${now.minor}.${now.patch}` : `${now.major}.${now.minor}.${now.patch + 1}`;
  else if (typeof arg === 'string' && RELEASE_VERSION.test(arg.replace(/^v/, ''))) version = arg.replace(/^v/, '');
  else throw new Error(USAGE);
  if (compareVersions(parseVersion(version), now) <= 0) throw new Error(`Version ${version} is not newer than the current ${current}`);
  return { version, prerelease: isPrerelease(version) };
}

/**
 * CHANGELOG.md after releasing `version` on `date`. A release moves the Unreleased notes under
 * `## [version] - date`. A pre-release copies them under `## [version] - date (pre-release)` and keeps
 * them in Unreleased, so the final release carries the full notes too. The notes must say why to
 * update and what it means for compatibility (`missing` returns the absent section titles).
 */
export function releaseChangelog(changelog, version, date, { missing = () => [] } = {}) {
  const unreleased = changelog.match(/^## \[Unreleased\]\r?\n([\s\S]*?)(?=^## \[)/m);
  if (!unreleased) throw new Error('CHANGELOG.md must contain an Unreleased section');
  if (!unreleased[1].trim()) throw new Error('CHANGELOG.md Unreleased section is empty');
  const absent = missing(unreleased[1]);
  if (absent.length) throw new Error(`CHANGELOG.md Unreleased section needs ${absent.map((title) => `"### ${title}"`).join(' and ')}: why this version is worth installing, and what it means for brains, packs and settings (see CONTRIBUTING.md, Releases)`);
  if (new RegExp(`^## \\[${version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]`, 'm').test(changelog)) throw new Error(`CHANGELOG.md already has a section for ${version}`);
  const notes = unreleased[1].trim();
  const prerelease = isPrerelease(version);
  const heading = `## [${version}] - ${date}${prerelease ? ' (pre-release)' : ''}`;
  const kept = prerelease ? `${notes}\n\n` : '';
  return changelog.replace(/^## \[Unreleased\]\r?\n[\s\S]*?(?=^## \[)/m, () => `## [Unreleased]\n\n${kept}${heading}\n\n${notes}\n\n`);
}

/** The desktop files that carry the version, each with the pattern around it ($1 and $2 are kept). */
export const DESKTOP_VERSION_FILES = Object.freeze([
  ['desktop/src-tauri/tauri.conf.json', new RegExp(`("version":\\s*")${VERSION_TEXT}(")`)],
  ['desktop/src-tauri/Cargo.toml', new RegExp(`^(version\\s*=\\s*")${VERSION_TEXT}(")`, 'm')],
  ['desktop/src-tauri/Cargo.lock', new RegExp(`(name = "cairn-desktop"\\r?\\nversion = ")${VERSION_TEXT}(")`)],
]);

/** One desktop file's text with its version replaced by `next`; throws when the version is not found. */
export function bumpDesktopText(file, text, next) {
  const entry = DESKTOP_VERSION_FILES.find(([name]) => name === file);
  if (!entry) throw new Error(`Not a desktop version file: ${file}`);
  if (!entry[1].test(text)) throw new Error(`Cannot find the version in ${file}`);
  return text.replace(entry[1], (_, before, after) => `${before}${next}${after}`);
}

/** Shipped packs (packs/<id>/pack.json) whose `cairn` range refuses `version`: a release must not skip them. */
export function packsRefusing(root, version) {
  const refusing = [];
  let ids = [];
  try { ids = readdirSync(join(root, 'packs')); } catch { return refusing; }
  for (const id of ids) {
    let manifest;
    try { manifest = parseJson(readFileSync(join(root, 'packs', id, 'pack.json'), 'utf8')); } catch { continue; }
    if (typeof manifest.cairn === 'string' && !satisfies(version, manifest.cairn)) refusing.push(`${id} (${manifest.cairn})`);
  }
  return refusing;
}
