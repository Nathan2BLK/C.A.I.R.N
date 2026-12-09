import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allowList, builtinProblems } from './agents/builtins.mjs';
import { rosterTextProblems } from './agents/roster-text.mjs';
import { readUserConfig, writeUserConfig } from './config/user-config.mjs';
import { cairnHome } from './install/state.mjs';
import { CORE_MCP_PACKS, readPackDeclarations } from './mcp/declarations.mjs';
import { PERSONAL_PACK, hasPersonalPack } from './personal/pack.mjs';
import { compareLayers, deriveLayer, resolveCollision } from './spec/layers.mjs';
import { checkPackManifest } from './spec/manifest.mjs';
import { NAME_GRAMMAR, PROTECTED_OWNER, canonicalName, protectedNames, skillFrontmatterName, skillIdentityProblem } from './spec/protected.mjs';
import { disablePlan, enablePlan, resolveRequires } from './spec/requires.mjs';
import { parseVersion } from './spec/semver.mjs';
import { currentVersion } from './version.mjs';

// Pack loading (docs/SPEC.md): every pack in packs/ is read through the manifest check, its layer is
// derived (never claimed), and one bad pack is skipped with findings instead of breaking every
// command. Nothing here throws for pack content; `findings` says what was skipped and why.

const DEFAULT_ROOT = fileURLToPath(new URL('../packs/', import.meta.url));
let packsRoot = DEFAULT_ROOT;

export const getPacksRoot = () => packsRoot;

/** Test seam: reads packs from another folder. Returns a function that restores the previous root. */
export function usePacksRoot(root) {
  const previous = packsRoot;
  packsRoot = root;
  return () => { packsRoot = previous; };
}

export class PackError extends Error {
  constructor(code, message, problems = []) {
    super(message);
    this.name = 'PackError';
    this.code = code;
    this.problems = problems;
  }
}

let cachedVersion;
const cairnVersion = () => (cachedVersion ??= currentVersion());

