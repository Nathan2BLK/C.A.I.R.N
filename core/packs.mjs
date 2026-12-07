import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readUserConfig } from './config/user-config.mjs';
import { cairnHome } from './install/state.mjs';
import { PERSONAL_PACK, hasPersonalPack } from './personal/pack.mjs';

const packsRoot = fileURLToPath(new URL('../packs/', import.meta.url));

export function listPackDefinitions() {
  return readdirSync(packsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => {
      try {
        const manifest = JSON.parse(readFileSync(join(packsRoot, name, 'pack.json'), 'utf8'));
        if (manifest.name !== name) throw new Error(`Pack directory ${name} declares ${manifest.name}`);
        return manifest;
      } catch (error) {
        throw new Error(`Cannot read pack ${name}: ${error.message}`);
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function enabledPackNames({ home, definitions = listPackDefinitions() } = {}) {
  const configured = readUserConfig({ home }).packs;
  if (configured === undefined) {
    return definitions.filter(({ defaultEnabled }) => defaultEnabled !== false).map(({ name }) => name);
  }
  if (!Array.isArray(configured) || configured.some((name) => typeof name !== 'string')) {
    throw new Error('User config packs must be an array of pack names');
  }
  return [...new Set(configured)];
}

export function packStatus({ home } = {}) {
  const definitions = listPackDefinitions();
  const enabled = new Set(enabledPackNames({ home, definitions }));
  return definitions.map((pack) => ({ ...pack, enabled: enabled.has(pack.name) }));
}

// What adapters render: the enabled packs plus the personal pack when ~/.cairn/packs/personal has content.
export function installPackNames({ home } = {}) {
  const names = enabledPackNames({ home });
  return hasPersonalPack(cairnHome(home)) ? [...names, PERSONAL_PACK] : names;
}
