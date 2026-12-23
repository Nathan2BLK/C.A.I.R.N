import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, parse, relative, resolve } from 'node:path';
import { configuredVault } from '../config.mjs';
import { relativeProblem } from '../security/real-path.mjs';
import { parseJson } from '../fs/json.mjs';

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

/** How the people of a brain work on it (collaboration.mjs). A brain that does not say is `solo`. */
export const COLLABORATIONS = Object.freeze(['solo', 'shared']);

/** The brain layout this Cairn reads and writes (`schema_version` in _brain/config.json). */
export const BRAIN_SCHEMA_VERSION = 2;

/**
 * The layout a brain declares: its number, 1 when it declares none (a brain from before layouts were numbered),
 * null when its config cannot be read. Read from the raw file, so a newer brain is recognised even when the rest
 * of its config means nothing to this Cairn.
 */
export function brainLayout(vault) {
  const file = join(resolve(vault), '_brain', 'config.json');
  if (!existsSync(file)) return 1;
  try {
    const declared = parseJson(readFileSync(file, 'utf8'))?.schema_version ?? 1;
    return Number.isInteger(declared) ? declared : null;
  } catch {
    return null;
  }
}

/** Refuse to write into a brain a newer Cairn made: an older one would drop what it does not know. */
export function assertBrainWritable(vault) {
  const layout = brainLayout(vault);
  if (layout === null || layout <= BRAIN_SCHEMA_VERSION) return;
  throw Object.assign(new Error(`Refused: this brain uses layout ${layout}, written by a newer Cairn; this one writes layout ${BRAIN_SCHEMA_VERSION}. Reading still works. Update Cairn to write in it. Nothing was changed.`), { code: 'brain-newer' });
}

/** Why `folder` cannot name a folder in a vault (a role or a zone), or null. */
export function folderProblem(folder) {
  if (typeof folder !== 'string') return 'is not text';
  const problem = relativeProblem(folder.replace(/[\\/]+$/, ''), { windows: true });
  return problem ? problem.replace(/^it /, '') : null;
}

/** The nearest folder at or above `start` that holds `_brain/config.json`, or null. Says nothing about trust. */
export function discoverVault(start = process.cwd()) {
  let current = resolve(start);
  if (!existsSync(current)) return null;
  if (parse(current).base && !statSync(current).isDirectory()) current = dirname(current);
  const root = parse(current).root;
  while (true) {
    if (existsSync(join(current, '_brain', 'config.json'))) return current;
    if (current === root) return null;
    current = dirname(current);
  }
}

/** The vault the user chose: CAIRN_BRAIN, else `vault` in ~/.cairn/config.json, when it exists. */
export function chosenVault(env = process.env) {
  const configured = env.CAIRN_BRAIN;
  if (configured && existsSync(configured)) return resolve(configured);
  // Read without the schema: a key this version does not know, or a wrong value elsewhere in config.json,
  // must not disconnect the brain (cairn doctor reports the config problem).
  const fallback = configuredVault({ env });
  return fallback && existsSync(fallback) ? resolve(fallback) : null;
}

// For commands the user runs: CAIRN_BRAIN, then a vault above `start`, then the configured vault. Code that
// runs unattended in a folder the user may not trust (the session hooks) uses trustedVault instead.
export function findVault(start = process.cwd(), env = process.env) {
  const configured = env.CAIRN_BRAIN;
  if (configured && existsSync(configured)) return resolve(configured);
  return discoverVault(start) ?? chosenVault({ ...env, CAIRN_BRAIN: '' });
}

/**
 * The vault a session hook may read for `start`: never one found in an arbitrary parent folder (a cloned
 * repository can ship its own `_brain/config.json` and handoff notes). The chosen vault (CAIRN_BRAIN or the
 * configured one), or a vault above `start` that is the chosen one or one of its registered brains
 * (`registered(vault)`: their paths). Returns { vault, unregistered }: `unregistered` is a vault found above
 * `start` and ignored.
 */
export function trustedVault(start = process.cwd(), { env = process.env, registered = () => [] } = {}) {
  const chosen = chosenVault(env);
  const found = discoverVault(start);
  if (!found) return { vault: chosen, unregistered: null };
  const same = (a, b) => relative(resolve(a), resolve(b)) === '';
  if (chosen && same(found, chosen)) return { vault: chosen, unregistered: null };
  let paths = [];
  try { paths = chosen ? registered(chosen) : []; } catch { paths = []; }
  if (paths.some((path) => typeof path === 'string' && same(path, found))) return { vault: found, unregistered: null };
  return { vault: chosen, unregistered: found };
}