const readJsonFile = (path) => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
const readText = (path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
const KINDS_WITH_NAMES = ['agent', 'skill', 'mcp'];

const frontmatterName = skillFrontmatterName;

const listDirectories = (directory) => readdirSync(directory, { withFileTypes: true })
  .filter((entry) => entry.isDirectory()).map(({ name }) => name).sort((a, b) => a.localeCompare(b));

/**
 * The skills a pack folder holds: a root SKILL.md (named by its frontmatter, `cairn` by default) or
 * skills/<name>/SKILL.md. Names are kebab-case and a folder's frontmatter name must equal the folder
 * (the folder is where the skill is installed; the name is what it is called).
 */
export function readPackSkills(dir, path) {
  const target = path ?? (existsSync(join(dir, 'SKILL.md')) ? 'SKILL.md' : 'skills/');
  if (!target.endsWith('/')) {
    const file = join(dir, target);
    if (!existsSync(file)) return { skills: [], problems: [`skills points at ${target}, which is missing`] };
    const name = frontmatterName(readText(file)) || 'cairn';
    if (!NAME_GRAMMAR.test(name)) return { skills: [], problems: [`skill name ${JSON.stringify(name)} is not a kebab-case name`] };
    return { skills: [{ name, file }], problems: [] };
  }
  const root = join(dir, target);
  if (!existsSync(root)) return { skills: [], problems: path ? [`skills points at ${target}, which is missing`] : [] };
  const skills = [];
  const problems = [];
  for (const name of listDirectories(root)) {
    const file = join(root, name, 'SKILL.md');
    if (!existsSync(file)) continue;
    const problem = skillIdentityProblem(name, readText(file));
    if (problem) problems.push(problem);
    else skills.push({ name, file });
  }
  return { skills, problems };
}

function readAgents(dir, path) {
  const target = path ?? (existsSync(join(dir, 'agents.json')) ? 'agents.json' : null);
  if (!target) return { agents: [], problems: [] };
  const problems = [];
  const files = [];
  if (target.endsWith('/')) {
    const folder = join(dir, target);
    if (!existsSync(folder)) return { agents: [], problems: [`agents points at ${target}, which is missing`] };
    files.push(...readdirSync(folder).filter((name) => name.endsWith('.json')).sort((a, b) => a.localeCompare(b)).map((name) => join(folder, name)));
  } else if (existsSync(join(dir, target))) files.push(join(dir, target));
  else return { agents: [], problems: [`agents points at ${target}, which is missing`] };
  const agents = [];
  const seen = new Set();
  for (const file of files) {
    const label = file.slice(dir.length + 1).replaceAll('\\', '/');
    let value;
    try { value = readJsonFile(file); } catch (error) { problems.push(`${label} is not valid JSON: ${error.message}`); continue; }
    if (value?.agents !== undefined && !Array.isArray(value.agents)) { problems.push(`${label} "agents" must be an array`); continue; }
    for (const agent of value?.agents ?? []) {
      if (!agent || typeof agent !== 'object' || typeof agent.name !== 'string' || agent.name === '') { problems.push(`${label} has an agent without a name`); continue; }
      if (typeof agent.name !== 'string' || !NAME_GRAMMAR.test(agent.name)) { problems.push(`${label} agent name ${JSON.stringify(agent.name)} must be kebab-case (lower-case letters, digits and single hyphens)`); continue; }
      if (seen.has(agent.name)) { problems.push(`agent "${agent.name}" is defined twice in this pack`); continue; }
      seen.add(agent.name);
      if (typeof agent.roster === 'string') {
        const { shape, suspicious } = rosterTextProblems(agent.roster);
        const found = [...shape, ...suspicious];
        if (found.length > 0) problems.push(`roster line of ${agent.name}: ${found.join('; ')}`);
      }
      agents.push(agent);
    }
  }
  return { agents, problems };
}

function readBuiltins(dir, path) {
  if (typeof path !== 'string') return { entries: [], problems: [] };
  const file = join(dir, path);
  if (!existsSync(file)) return { entries: [], problems: [`builtins points at ${path}, which is missing`] };
  try { return { entries: allowList(readJsonFile(file)), problems: [] }; } catch (error) {
    return { entries: [], problems: [`${path}: ${error.message}`] };
  }
}

// Everything a pack contributes that adapters render, read once per resolution. Problems skip the pack.
function readArtifacts(record) {
  const entry = (kind) => record.contributes.find((item) => item.kind === kind)?.path;
  const agents = readAgents(record.dir, entry('agent'));
  const skills = readPackSkills(record.dir, entry('skill'));
  const builtins = readBuiltins(record.dir, entry('builtins'));
  const problems = [...agents.problems, ...skills.problems, ...builtins.problems];
  const servers = [];
  const seenServers = new Set();
  for (const item of readPackDeclarations(record.dir)) {
    const label = item.file.slice(record.dir.length + 1).replaceAll('\\', '/');
    if (item.problems.length > 0) { problems.push(`MCP declaration ${label}: ${item.problems.join('; ')}`); continue; }
    if (seenServers.has(item.value.name)) { problems.push(`MCP server "${item.value.name}" is declared twice in this pack`); continue; }
    seenServers.add(item.value.name);
    servers.push(item.value);
  }
  return { agents: agents.agents, skills: skills.skills, builtins: builtins.entries, servers, problems };
}

/**
 * Every folder in packs/ as a record: id, layer (derived), manifest findings, and `skip` when the
 * manifest check says the pack cannot load. Unreadable manifests become skipped records, never throws.
 */
export function readPackRecords({ root = packsRoot } = {}) {
  if (!existsSync(root)) return [];
  const version = cairnVersion();
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name)
    .sort((a, b) => a.localeCompare(b))
    .map((id) => {
      const dir = join(root, id);
      const base = { id, dir, origin: 'repo' };
      let manifest;
      try {
        manifest = readJsonFile(join(dir, 'pack.json'));
      } catch (error) {
        const message = error.code === 'ENOENT' ? 'pack.json is missing.' : `pack.json is not valid JSON: ${error.message}`;
        return {
          ...base, layer: deriveLayer({ id, origin: 'repo' }), claimed: null, manifest: null, version: null, requires: {}, contributes: [],
          skip: true, skipRules: ['pack-manifest'], findings: [{ rule: 'pack-manifest', severity: 'error', pack: id, message, source: 'manifest' }],
        };
      }
      const checked = checkPackManifest({ manifest, dirName: id, origin: 'repo', cairnVersion: version });
      const findings = checked.findings.map((finding) => ({ ...finding, pack: id, source: 'manifest' }));
      return {
        ...base,
        layer: checked.layer ?? deriveLayer({ id, origin: 'repo' }),
        claimed: checked.claimed,
        manifest: checked.manifest ?? (manifest && typeof manifest === 'object' && !Array.isArray(manifest) ? manifest : null),
        version: checked.manifest && parseVersion(checked.manifest.version) ? checked.manifest.version : null,
        requires: checked.requires,
        contributes: checked.contributes,
        schema: checked.schema,
        skip: checked.skip,
        skipRules: [...new Set(findings.filter((item) => item.severity === 'error' && item.rule !== 'pack-layer-claim').map((item) => item.rule))],
        findings,
      };
    });
}

