// Where brain templates live. For now every template ships with Cairn, under `brain-templates/<id>/`.
// A template is addressed by id (shipped) or by folder (one being written, or later one a pack brings):
// either way it is a folder with a `template.json`, so nothing here needs to change when packs
// start contributing templates.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
 * Resolves a template reference: a shipped id first, else a folder holding a `template.json`.
 * @returns {{dir: string, filesRoot: string, shipped: boolean, verbatim: boolean}}
 */
export function locateTemplate(reference, { cwd = process.cwd() } = {}) {
  const text = String(reference ?? '').trim();
  if (text && shippedTemplateIds().includes(text)) return shipped(text);
  const folder = text ? resolve(cwd, text) : null;
  if (folder && existsSync(join(folder, MANIFEST_FILE)) && statSync(folder).isDirectory()) {
    return { dir: folder, filesRoot: join(folder, FILES_DIR), shipped: false, verbatim: false };
  }
  throw new Error(`Unknown brain template: ${text || '(none)'}. Available: ${shippedTemplateIds().join(', ')}. A folder that contains a ${MANIFEST_FILE} is accepted too.`);
}

/** A base template named by `extends` is always a shipped one: a template never pulls in a folder by path. */
export function locateShipped(id) {
  if (!shippedTemplateIds().includes(id)) {
    throw new Error(`extends names "${id}", which is not a template shipped with Cairn (${shippedTemplateIds().join(', ')}).`);
  }
  return shipped(id);
}
