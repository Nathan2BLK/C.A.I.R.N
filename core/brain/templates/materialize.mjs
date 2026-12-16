// Writes a composed brain template into an empty folder: this is what `cairn init` does, and what
// the template validation does in a temporary folder before it lints the result.
import {
  copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { buildCard, CARD_PATH } from './card.mjs';
import { generateExplorerCss } from './explorer.mjs';
import { parseJson } from '../../fs/json.mjs';

export const EXPLORER_SNIPPET = '.obsidian/snippets/cairn-explorer.css';

function markdownFiles(root) {
  const files = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory() && entry.name !== '.git') files.push(...markdownFiles(path));
    else if (entry.isFile() && path.endsWith('.md')) files.push(path);
  }
  return files;
}

/** Fills the `{{owner}}` and `{{vault_id}}` placeholders and puts the default Obsidian layout in place. */
export function personalizeVault(vault, { owner, vaultId = basename(vault) }) {
  const configFile = join(vault, '_brain', 'config.json');
  writeFileSync(configFile, readFileSync(configFile, 'utf8')
    .replaceAll('{{owner}}', JSON.stringify(owner).slice(1, -1))
    .replaceAll('{{vault_id}}', JSON.stringify(vaultId).slice(1, -1)));
  for (const note of markdownFiles(vault)) {
    writeFileSync(note, readFileSync(note, 'utf8').replaceAll('{{owner}}', owner));
  }
  // Obsidian reopens the last layout, so a default workspace.json is how Home opens at startup
  // without a plugin. It is git-ignored in the vault (layout is per machine), so it ships as a
  // default under _brain/ and is copied into place here.
  const defaultWorkspace = join(vault, '_brain', 'obsidian', 'workspace.default.json');
  if (existsSync(defaultWorkspace) && existsSync(join(vault, '.obsidian'))) {
    copyFileSync(defaultWorkspace, join(vault, '.obsidian', 'workspace.json'));
  }
}

/** The zones as the vault config records them: the folder, and the default labels when a zone has some. */
export function configZones(zones) {
  return zones.map((zone) => ({ folder: zone.folder, ...zone.defaults }));
}

function recordTemplate(vault, composed, vaultId) {
  const configFile = join(vault, '_brain', 'config.json');
  const config = parseJson(readFileSync(configFile, 'utf8'));
  // A zone may take over a role, so `cairn brain new --type <t>` files that type there by default.
  const roles = { ...config.roles };
  for (const zone of composed.zones) for (const role of zone.roles ?? []) roles[role] = zone.folder;
  writeFileSync(configFile, `${JSON.stringify({
    ...config,
    ...(config.roles ? { roles } : {}),
    // Existing config readers pick the keys they know, so these two are invisible to them.
    template: { id: composed.id, version: composed.version },
    zones: configZones(composed.zones),
  }, null, 2)}\n`);
  writeFileSync(join(vault, CARD_PATH), `${JSON.stringify(buildCard(composed), null, 2)}\n`);
}

/**
 * @param {object} composed result of composeTemplate, without findings
 * @param {string} vault an empty (or missing) folder
 * @param {{owner: string, vaultId?: string, record?: boolean}} options `record: false` writes the
 *   files only: it is the plain `cairn init`, whose output must stay what it has always been.
 */
export function materializeTemplate(composed, vault, { owner, vaultId = basename(vault), record = true }) {
  mkdirSync(vault, { recursive: true });
  for (const [path, source] of composed.files) {
    const target = join(vault, ...path.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
  }
  if (!composed.verbatim && existsSync(join(vault, '.obsidian'))) {
    const snippet = join(vault, ...EXPLORER_SNIPPET.split('/'));
    mkdirSync(dirname(snippet), { recursive: true });
    writeFileSync(snippet, generateExplorerCss(composed.zones), 'utf8');
  }
  personalizeVault(vault, { owner, vaultId });
  if (record) recordTemplate(vault, composed, vaultId);
  return { vault, files: composed.files.size };
}