export function loadVaultConfig(vaultRoot) {
  const vault = resolve(vaultRoot);
  const configFile = join(vault, '_brain', 'config.json');
  if (!existsSync(configFile)) {
    return {
      vault_id: basename(vault),
      owner: 'unknown',
      schema_version: 1,
      collaboration: 'solo',
      roles: { ...DEFAULT_ROLES },
      retrieval: retrievalSettings(undefined),
    };
  }

  let raw;
  try {
    raw = parseJson(readFileSync(configFile, 'utf8'));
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
  // A role folder is a relative path inside the vault, the same on every machine: never absolute, no '..',
  // no Windows device name. A bad one is dropped (a required role falls back to its default) and reported.
  const findings = [];
  for (const [role, folder] of Object.entries(roles)) {
    const problem = folderProblem(folder);
    if (!problem) continue;
    findings.push({ code: 'role-invalid', role, message: `Role ${role} in _brain/config.json is ignored: ${problem}.` });
    if (role in DEFAULT_ROLES) roles[role] = DEFAULT_ROLES[role];
    else delete roles[role];
  }
  for (const zone of Array.isArray(raw.zones) ? raw.zones : []) {
    const problem = folderProblem(zone?.folder);
    if (problem) findings.push({ code: 'zone-invalid', zone: typeof zone?.folder === 'string' ? zone.folder : null, message: `A zone in _brain/config.json is ignored: its folder ${problem}.` });
  }

  // A mode of a later Cairn reads as solo: nothing is shared by itself.
  if (raw.collaboration !== undefined && !COLLABORATIONS.includes(raw.collaboration)) {
    findings.push({ code: 'collaboration-invalid', message: `collaboration in _brain/config.json is ignored: this Cairn knows ${COLLABORATIONS.join(' and ')}.` });
  }

  return {
    vault_id: raw.vault_id ?? basename(vault),
    owner: raw.owner ?? 'unknown',
    schema_version: raw.schema_version ?? 1,
    collaboration: COLLABORATIONS.includes(raw.collaboration) ? raw.collaboration : 'solo',
    roles,
    retrieval: retrievalSettings(raw.retrieval),
    ...(findings.length ? { findings } : {}),
    // Optional name to greet the owner with (the hub); `owner` stays the login id.
    ...(typeof raw.display_name === 'string' && raw.display_name.trim() ? { display_name: raw.display_name.trim() } : {}),
  };
}

const TRIGRAM = new Set(['auto', 'on', 'off']);
const STRATEGY = new Set(['auto', 'scan', 'fts']);

/**
 * Optional `retrieval` block of `_brain/config.json`:
 *   trigram    'auto' (default: only notes written in a script without spaces get trigram rows),
 *              'on' (every note: substring and typo matching on a large brain, a larger index) or 'off'
 *   strategy   'auto' (default: score every note up to 2000 notes, FTS5 candidates above), 'scan' or 'fts'
 *   providers  ids of optional index providers installed on this machine (none by default)
 *   budget     default token budget of a context pack (2000)
 * Unknown or invalid values fall back to the default and are listed in `problems` (shown by `brain doctor`).
 */
export function retrievalSettings(raw) {
  const settings = { trigram: 'auto', strategy: 'auto', providers: [], budget: 2000, problems: [] };
  if (raw === undefined || raw === null) return settings;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    settings.problems.push('retrieval must be an object; defaults are used');
    return settings;
  }
  if (raw.trigram !== undefined) {
    if (TRIGRAM.has(raw.trigram)) settings.trigram = raw.trigram;
    else settings.problems.push('retrieval.trigram must be auto, on or off; auto is used');
  }
  if (raw.strategy !== undefined) {
    if (STRATEGY.has(raw.strategy)) settings.strategy = raw.strategy;
    else settings.problems.push('retrieval.strategy must be auto, scan or fts; auto is used');
  }
  if (raw.providers !== undefined) {
    if (Array.isArray(raw.providers) && raw.providers.every((id) => typeof id === 'string')) settings.providers = [...raw.providers];
    else settings.problems.push('retrieval.providers must be a list of provider ids; none is used');
  }
  if (raw.budget !== undefined) {
    if (Number.isInteger(raw.budget) && raw.budget >= 200 && raw.budget <= 20_000) settings.budget = raw.budget;
    else settings.problems.push('retrieval.budget must be an integer from 200 to 20000; 2000 is used');
  }
  for (const key of Object.keys(raw)) {
    if (!['trigram', 'strategy', 'providers', 'budget'].includes(key)) settings.problems.push(`retrieval.${key} is not a known setting; it is ignored`);
  }
  return settings;
}
