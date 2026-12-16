// Brains that come with a pack: a pack may contribute one Cairn brain folder (`contributes.brain: "brain/"`).
// Installing the pack brings its knowledge; Cairn registers that folder read-only (kind `pack`, `managed`),
// it changes when the pack is updated, and it leaves the list when the pack is removed. The pack's own
// repository is where it is edited. Data only: nothing in it runs, and it is read like a shared brain
// (only notes a shared brain may show cross over).
//
// A working copy of the same brain that the person registered themselves (same vault_id) wins: the pack's
// copy is then not added, so a question never opens the same knowledge twice.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readPackRecords } from '../packs.mjs';
import { loadBrains, saveBrains, withBrainsLock } from './brains.mjs';
import { readCard } from './cards.mjs';
import { parseJson } from '../fs/json.mjs';

const vaultIdAt = (path) => {
  try { return parseJson(readFileSync(join(path, '_brain', 'config.json'), 'utf8')).vault_id ?? null; } catch { return null; }
};

/** The brains the installed packs bring: [{ pack, path, vaultId, title }]. Packs Cairn skipped bring none. */
export function packBrains({ home } = {}) {
  const out = [];
  let records = [];
  try { records = readPackRecords({ home }); } catch { return out; }
  for (const record of records) {
    if (record.skip || !record.dir) continue;
    const entry = (record.contributes ?? []).find(({ kind }) => kind === 'brain');
    if (!entry) continue;
    const path = resolve(record.dir, entry.path);
    if (!existsSync(join(path, '_brain', 'config.json'))) continue;
    out.push({ pack: record.id, path, vaultId: vaultIdAt(path), title: record.manifest?.title ?? record.id });
  }
  return out;
}

const brainIdFor = (pack, taken) => {
  const base = `pack-${pack}`.slice(0, 64);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
};

/**
 * What syncing the pack brains would change in a vault's registry: { add, update, remove, shadowed }.
 * `shadowed`: a pack brain left out because the person registered the same brain (same vault_id) themselves.
 */
export function packBrainsPlan(vault, { home, found = packBrains({ home }) } = {}) {
  const registry = loadBrains(vault);
  const current = registry.brains.filter(({ kind }) => kind === 'pack');
  const others = registry.brains.filter(({ kind }) => kind !== 'pack');
  const taken = new Set(others.map(({ id }) => id));
  const add = [];
  const update = [];
  const shadowed = [];
  const kept = new Set();
  for (const brain of found) {
    const mine = brain.vaultId && others.find((entry) => entry.vaultId === brain.vaultId || (entry.path && vaultIdAt(entry.path) === brain.vaultId));
    if (mine) { shadowed.push({ pack: brain.pack, by: mine.id }); continue; }
    const before = current.find((entry) => entry.pack === brain.pack);
    const { card } = readCard(brain.path);
    const entry = {
      id: before?.id ?? brainIdFor(brain.pack, new Set([...taken, ...add.map(({ id }) => id)])),
      kind: 'pack', pack: brain.pack, access: 'read', managed: true, path: brain.path, location: 'local',
      ...(brain.vaultId ? { vaultId: brain.vaultId } : {}),
      ...(card ? { card } : {}),
      // Kept from before: how the person chose to open it.
      ...(before?.policy ? { policy: before.policy } : {}),
      ...(before?.privacyCeiling ? { privacyCeiling: before.privacyCeiling } : {}),
    };
    kept.add(entry.id);
    if (!before) add.push(entry);
    else if (JSON.stringify({ ...before, card: undefined }) !== JSON.stringify({ ...entry, card: undefined }) || JSON.stringify(before.card ?? null) !== JSON.stringify(entry.card ?? null)) update.push(entry);
  }
  const remove = current.filter(({ id }) => !kept.has(id)).map(({ id, pack }) => ({ id, pack }));
  return { add, update, remove, shadowed, changed: add.length + update.length + remove.length > 0 };
}

/** Bring the registry in line with the installed packs' brains. Best effort: a vault without a registry gets one only when a pack brings a brain. */
export function syncPackBrains(vault, { home } = {}) {
  if (!vault || !existsSync(vault)) return { add: [], update: [], remove: [], shadowed: [], changed: false };
  return withBrainsLock(vault, () => {
    const plan = packBrainsPlan(vault, { home });
    if (!plan.changed) return plan;
    const registry = loadBrains(vault);
    const gone = new Set(plan.remove.map(({ id }) => id));
    const next = new Map([...plan.add, ...plan.update].map((entry) => [entry.id, entry]));
    registry.brains = registry.brains.filter(({ id }) => !gone.has(id) && !next.has(id));
    registry.brains.push(...next.values());
    saveBrains(registry, vault);
    return plan;
  });
}
