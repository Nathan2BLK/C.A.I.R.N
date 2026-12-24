#!/usr/bin/env node
// Stages what the desktop installer ships: this Cairn (tracked files that run, no tests or build
// tooling) and the pinned Node.js runtime, checked against its pinned SHA-256 and nodejs.org's
// SHASUMS256.txt. Writes desktop/src-tauri/bundle-stage/ and a Tauri config overlay
// (bundle-stage/tauri.bundle.json) for `tauri build --config`. It also writes the notices of the Rust
// crates linked into the app (scripts/rust-notices.mjs), shipped as THIRD-PARTY-NOTICES.txt.
//
//   node scripts/desktop-stage.mjs [--platform win-x64|linux-x64] [--node <local node binary, for tests>]
//                                  [--updater-pubkey <minisign public key> --updater-endpoint <https url>]
//                                  [--version <x.y.z-preview.<run>.pr<n>>]
//
// With an updater key the overlay also turns on signed app updates (the CI passes the repository's
// public key). The build itself never signs (no createUpdaterArtifacts), so it needs no private key:
// CI signs the final installer for the updater in a separate, tag-only job (.github/workflows/desktop.yml).
// With --version the overlay gives the app that version instead of tauri.conf.json's: test builds of
// pull requests carry a preview version (scripts/preview-channel.mjs) for the app's Preview channel.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assessNodeVersion } from '../core/security/node-policy.mjs';
import { writeRustNotices } from './rust-notices.mjs';
import { parseJson } from '../core/fs/json.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const tauriDir = join(root, 'desktop', 'src-tauri');
const stage = join(tauriDir, 'bundle-stage');

// Folders the app never runs: tests, the docs site sources, build and release tooling, this app itself.
export const EXCLUDED_PREFIXES = ['test/', 'docs-site/', 'desktop/', 'scripts/', 'ci/', 'build/', '.github/'];
// Kept inside an excluded folder: the documentation site built for this release (committed by
// `npm run release`), which the hub serves at /docs/ (core/hub/docs.mjs). Without it the app's
// Documentation button showed "run npm run docs:build", a developer message.
export const SHIPPED_EXCEPTIONS = ['docs-site/dist/'];

export function shippedFiles(files) {
  return files.filter((file) => file && (SHIPPED_EXCEPTIONS.some((prefix) => file.startsWith(prefix))
    || !EXCLUDED_PREFIXES.some((prefix) => file.startsWith(prefix))));
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });

/** Downloads `url`. A dropped connection or a busy server is tried again (4 tries); a refusal such as 404 is not. */
export async function download(url, { fetchFn = fetch, wait = pause, tries = 4 } = {}) {
  for (let turn = 1; ; turn += 1) {
    let problem;
    let again = true;
    try {
      const response = await fetchFn(url);
      if (response.ok) return Buffer.from(await response.arrayBuffer());
      problem = `HTTP ${response.status}`;
      again = response.status === 408 || response.status === 429 || response.status >= 500;
    } catch (error) { problem = error.cause?.code ?? error.message; }
    if (!again || turn >= tries) throw new Error(`${url}: ${problem} (try ${turn} of ${tries})`);
    await wait(2000 * 2 ** (turn - 1));
  }
}

