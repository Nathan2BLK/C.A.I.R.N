#!/usr/bin/env node
// Third-party notices for the Rust crates linked into the desktop app (Cairn.exe): the licence
// terms of Tauri, serde, winreg and the others (MIT, Apache-2.0 and similar) ask that their notice
// ships with the binary. No extra tool: `cargo metadata` lists the crates of the locked build for the
// target platform, and each crate's own licence files are read from the cargo registry.
//
//   node scripts/rust-notices.mjs [--target x86_64-pc-windows-msvc] [--out <file>]
//
// Without --out the text goes to stdout. scripts/desktop-stage.mjs calls `writeRustNotices` and
// ships the file as THIRD-PARTY-NOTICES.txt next to Cairn.exe in the installer (docs/howto/desktop.md).
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseJson } from '../core/fs/json.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const MANIFEST = join(ROOT, 'desktop', 'src-tauri', 'Cargo.toml');
export const DEFAULT_TARGET = 'x86_64-pc-windows-msvc';
const LICENCE_FILE = /^(licen[cs]e|copying|notice|unlicense)([-._].*)?$/i;

/** `cargo metadata` for the locked build of the app on `target` (cargo downloads missing sources). */
export function cargoMetadata({ target = DEFAULT_TARGET, manifest = MANIFEST, run = execFileSync } = {}) {
  const output = run('cargo', ['metadata', '--format-version', '1', '--locked', '--manifest-path', manifest, '--filter-platform', target], {
    encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return parseJson(output);
}

/**
 * Every crate of the build but the app itself, sorted, with its licence expression, repository and
 * licence files (name and text). `fs` is a test seam.
 */
export function crateNotices(metadata, { fs = { readdirSync, readFileSync } } = {}) {
  const root = metadata.resolve?.root ?? null;
  const inBuild = new Set((metadata.resolve?.nodes ?? []).map(({ id }) => id));
  return metadata.packages
    .filter((pkg) => pkg.id !== root && (inBuild.size === 0 || inBuild.has(pkg.id)))
    .map((pkg) => {
      const dir = dirname(pkg.manifest_path);
      let names = [];
      try { names = fs.readdirSync(dir).filter((name) => LICENCE_FILE.test(name)).sort(); } catch { names = []; }
      if (pkg.license_file && !names.includes(pkg.license_file)) names.push(pkg.license_file);
      const files = names.flatMap((name) => {
        try { return [{ name, text: String(fs.readFileSync(join(dir, name), 'utf8')).replace(/\r\n/g, '\n').trim() }]; } catch { return []; }
      });
      return { name: pkg.name, version: pkg.version, license: pkg.license ?? null, repository: pkg.repository ?? null, authors: pkg.authors ?? [], files };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

/** The notices as one text: a list of crates, then each distinct licence text once, with who uses it. */
export function formatNotices(crates, { target = DEFAULT_TARGET } = {}) {
  const texts = new Map();
  for (const crate of crates) {
    for (const file of crate.files) {
      const entry = texts.get(file.text) ?? { text: file.text, users: [] };
      entry.users.push(`${crate.name} ${crate.version} (${file.name})`);
      texts.set(file.text, entry);
    }
  }
  const lines = [
    'THIRD-PARTY NOTICES: Rust crates in the Cairn desktop app',
    '',
    `The Cairn desktop app (${target}) is built with the open-source crates below. Each is used under the`,
    'licence its authors chose; their licence and notice files follow, each text once.',
    '',
    '== Crates ==',
    '',
    ...crates.map((crate) => `${crate.name} ${crate.version}: ${crate.license ?? 'no licence expression'}${crate.repository ? ` <${crate.repository}>` : ''}${crate.files.length ? '' : ' (no licence file in the crate package)'}`),
  ];
  for (const { text, users } of texts.values()) {
    lines.push('', '='.repeat(72), `Used by: ${users.join(', ')}`, '='.repeat(72), '', text);
  }
  return `${lines.join('\n')}\n`;
}

/** Writes the notices of the app's crates for `target` to `out`; returns how many crates and texts. */
export function writeRustNotices(out, { target = DEFAULT_TARGET, metadata } = {}) {
  const crates = crateNotices(metadata ?? cargoMetadata({ target }));
  writeFileSync(out, formatNotices(crates, { target }));
  return { crates: crates.length, withoutFile: crates.filter(({ files }) => files.length === 0).map(({ name }) => name) };
}

function main(argv) {
  const option = (name) => { const at = argv.indexOf(name); return at === -1 ? null : argv[at + 1]; };
  const target = option('--target') ?? DEFAULT_TARGET;
  const out = option('--out');
  if (!out) {
    process.stdout.write(formatNotices(crateNotices(cargoMetadata({ target })), { target }));
    return 0;
  }
  const result = writeRustNotices(resolve(out), { target });
  console.log(`Wrote the notices of ${result.crates} crates for ${target} to ${resolve(out)}${result.withoutFile.length ? `; no licence file in: ${result.withoutFile.join(', ')}` : ''}.`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
