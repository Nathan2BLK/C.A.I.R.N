import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, parse, resolve } from 'node:path';
import { loadConfig } from '../config.mjs';

export const DEFAULT_ROLES = Object.freeze({
  work: 'Work',
  inbox: 'Inbox',
  knowledge: 'Knowledge',
  procedures: 'Procedures',
  systems: 'Systems',
  teams: 'Teams',
  people: 'People',
  maps: 'Maps',
  sources: 'Sources',
  journal: 'Journal',
  templates: 'Templates',
  attachments: 'Attachments',
});

export function findVault(start = process.cwd(), env = process.env) {
  const configured = env.CAIRN_BRAIN;
  if (configured && existsSync(configured)) return resolve(configured);

  let current = resolve(start);
  if (existsSync(current)) {
    if (parse(current).base && !statSync(current).isDirectory()) current = dirname(current);
    const root = parse(current).root;
    while (true) {
      if (existsSync(join(current, '_brain', 'config.json'))) return current;
      if (current === root) break;
      current = dirname(current);
    }
  }
  try {
    const fallback = loadConfig({ env }).vault;
    if (fallback && existsSync(fallback)) return resolve(fallback);
  } catch {
    // A malformed user config should not hide a usable explicit vault lookup.
  }
  return null;
}

export function loadVaultConfig(vaultRoot) {
  const vault = resolve(vaultRoot);
  const configFile = join(vault, '_brain', 'config.json');
  if (!existsSync(configFile)) {
    return {
      vault_id: basename(vault),
      owner: 'unknown',
      schema_version: 1,
      roles: { ...DEFAULT_ROLES },
    };
  }

  let raw;
  try {
    raw = JSON.parse(readFileSync(configFile, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read vault config ${configFile}: ${error.message}`);
  }

  let roles = { ...DEFAULT_ROLES };
  if (raw.roles !== undefined) {
    if (!raw.roles || typeof raw.roles !== 'object' || Array.isArray(raw.roles)) {
      throw new Error('Vault config roles must be an object');
    }
    const missing = Object.keys(DEFAULT_ROLES).filter((role) => !(role in raw.roles));
    if (missing.length > 0) throw new Error(`Vault config removes required role(s): ${missing.join(', ')}`);
    roles = { ...raw.roles };
  }

  return {
    vault_id: raw.vault_id ?? basename(vault),
    owner: raw.owner ?? 'unknown',
    schema_version: raw.schema_version ?? 1,
    roles,
    // Optional name to greet the owner with (the hub); `owner` stays the login id.
    ...(typeof raw.display_name === 'string' && raw.display_name.trim() ? { display_name: raw.display_name.trim() } : {}),
  };
}