// Layer first; within a layer the base pack first when `baseFirst` (agents, roster, MCP), else by id.
export const BASE_PACK = 'team';
export function orderRecords(records, { baseFirst = true } = {}) {
  return [...records].sort((a, b) => compareLayers(a.layer, b.layer)
    || (baseFirst ? Number(b.id === BASE_PACK) - Number(a.id === BASE_PACK) : 0)
    || a.id.localeCompare(b.id));
}

/**
 * Which of the named packs load, and what they contribute. Names that are not packs/ folders
 * (typos) are listed in `findings`, never thrown; the personal pack is not a packs/ folder and is
 * ignored here. Rules, in order: the manifest check (schema, `cairn` range, refused kinds, layer),
 * readable artifacts, `requires`, then collisions (B3: an earlier layer wins a name with a warning;
 * two packs of one layer: the later id is skipped whole), protected names (coach) and harness
 * built-in entries. A skip can unblock or block another pack, so the rules repeat until stable.
 * @returns {{requested: string[], loaded: string[], skipped: Array<{pack, layer, rules}>, findings: object[],
 *   agents: object[], servers: object[], skills: Array<{pack, name, file, installed}>,
 *   builtins: Array<{pack, entries}>, records: Map<string, object>}}
 */
export function resolvePackSet(names, { root = packsRoot } = {}) {
  const records = readPackRecords({ root });
  const byId = new Map(records.map((record) => [record.id, record]));
  const requested = [...new Set(names)].filter((name) => typeof name === 'string' && name !== PERSONAL_PACK).sort();
  const findings = [];
  const reported = new Set();
  const report = (finding) => {
    const key = [finding.rule, finding.pack, finding.message].join('\0');
    if (reported.has(key)) return;
    reported.add(key);
    findings.push(finding);
  };
  const skipped = new Map();
  const skip = (id, rule) => {
    if (!skipped.has(id)) skipped.set(id, new Set());
    skipped.get(id).add(rule);
  };
  const active = new Set();
  for (const id of requested) {
    const record = byId.get(id);
    if (!record) {
      report({ rule: 'pack-unknown', severity: 'warn', pack: id, message: `Enabled pack ${id} is not installed; nothing is loaded for it.` });
      skip(id, 'pack-unknown');
      continue;
    }
    for (const finding of record.findings) report(finding);
    if (record.skip) { for (const rule of record.skipRules) skip(id, rule); continue; }
    record.artifacts ??= readArtifacts(record);
    if (record.artifacts.problems.length > 0) {
      for (const problem of record.artifacts.problems) report({ rule: 'pack-artifact', severity: 'error', pack: id, message: `${id}: ${problem}; ${id} is skipped.` });
      skip(id, 'pack-artifact');
      continue;
    }
    active.add(id);
  }

  const defined = dependencyView(records);
  const dropped = new Set();
  const droppedKey = (pack, kind, name) => `${pack}\0${kind}\0${canonicalName(name)}`;
  for (let round = 0; round < 64; round += 1) {
    let changed = false;
    const requirement = resolveRequires(defined, [...active]);
    for (const finding of requirement.findings) {
      const target = /requires (\S+),/.exec(finding.message)?.[1];
      const blocked = finding.rule === 'requires-disabled' && target && skipped.has(target);
      report(blocked
        ? { ...finding, rule: 'requires-skipped', message: `${finding.pack} requires ${target}, which is skipped (${[...skipped.get(target)].join(', ')}).` }
        : finding);
    }
    for (const id of requirement.skip) {
      if (!active.has(id)) continue;
      active.delete(id);
      skip(id, 'requires');
      changed = true;
    }
    if (changed) continue;

    dropped.clear();
    const claimed = Object.fromEntries(KINDS_WITH_NAMES.map((kind) => [kind, new Map()]));
    const ordered = orderRecords([...active].map((id) => byId.get(id)), { baseFirst: false });
    for (const record of ordered) {
      const names = {
        agent: record.artifacts.agents.map(({ name }) => name),
        skill: record.artifacts.skills.map(({ name }) => name),
        mcp: record.artifacts.servers.map(({ name }) => name),
      };
      if (record.id !== PROTECTED_OWNER) {
        const taken = [
          ...protectedNames('agent', names.agent).map((name) => `agent "${name}"`),
          ...protectedNames('skill', names.skill).map((name) => `skill "${name}"`),
        ];
        if (taken.length > 0) {
          report({ rule: 'coach-protected', severity: 'error', pack: record.id, message: `Pack ${record.id} defines ${taken.join(', ')}, which only the ${PROTECTED_OWNER} pack may define; ${record.id} is skipped.` });
          skip(record.id, 'coach-protected');
          active.delete(record.id);
          changed = true;
          break;
        }
      }
      for (const kind of KINDS_WITH_NAMES) {
        for (const name of names[kind]) {
          const key = canonicalName(name);
          const prior = claimed[kind].get(key);
          if (!prior) { claimed[kind].set(key, { pack: record.id, layer: record.layer }); continue; }
          const collision = resolveCollision(prior, { pack: record.id, layer: record.layer }, { kind, name });
          if (collision.outcome === 'refuse') {
            report({ rule: collision.rule, severity: 'error', pack: record.id, packs: [prior.pack, record.id].sort(), kind, name, message: `${collision.message} ${record.id} is skipped.` });
            skip(record.id, collision.rule);
            active.delete(record.id);
            changed = true;
            break;
          }
          report({ rule: collision.rule, severity: 'warn', pack: collision.loser, packs: [collision.winner, collision.loser], kind, name, message: collision.message });
          dropped.add(droppedKey(record.id, kind, name));
        }
        if (changed) break;
      }
      if (changed) break;
    }
    if (changed) continue;

    const agentNames = new Set();
    for (const id of active) {
      for (const agent of byId.get(id).artifacts.agents) if (!dropped.has(droppedKey(id, 'agent', agent.name))) agentNames.add(agent.name);
    }
    for (const record of ordered) {
      for (const entry of record.artifacts.builtins) {
        const problems = builtinProblems(entry, { agentNames });
        if (problems.length === 0) continue;
        report({ rule: 'builtins-invalid', severity: 'error', pack: record.id, message: `${record.id}: built-in agent entry ${entry?.name ?? '?'}: ${problems.join('; ')}; ${record.id} is skipped.` });
        skip(record.id, 'builtins-invalid');
        active.delete(record.id);
        changed = true;
        break;
      }
      if (changed) break;
    }
    if (!changed) break;
  }

  const kept = (id, kind, name) => !dropped.has(droppedKey(id, kind, name));
  const loaded = orderRecords([...active].map((id) => byId.get(id)), { baseFirst: true });
  const skillOrder = orderRecords([...active].map((id) => byId.get(id)), { baseFirst: false });
  return {
    requested,
    loaded: loaded.map(({ id }) => id),
    skipped: [...skipped]
      .map(([pack, rules]) => ({ pack, layer: byId.get(pack)?.layer ?? null, rules: [...rules].sort() }))
      .sort((a, b) => a.pack.localeCompare(b.pack)),
    findings,
    agents: loaded.flatMap((record) => record.artifacts.agents.filter(({ name }) => kept(record.id, 'agent', name)).map((agent) => ({ ...agent, pack: record.id }))),
    servers: loaded.flatMap((record) => record.artifacts.servers.filter(({ name }) => kept(record.id, 'mcp', name)).map((server) => ({ ...server, pack: record.id }))),
    skills: skillOrder.flatMap((record) => record.artifacts.skills.map(({ name, file }) => ({ pack: record.id, name, file, installed: kept(record.id, 'skill', name) }))),
    builtins: loaded.map((record) => ({ pack: record.id, entries: record.artifacts.builtins })),
    records: new Map(loaded.map((record) => [record.id, record])),
  };
}

