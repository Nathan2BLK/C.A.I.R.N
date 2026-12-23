#!/usr/bin/env node
// The Linux packages of a release (.github/workflows/desktop.yml, `sign` job, once the repository variable
// CAIRN_LINUX_RELEASES is `true`): puts the .deb and the AppImage next to the Windows installer, then adds
// them to latest.json. Neither command touches what the Windows steps wrote.
//
//   node scripts/linux-release.mjs collect --from <folder> --out <folder> --version <x.y.z>
//   node scripts/linux-release.mjs manifest --out <folder> --version <x.y.z> --repo <owner/name>
//
// `collect` copies the two packages under their versioned name, under a name that never changes
// (releases/latest/download/Cairn-linux-x64.deb) and with a .sha256. `manifest` runs once they are signed: an
// installed app asks latest.json for its own kind of package, and its updater refuses a signature that does
// not carry the version, so neither does this script let one through.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseJson } from '../core/fs/json.mjs';

// The keys are the ones the Tauri updater looks for: <os>-<arch>-<kind of package>.
export const PACKAGES = [
  { target: 'linux-x86_64-deb', extension: 'deb' },
  { target: 'linux-x86_64-appimage', extension: 'AppImage' },
];

export const packageName = (version, extension) => `Cairn_${version}_amd64.${extension}`;
export const stableName = (extension) => `Cairn-linux-x64.${extension}`;

/** Every file of a Linux release, latest.json aside. */
export const releaseFiles = (version) => PACKAGES.flatMap(({ extension }) => {
  const name = packageName(version, extension);
  return [name, stableName(extension), `${name}.sha256`, `${name}.sig`];
});

export function collect({ from, out, version }) {
  for (const { extension } of PACKAGES) {
    const name = packageName(version, extension);
    const source = join(from, name);
    if (!existsSync(source)) throw new Error(`Release refused: ${name} was not built`);
    mkdirSync(out, { recursive: true });
    copyFileSync(source, join(out, name));
    copyFileSync(source, join(out, stableName(extension)));
    writeFileSync(join(out, `${name}.sha256`), `${createHash('sha256').update(readFileSync(source)).digest('hex')}  ${name}\n`);
  }
}

export function addToManifest({ out, version, repo }) {
  const file = join(out, 'latest.json');
  const manifest = parseJson(readFileSync(file, 'utf8'));
  if (manifest.version !== version) throw new Error(`latest.json is for ${manifest.version}, not ${version}`);
  for (const { target, extension } of PACKAGES) {
    const name = packageName(version, extension);
    const signature = readFileSync(join(out, `${name}.sig`), 'utf8').trim();
    const signed = /\tversion:([^\t\n]+)/.exec(Buffer.from(signature, 'base64').toString('utf8'))?.[1];
    if (signed !== version) throw new Error(`The updater signature of ${name} carries ${signed ? `version ${signed}` : 'no version'}, not ${version}: installed apps would refuse it`);
    manifest.platforms[target] = { signature, url: `https://github.com/${repo}/releases/download/v${version}/${name}` };
  }
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

function main([command, ...rest]) {
  const option = (name) => {
    const at = rest.indexOf(name);
    if (at === -1 || !rest[at + 1]) throw new Error(`${name} is missing`);
    return rest[at + 1];
  };
  const version = option('--version');
  if (command === 'collect') {
    collect({ from: resolve(option('--from')), out: resolve(option('--out')), version });
    return `Linux packages of ${version} collected`;
  }
  if (command === 'manifest') {
    const { platforms } = addToManifest({ out: resolve(option('--out')), version, repo: option('--repo') });
    return `latest.json offers ${version} to ${Object.keys(platforms).join(', ')}`;
  }
  throw new Error('usage: node scripts/linux-release.mjs collect|manifest ...');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(main(process.argv.slice(2))); } catch (error) { console.error(error.message); process.exit(1); }
}