async function main(argv) {
  const option = (name) => { const at = argv.indexOf(name); return at === -1 ? null : argv[at + 1]; };
  const platform = option('--platform') ?? 'win-x64';
  const localNode = option('--node');
  const runtime = parseJson(readFileSync(join(root, 'desktop', 'node-runtime.json'), 'utf8'));
  if (!assessNodeVersion(runtime.version).supported) throw new Error(`Node ${runtime.version} is below Cairn's floor; raise desktop/node-runtime.json`);

  rmSync(stage, { recursive: true, force: true });
  const files = shippedFiles(execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0'));
  for (const file of files) {
    const target = join(stage, 'cairn', file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(root, file), target);
  }

  const nodeName = platform.startsWith('win') ? 'node.exe' : 'node';
  const nodeTarget = join(stage, 'node', nodeName);
  mkdirSync(dirname(nodeTarget), { recursive: true });
  if (localNode) {
    copyFileSync(resolve(localNode), nodeTarget);
  } else {
    const pinned = runtime.files[platform];
    if (!pinned) throw new Error(`No pinned Node.js for ${platform} in desktop/node-runtime.json`);
    const base = `https://nodejs.org/dist/v${runtime.version}`;
    const sums = (await download(`${base}/SHASUMS256.txt`)).toString('utf8');
    const published = sums.split('\n').map((line) => line.trim().split(/\s+/)).find(([, name]) => name === pinned.path)?.[0];
    if (published !== pinned.sha256) throw new Error(`nodejs.org publishes ${published ?? 'nothing'} for ${pinned.path}, the pin says ${pinned.sha256}`);
    const binary = await download(`${base}/${pinned.path}`);
    if (sha256(binary) !== pinned.sha256) throw new Error(`Downloaded ${pinned.path} does not match its pinned SHA-256`);
    if (pinned.member) {
      // Linux ships Node as a tarball (hash-checked above): tar reads it from stdin and unpacks the one binary.
      const work = mkdtempSync(join(tmpdir(), 'cairn-node-'));
      try {
        execFileSync('tar', ['-xzf', '-', '-C', work, pinned.member], { input: binary });
        copyFileSync(join(work, pinned.member), nodeTarget);
      } finally { rmSync(work, { recursive: true, force: true }); }
    } else {
      writeFileSync(nodeTarget, binary);
    }
  }
  let licenseProblem = null;
  const license = await download(`https://raw.githubusercontent.com/nodejs/node/v${runtime.version}/LICENSE`).catch((error) => { licenseProblem = error.message; return null; });
  if (license) writeFileSync(join(stage, 'node', 'LICENSE'), license);
  else if (!localNode) throw new Error('Could not fetch the Node.js LICENSE, which must ship with the binary: ' + licenseProblem);

  // The Rust crates' licences must ship with Cairn.exe. Only a local test stage (--node) may go without.
  const target = { 'win-x64': 'x86_64-pc-windows-msvc', 'linux-x64': 'x86_64-unknown-linux-gnu' }[platform] ?? null;
  let notices = false;
  try {
    const result = writeRustNotices(join(stage, 'THIRD-PARTY-NOTICES.txt'), target ? { target } : {});
    console.log(`Third-party notices: ${result.crates} Rust crates.`);
    notices = true;
  } catch (error) {
    if (!localNode) throw new Error(`Could not write the Rust third-party notices, which must ship with the app: ${error.message}`);
    console.warn(`Rust third-party notices skipped for this local stage: ${error.message}`);
  }

  const overlay = { bundle: { resources: { 'bundle-stage/cairn/': 'cairn/', 'bundle-stage/node/': 'node/', ...(notices ? { 'bundle-stage/THIRD-PARTY-NOTICES.txt': 'THIRD-PARTY-NOTICES.txt' } : {}) } } };
  const pubkey = option('--updater-pubkey');
  if (pubkey) {
    const endpoint = option('--updater-endpoint');
    if (!endpoint?.startsWith('https://')) throw new Error('--updater-endpoint must be an https URL');
    overlay.plugins = { updater: { pubkey, endpoints: [endpoint], requireSignedVersion: true } };
  }
  const version = option('--version');
  if (version) {
    if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`--version ${version} is not a version`);
    overlay.version = version;
  }
  writeFileSync(join(stage, 'tauri.bundle.json'), `${JSON.stringify(overlay, null, 2)}\n`);
  console.log(`Staged ${files.length} Cairn files and Node.js ${localNode ? '(local)' : runtime.version} for ${platform} in ${stage}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => { console.error(error.message); process.exit(1); });
}