// Packs with a readable version, shaped for the dependency functions of core/spec/requires.mjs.
function dependencyView(records) {
  return records.filter((record) => record.version !== null)
    .map(({ id, layer, version, requires }) => ({ id, layer, version, requires }));
}

const definitionOf = (record) => {
  const manifest = record.manifest ?? {};
  return {
    ...manifest,
    name: record.id,
    version: record.version ?? manifest.version ?? null,
    layer: record.layer,
    ...(record.skip ? { skipped: true, problems: record.skipRules } : {}),
  };
};

/** Every pack folder as its manifest with the derived `layer`; a pack that cannot load has `skipped` and `problems`. */
export function listPackDefinitions({ root = packsRoot } = {}) {
  return readPackRecords({ root }).map(definitionOf);
}

/**
 * The enabled pack names from the user config (`packs`), or the default-enabled packs. A config that
 * is not an array of names is reported in `problems` and the defaults apply: one bad setting must not
 * break every command. Unknown names stay in `names` (they are reported when packs resolve).
 */
export function packSelection({ home, definitions = listPackDefinitions() } = {}) {
  let configured;
  let problems = [];
  try {
    configured = readUserConfig({ home }).packs;
  } catch (error) {
    problems = [{ rule: 'config-invalid', severity: 'error', message: `Config unreadable (${error.message}); default packs apply.` }];
  }
  const defaults = definitions.filter(({ defaultEnabled }) => defaultEnabled !== false).map(({ name }) => name);
  if (configured === undefined) return { names: defaults, configured: false, problems };
  if (!Array.isArray(configured) || configured.some((name) => typeof name !== 'string')) {
    return {
      names: defaults,
      configured: false,
      problems: [...problems, { rule: 'config-packs-invalid', severity: 'error', message: 'Config "packs" must be an array of pack names; default packs apply.' }],
    };
  }
  return { names: [...new Set(configured)], configured: true, problems };
}

