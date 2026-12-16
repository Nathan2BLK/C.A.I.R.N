// Where brain templates live: shipped with Cairn under `brain-templates/<id>/`, offered by an enabled pack
// (`contributes.brainTemplates: "brain-templates/"`, one folder per template), or any folder that holds a
// `template.json` (one being written). An id names a shipped template first, then a pack's; `<pack>:<id>`
// names one pack's template when two packs use the same id.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packSelection, readPackRecords } from '../../packs.mjs';
import { TEMPLATE_ID_PATTERN } from './manifest.mjs';

export const TEMPLATES_ROOT = fileURLToPath(new URL('../../../brain-templates', import.meta.url));
export const MANIFEST_FILE = 'template.json';
export const FILES_DIR = 'files';

// The work template's files are `vault-template/`, where they have always been: the Obsidian
// baseline generator and several tests read that folder directly, and `cairn init` without
// `--template` must keep producing exactly those bytes. Only its manifest lives with the others.
const WORK_FILES = fileURLToPath(new URL('../../../vault-template', import.meta.url));
export const DEFAULT_TEMPLATE = 'work';
const SHIPPED_FILES_ROOT = Object.freeze({ [DEFAULT_TEMPLATE]: WORK_FILES });

/** Ids of the templates shipped with Cairn, sorted. */
export function shippedTemplateIds(root = TEMPLATES_ROOT) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && TEMPLATE_ID_PATTERN.test(entry.name)
      && existsSync(join(root, entry.name, MANIFEST_FILE)))
    .map((entry) => entry.name)
    .sort();
}

function shipped(id) {
  return {
    dir: join(TEMPLATES_ROOT, id),
    filesRoot: SHIPPED_FILES_ROOT[id] ?? join(TEMPLATES_ROOT, id, FILES_DIR),
    shipped: true,
    // Copied as it is, nothing generated on top: see WORK_FILES above.
    verbatim: id === DEFAULT_TEMPLATE,
  };
}

/**
 * The brain templates enabled packs offer: [{ id, ref, pack, dir }], by pack then id. `ref` is how to name
 * it: the id alone when no shipped template and no earlier pack uses it, else `<pack>:<id>`.
 * A pack that cannot be read offers none (its problem is reported by `cairn pack list`).
 */
export function packTemplates({ home } = {}) {
  let records = [];
  let enabled = new Set();
  try {
    records = readPackRecords({ home });
    enabled = new Set(packSelection({ home }).names);
  } catch { return []; }
  const taken = new Set(shippedTemplateIds());
  const out = [];
  for (const record of records) {
    if (record.skip || !record.dir || !enabled.has(record.id)) continue;
    const entry = (record.contributes ?? []).find(({ kind }) => kind === 'brain-template');
    if (!entry) continue;
    const root = resolve(record.dir, entry.path);
    if (!existsSync(root) || !statSync(root).isDirectory()) continue;
    for (const item of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!item.isDirectory() || !TEMPLATE_ID_PATTERN.test(item.name) || !existsSync(join(root, item.name, MANIFEST_FILE))) continue;
      const ref = taken.has(item.name) ? `${record.id}:${item.name}` : item.name;
      taken.add(item.name);
      out.push({ id: item.name, ref, pack: record.id, dir: join(root, item.name) });
    }
  }
  return out;
}

/** Every template name `cairn init --template` takes without a folder: shipped ids, then the packs' refs. */
export function availableTemplateIds({ home } = {}) {
  return [...shippedTemplateIds(), ...packTemplates({ home }).map(({ ref }) => ref)];
}

const fromPack = (found) => ({ dir: found.dir, filesRoot: join(found.dir, FILES_DIR), shipped: false, verbatim: false, pack: found.pack });

/**
 * Resolves a template reference: a shipped id first, then a template an enabled pack offers (`<id>` or
 * `<pack>:<id>`), else a folder holding a `template.json`.
 * @returns {{dir: string, filesRoot: string, shipped: boolean, verbatim: boolean, pack?: string}}
 */
export function locateTemplate(reference, { cwd = process.cwd(), home } = {}) {
  const text = String(reference ?? '').trim();
  if (text && shippedTemplateIds().includes(text)) return shipped(text);
  if (text && (TEMPLATE_ID_PATTERN.test(text) || /^[a-z0-9][a-z0-9-]*:[a-z][a-z0-9-]*$/.test(text))) {
    const found = packTemplates({ home }).find(({ ref, pack, id }) => ref === text || `${pack}:${id}` === text);
    if (found) return fromPack(found);
  }
  const folder = text ? resolve(cwd, text) : null;
  if (folder && existsSync(join(folder, MANIFEST_FILE)) && statSync(folder).isDirectory()) {
    return { dir: folder, filesRoot: join(folder, FILES_DIR), shipped: false, verbatim: false };
  }
  throw new Error(`Unknown brain template: ${text || '(none)'}. Available: ${availableTemplateIds({ home }).join(', ')}. A folder that contains a ${MANIFEST_FILE} is accepted too.`);
}

/** A base template named by `extends` is always a shipped one: a template never pulls in a folder by path. */
export function locateShipped(id) {
  if (!shippedTemplateIds().includes(id)) {
    throw new Error(`extends names "${id}", which is not a template shipped with Cairn (${shippedTemplateIds().join(', ')}).`);
  }
  return shipped(id);
}
