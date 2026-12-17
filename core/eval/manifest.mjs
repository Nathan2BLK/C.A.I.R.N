// The manifest hash of a profile folder: what the agent is given (instructions, agents, skills, settings), as
// one number. The runner recomputes it before every session and stops when it changed, so two arms differ only
// by what was meant to differ and a profile cannot drift (or be edited) in the middle of a run.
//
// This is the plain version: every file's bytes count. The isolated-profile builder refines it (an MCP
// configuration contributes its server names only).
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** { sha256, files }: the hash of the sorted (relative path, sha256 of the bytes) pairs below `dir`. Links are never followed. */
export function hashProfileDir(dir) {
  const pairs = [];
  const walk = (current, prefix) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = join(current, entry.name);
      if (entry.isSymbolicLink() || lstatSync(full).isSymbolicLink()) pairs.push([rel, 'link']);
      else if (entry.isDirectory()) walk(full, rel);
      else if (entry.isFile()) pairs.push([rel, createHash('sha256').update(readFileSync(full)).digest('hex')]);
    }
  };
  walk(dir, '');
  pairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const hash = createHash('sha256');
  for (const [path, digest] of pairs) hash.update(`${path}\0${digest}\n`);
  return { sha256: hash.digest('hex'), files: pairs.length };
}

/**
 * A profile made from a folder the person prepared (`--profile <arm>=<dir> --profile-env <NAME>`): the tool is
 * pointed at it through the environment variable the person names. Nothing is built, copied or checked beyond
 * the hash; isolation of the REST of the tool's files is the person's responsibility. The isolated-profile
 * builder is the supported way; this is the escape hatch (and the seam the tests use).
 */
export function folderProfile({ arm, dir, envVar }) {
  const first = hashProfileDir(dir);
  return {
    arm, kind: 'folder', dir, env: { [envVar]: dir }, args: [],
    manifest: { sha256: first.sha256, files: first.files },
    verify: () => { const now = hashProfileDir(dir); return { ok: now.sha256 === first.sha256, sha256: now.sha256 }; },
    isolation: { status: 'unverified', notes: [`pointed at ${envVar} only; nothing else of the tool's own folders was checked`] },
    cleanup: () => {},
  };
}