export const enabledPackNames = ({ home, definitions } = {}) => packSelection({ home, definitions }).names;

/** `config.personal.enabled` (M4): false leaves the personal pack out of every render. Default true. */
export function userLayerEnabled({ home } = {}) {
  try {
    return readUserConfig({ home }).personal?.enabled !== false;
  } catch {
    return true;
  }
}

export function packStatus({ home } = {}) {
  const definitions = listPackDefinitions();
  const names = packSelection({ home, definitions }).names;
  const enabled = new Set(names);
  const loaded = new Set(resolvePackSet(names).loaded);
  return definitions.map((pack) => ({ ...pack, enabled: enabled.has(pack.name), loaded: loaded.has(pack.name) }));
}

// What adapters render: the enabled packs plus the personal pack when it has content and the user
// layer is on (`userLayer: false` is the doctor re-render without it).
export function installPackNames({ home, userLayer } = {}) {
  const names = enabledPackNames({ home });
  const include = userLayer ?? userLayerEnabled({ home });
  return include && hasPersonalPack(cairnHome(home)) ? [...names, PERSONAL_PACK] : names;
}

/**
 * Findings for the packs a config enables (or `packs`): manifest, layer claim, requires, collisions,
 * skipped packs, unknown names, config problems. Every item has rule, severity and its pack. A pack
 * that does not load also gets one `pack-skipped` warning saying what is missing from the render.
 * `manifest: false` leaves out the manifest-level findings (`cairn lint` already reports those).
 */
