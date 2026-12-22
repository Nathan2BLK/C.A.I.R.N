// `cairn pack migrate <folder>`: bring the files of a pack you write to the formats this Cairn writes. Cairn reads
// the previous format of each file anyway (core/spec/migrate/schema.mjs), so this is housekeeping for the pack's
// author, never needed to keep an installed pack working. Nothing is written without `write`; every changed file is
// copied next to itself first, and a file from a newer Cairn stops the whole run before anything is written.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseJson } from '../fs/json.mjs';
import { relativeProblem } from '../security/real-path.mjs';
import { ACTIVE_KINDS } from '../spec/kinds.mjs';
import { applyMigration, backupStamp, planMigration, revertMigration } from '../spec/migrate/index.mjs';

const kindOfPath = (path) => {
  try { const stat = lstatSync(path); return stat.isFile() ? 'file' : stat.isDirectory() ? 'dir' : 'other'; } catch { return 'missing'; }
};

// The JSON files that carry a schema id, from what pack.json says it contributes. Links are not followed.
function artifactFiles(dir, contributes) {
  const files = [];
  if (!contributes || typeof contributes !== 'object') return files;
  for (const kind of ACTIVE_KINDS.filter(({ schemaOn }) => schemaOn === 'file')) {
    const at = contributes[kind.key];
    if (typeof at !== 'string' || relativeProblem(at.replace(/[\\/]+$/, ''), { windows: true })) continue;
    const path = join(dir, at);
    if (kindOfPath(path) === 'file') { files.push({ target: kind.id, path }); continue; }
    const entry = kind.forms.folder?.entry;
    if (kindOfPath(path) !== 'dir' || !entry) continue;
    for (const name of readdirSync(path).sort()) {
      const file = entry === '*.json' ? (name.endsWith('.json') ? join(path, name) : null) : join(path, entry.replace('<name>', name));
      if (file && kindOfPath(file) === 'file') files.push({ target: kind.id, path: file });
    }
  }
  return files;
}

/** What bringing the pack at `dir` up to date changes: { files: [{ path, changes, from, to }], problems, written }. */
export function migratePack(dir, { write = false, now = new Date() } = {}) {
  const manifestPath = join(dir, 'pack.json');
  if (kindOfPath(manifestPath) !== 'file') throw new Error(`No pack.json in ${dir}: give the folder of a pack you write.`);
  let manifest = null;
  try { manifest = parseJson(readFileSync(manifestPath, 'utf8')); } catch { /* reported by its plan below */ }
  const stamp = backupStamp(now);
  const plans = [{ target: 'pack', path: manifestPath }, ...artifactFiles(dir, manifest?.contributes)]
    .map(({ target, path }) => planMigration({ path, text: readFileSync(path, 'utf8'), target, stamp }));
  const name = (path) => relative(dir, path).replaceAll('\\', '/');
  const problems = plans.filter(({ ok }) => !ok).map(({ path, rule, message }) => ({ file: name(path), rule, message }));
  const changed = plans.filter((plan) => plan.ok && plan.changed);
  if (write && problems.length) throw new Error(`Nothing was written. ${problems.map(({ file, message }) => `${file}: ${message}`).join(' ')}`);
  if (write) {
    const done = [];
    try {
      for (const plan of changed) { applyMigration(plan); done.push(plan); }
    } catch (error) {
      for (const plan of done.reverse()) revertMigration(plan);
      throw error;
    }
  }
  return {
    schema: 'cairn.pack-migrate/1',
    written: write && changed.length > 0,
    files: changed.map(({ path, changes, backupPath }) => ({ file: name(path), changes, backup: name(backupPath) })),
    problems,
  };
}
