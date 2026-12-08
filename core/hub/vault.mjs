import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readUserConfig, userConfigPath } from '../config/user-config.mjs';
import { HubError } from './util.mjs';

const MAX_PATH = 1024;
const bad = (code, message) => { throw new HubError(400, code, message); };

const inside = (root, path) => {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
};

/**
 * Check a folder the person wants as their brain. Returns { path, kind, notes } where kind is
 * 'cairn' (has _brain/config.json), 'obsidian' (has .obsidian) or 'empty'. Anything else is refused:
 * a folder that does not exist, a file, a relative path, the Cairn home itself, or a folder with other content.
 */
export function inspectVaultFolder(raw, { home } = {}) {
  if (typeof raw !== 'string' || !raw.trim()) bad('invalid_arguments', 'path is required: the full path of your Obsidian vault or of an empty folder');
  const given = raw.trim().replace(/^"(.*)"$/, '$1');
  if (given.length > MAX_PATH) bad('invalid_arguments', `path is limited to ${MAX_PATH} characters`);
  if (given.includes('\0')) bad('invalid_arguments', 'path contains a NUL character');
  if (!isAbsolute(given)) bad('not_absolute', `Use the full path, for example C:\\Users\\you\\Documents\\brain (got "${given}")`);
  const path = resolve(given);
  if (!existsSync(path)) bad('not_found', `No folder at ${path}. Create it first, or check the spelling.`);
  if (!statSync(path).isDirectory()) bad('not_a_folder', `${path} is a file, not a folder.`);
  if (home && (inside(resolve(home), path) || inside(path, resolve(home)))) bad('refused', 'The brain cannot live inside the Cairn home (~/.cairn), nor contain it. Pick another folder.');
  const entries = readdirSync(path);
  if (existsSync(join(path, '_brain', 'config.json'))) return { path, kind: 'cairn', notes: [] };
  if (existsSync(join(path, '.obsidian'))) return { path, kind: 'obsidian', notes: ['This Obsidian vault has no Cairn layout yet: the team adds _brain/ and its folders when it writes its first note.'] };
  if (entries.length === 0) return { path, kind: 'empty', notes: ['The folder is empty: the team will write its first notes there. Open it as a vault in Obsidian to read them.'] };
  return bad('not_a_vault', `${path} does not look like a brain: it has no .obsidian or _brain folder and is not empty. Pick your Obsidian vault, or an empty folder.`);
}

function readConfig(home, env) {
  let config;
  try {
    config = readUserConfig({ home, env });
  } catch (error) {
    throw new HubError(409, 'config_unreadable', `The Cairn config ${userConfigPath(home, env)} cannot be read (${error.message}); fix or remove it, then try again.`);
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new HubError(409, 'config_unreadable', `The Cairn config ${userConfigPath(home, env)} is not a JSON object; fix or remove it, then try again.`);
  return config;
}

/** What connecting `path` changes in the Cairn config, without writing anything. */
export function vaultPlan(raw, { home, env = process.env } = {}) {
  const folder = inspectVaultFolder(raw, { home });
  const configFile = userConfigPath(home, env);
  const config = readConfig(home, env);
  const before = typeof config.vault === 'string' ? config.vault : null;
  const notes = [...folder.notes];
  if (env.CAIRN_BRAIN) notes.push(`CAIRN_BRAIN is set (${env.CAIRN_BRAIN}); it wins over the config when the hub or the CLI starts. Remove it to use this folder everywhere.`);
  return { path: folder.path, kind: folder.kind, configFile, before, after: folder.path, unchanged: before !== null && resolve(before) === folder.path, notes };
}

/**
 * Write config.vault safely: every other key is kept as it is, the file is written to a temporary file
 * first and renamed over the old one (never half-written), and the previous value is returned for undo.
 */
export function writeVaultConfig(path, { home, env = process.env } = {}) {
  const configFile = userConfigPath(home, env);
  const previousText = existsSync(configFile) ? readFileSync(configFile, 'utf8') : null;
  const config = readConfig(home, env);
  const before = typeof config.vault === 'string' ? config.vault : null;
  const next = { ...config, vault: path };
  const temporary = `${configFile}.tmp-${process.pid}-${Date.now()}`;
  mkdirSync(dirname(configFile), { recursive: true });
  try {
    writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    // The file changed while we prepared the write: refuse rather than overwrite someone else's edit.
    const now = existsSync(configFile) ? readFileSync(configFile, 'utf8') : null;
    if (now !== previousText) throw new HubError(409, 'refused', 'Refused: the Cairn config changed while it was being written; preview again.');
    renameSync(temporary, configFile);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  return { configFile, before, after: path };
}