export function packFindings({ home, packs, manifest = true } = {}) {
  const selection = packSelection({ home });
  const resolved = resolvePackSet(packs ?? selection.names);
  const skipped = resolved.skipped.filter(({ rules }) => !rules.includes('pack-unknown')).map(({ pack, rules }) => ({
    rule: 'pack-skipped', severity: 'warn', pack, message: `Pack ${pack} is not rendered: ${rules.join(', ')}. Its agents, skills and MCP servers are left out until this is fixed.`,
  }));
  const findings = [...selection.problems.map((item) => ({ ...item, pack: null })), ...resolved.findings, ...skipped]
    .filter((item) => manifest || item.source !== 'manifest');
  return { selection, resolved, findings };
}

/**
 * The config change `cairn pack enable|disable` makes, without writing it: the next `packs` list
 * (definition order), the install selection it implies (plus personal when present) and `added`,
 * the required packs enabling pulls in. Refuses with a PackError naming the packs and artifact
 * when enabling would collide within a layer, a requirement cannot be met, or a pack is skipped;
 * disabling is refused while an enabled pack requires the pack. `warnings` are cross-layer
 * collisions (the earlier layer wins).
 */
export function packToggle({ home, name, enabled }) {
  const records = readPackRecords();
  const config = readUserConfig({ home });
  const ids = records.map(({ id }) => id);
  const current = new Set(packSelection({ home, definitions: records.map(definitionOf) }).names);
  const finish = (next, added, warnings = []) => {
    const packs = [...ids.filter((id) => next.has(id)), ...[...next].filter((id) => !ids.includes(id))];
    return {
      config: { ...config, packs },
      install: hasPersonalPack(cairnHome(home)) ? [...packs, PERSONAL_PACK] : packs,
      added,
      warnings,
    };
  };
  const byId = new Map(records.map((record) => [record.id, record]));
  const target = byId.get(name);
  if (!target) {
    // A name left in the config by hand (a typo) can be removed.
    if (!enabled && current.has(name)) { current.delete(name); return finish(current, []); }
    throw new PackError('pack-unknown', `Unknown pack: ${name}`);
  }
  if (!enabled) {
    if (name === PROTECTED_OWNER) throw new PackError('pack-core', `Refused: cannot disable ${name}: it owns the coordinator, the base instructions and the protected coach names, so every other pack depends on it.`);
    const plan = disablePlan(name, dependencyView(records), current);
    if (plan.refuse) {
      const many = plan.dependents.length > 1;
      throw new PackError('pack-required', `Refused: cannot disable ${name}: enabled pack${many ? 's' : ''} ${plan.dependents.join(', ')} require${many ? '' : 's'} it. Disable ${many ? 'them' : 'it'} first.`, plan.dependents);
    }
    current.delete(name);
    return finish(current, []);
  }
  const blockedMessages = (record) => record.findings.filter(({ severity, rule }) => severity === 'error' && rule !== 'pack-layer-claim').map(({ message }) => message);
  if (target.skip) throw new PackError('pack-refused', `Refused: cannot enable ${name}: ${blockedMessages(target).join(' ')}`, blockedMessages(target));
  const plan = enablePlan(name, dependencyView(records), current);
  if (plan.problems.length > 0) throw new PackError('pack-requires', `Refused: cannot enable ${name}: ${plan.problems.map(({ message }) => message).join(' ')}`, plan.problems);
  const toAdd = plan.add.includes(name) ? plan.add : [...plan.add, name];
  const next = new Set([...current, ...toAdd]);
  const fresh = new Set(toAdd.filter((id) => !current.has(id)));
  const problems = [];
  for (const id of fresh) if (byId.get(id)?.skip) problems.push(...blockedMessages(byId.get(id)).map((message) => `${id}: ${message}`));
  const resolved = resolvePackSet([...next]);
  for (const finding of resolved.findings) {
    if (finding.severity !== 'error') continue;
    if (finding.rule === 'collision-same-layer' ? finding.packs.some((id) => fresh.has(id)) : fresh.has(finding.pack)) problems.push(finding.message);
  }
  if (problems.length > 0) {
    const unique = [...new Set(problems)];
    throw new PackError('pack-refused', `Refused: cannot enable ${name}: ${unique.join(' ')}`, unique);
  }
  const warnings = resolved.findings.filter((finding) => finding.severity === 'warn' && finding.packs?.some((id) => fresh.has(id)));
  return finish(next, toAdd.filter((id) => id !== name && !current.has(id)), warnings);
}

