// Writing a migration: plan (pure), then apply with a backup of the original bytes first.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { migrateArtifactFile, migratePackManifest } from './schema.mjs';
import { parseJson } from '../../fs/json.mjs';

const STAMP = /^\d{8}T\d{6}Z$/;

/** A filesystem-safe UTC stamp, e.g. 20261208T133906Z. */
export const backupStamp = (date) => date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');

/**
 * Plans the migration of one JSON file from its text. Pure: no clock, no filesystem.
 * `target` is 'pack' (pack.json) or an artifact kind id with a file schema (e.g. 'agent').
 * The backup goes next to the file, or into `backupDir` when given.
 * @returns {{ok: boolean, changed: boolean, path: string, original: string, content: string|null,
 *            backupPath: string|null, from: number|null, to: number|null, changes: string[],
 *            rule?: string, message?: string}}
 */
export function planMigration({ path, text, target = 'pack', stamp, backupDir }) {
  if (!STAMP.test(String(stamp))) throw new Error('planMigration needs a stamp from backupStamp(date)');
  let value;
  try {
    value = parseJson(String(text).replace(/^\uFEFF/, ''));
  } catch (error) {
    return { ok: false, changed: false, path, original: text, content: null, backupPath: null, from: null, to: null, changes: [], rule: 'schema-invalid', message: `Not valid JSON: ${error.message}` };
  }
  const result = target === 'pack' ? migratePackManifest(value) : migrateArtifactFile(target, value);
  if (!result.ok) return { ok: false, changed: false, path, original: text, content: null, backupPath: null, from: null, to: null, changes: [], rule: result.rule, message: result.message };
  const changed = result.changes.length > 0;
  const migrated = target === 'pack' ? result.manifest : result.value;
  return {
    ok: true, changed, path, original: text,
    content: changed ? `${JSON.stringify(migrated, null, 2)}\n` : text,
    backupPath: changed ? join(backupDir ?? dirname(path), `${basename(path)}.backup-${stamp}`) : null,
    from: result.from, to: result.to, changes: result.changes,
  };
}

/**
 * Applies a plan: refuses when the file changed since it was planned or the backup exists,
 * writes the backup (original bytes) first, then the migrated file atomically.
 */
export function applyMigration(plan) {
  if (!plan.ok) throw new Error(`Refused: ${plan.message}`);
  if (!plan.changed) return { written: false, backupPath: null };
  const current = readFileSync(plan.path, 'utf8');
  if (current !== plan.original) throw new Error(`Refused: ${plan.path} changed since the migration was planned.`);
  writeFileSync(plan.backupPath, plan.original, { encoding: 'utf8', flag: 'wx' });
  const temporary = `${plan.path}.${process.pid}.tmp`;
  writeFileSync(temporary, plan.content, 'utf8');
  renameSync(temporary, plan.path);
  return { written: true, backupPath: plan.backupPath };
}

/** Restores the original bytes from a plan's backup, only if the file is still the migrated one. */
export function revertMigration(plan) {
  if (!plan.changed) return { restored: false };
  if (!existsSync(plan.backupPath)) throw new Error(`Refused: backup ${plan.backupPath} is missing.`);
  if (readFileSync(plan.path, 'utf8') !== plan.content) throw new Error(`Refused: ${plan.path} changed since the migration.`);
  writeFileSync(plan.path, readFileSync(plan.backupPath, 'utf8'), 'utf8');
  return { restored: true };
}