export function setPackEnabled({ home, name, enabled }) {
  const { config, added, warnings } = packToggle({ home, name, enabled });
  writeUserConfig(config, { home });
  return {
    name,
    enabled,
    ...(added.length > 0 ? { added } : {}),
    ...(warnings.length > 0 ? { warnings: warnings.map(({ rule, message }) => ({ rule, message })) } : {}),
  };
}

// The agents a pack defines (empty when it defines none or cannot be read).
export function packAgents(name) {
  const record = readPackRecords().find(({ id }) => id === name);
  if (!record || record.skip) return [];
  return readArtifacts(record).agents;
}

// The branding at a folder (a pack's `contributes.branding` target): `brand.json` is required,
// `sources.md` is optional. Returns null when `brand.json` is missing. Exported separately so a
// test can point it at a fixture folder without touching the real packs directory.
export function readBranding(folderPath) {
  const brandFile = join(folderPath, 'brand.json');
  if (!existsSync(brandFile)) return null;
  const brand = JSON.parse(readFileSync(brandFile, 'utf8'));
  const sourcesFile = join(folderPath, 'sources.md');
  return {
    path: folderPath,
    brand,
    sources: existsSync(sourcesFile) ? readFileSync(sourcesFile, 'utf8') : null,
  };
}

// The branding a shipped pack contributes (`contributes.branding`, a folder with `brand.json` and
// `sources.md`), or null when the pack declares none. `brand.json` holds `{ name, colors, fonts,
// logos, voice }`; `sources.md` records provenance; `theme/` and `assets/` are optional and must be
// redistribution-cleared.
export function packBranding(name) {
  const packDir = join(packsRoot, name);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(packDir, 'pack.json'), 'utf8'));
  } catch {
    return null;
  }
  const folder = manifest?.contributes?.branding;
  if (typeof folder !== 'string') return null;
  const branding = readBranding(join(packDir, folder));
  return branding ? { pack: name, ...branding } : null;
}

/** The first branding contributed by the selected shipped packs (definition order), or null when none enable one. */
export function selectedBranding(packs) {
  for (const pack of shippedPackOrder(packs)) {
    const branding = packBranding(pack);
    if (branding) return branding;
  }
  return null;
}

// Names that are not pack folders (the personal pack, typos) contribute no agents or MCP servers.
export function shippedPackOrder(packs) {
  return resolvePackSet([...packs]).loaded;
}

/**
 * The agents of the selected packs, in pack order, each with its `pack`. An agent name an earlier
 * layer already defines is skipped with a finding; a pack colliding within its layer is skipped whole.
 */
export function selectedPackAgents(packs) {
  return resolvePackSet([...packs]).agents;
}

/**
 * The MCP servers a pack declares (`contributes.mcp`), each with its `pack`. A pack that cannot be
 * read declares none (`packFindings` says why).
 */
export function packMcpServers(name) {
  const record = readPackRecords().find(({ id }) => id === name);
  if (!record || record.skip) return [];
  const artifacts = readArtifacts(record);
  return artifacts.problems.length > 0 ? [] : artifacts.servers.map((server) => ({ ...server, pack: name }));
}

/** The MCP servers available to the selected packs (core declarations plus enabled packs). */
export function selectedMcpServers(packs) {
  return resolvePackSet([...CORE_MCP_PACKS, ...packs]).servers;
}
