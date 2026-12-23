import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allowList, builtinProblems } from './agents/builtins.mjs';
import { readModes } from './agents/modes.mjs';
import { mergePackModels, readModelsContribution } from './config/pack-models.mjs';
import { rosterTextProblems } from './agents/roster-text.mjs';
import { readUserConfig, withUserConfigLock, writeUserConfig } from './config/user-config.mjs';
import { PACK_CHOICES_KEY, agentIsOff, agentNeeds, readAgentsOff, splitNeeds, withAgentChoice } from './pack-choices.mjs';
import { featureOffMessage, featureOn } from './features.mjs';
import { activeProfile, modulePartProblems, modulePart, moduleProblems, moduleStates, readModuleChoices, readModules, readProfiles, withModuleChoice, withoutModules } from './pack-modules.mjs';
import { cairnHome } from './install/state.mjs';
import { CORE_MCP_PACKS, readPackDeclarations } from './mcp/declarations.mjs';
import { PERSONAL_PACK, hasPersonalPack } from './personal/pack.mjs';
import { loadedWords } from './pack-source/loaded-words.mjs';
import { readPackRecipes, readsFiles } from './recipes/model.mjs';
import { assertPolicyAllows, readPolicies } from './policy/org.mjs';
import { hashDirectory } from './spec/hash.mjs';
import { compareLayers, deriveLayer, resolveCollision } from './spec/layers.mjs';
import { isExternalSource, lockPath, readLock } from './spec/lock.mjs';
import { checkPackManifest } from './spec/manifest.mjs';
import { NAME_GRAMMAR, PROTECTED_OWNER, canonicalName, protectedNames, skillFrontmatterName, skillIdentityProblem } from './spec/protected.mjs';
import { disablePlan, enablePlan, resolveRequires } from './spec/requires.mjs';
import { outgrownByMajor, parseVersion } from './spec/semver.mjs';
import { currentVersion } from './version.mjs';
import { parseJson } from './fs/json.mjs';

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

// Packs added with `cairn pack add` live in the Cairn home (~/.cairn/packs/<id>), next to the personal
// pack. Which home is read: the `home` option, else the home of the running command (`withPacksHome`),
// else the test seam (`usePacksHome`), else CAIRN_HOME or ~/.cairn.
const homeContext = new AsyncLocalStorage();
let homeOverride = null;

/** Runs `action` with `home` as the Cairn home external packs are read from (sync or async). */
export function withPacksHome(home, action) {
  return homeContext.run({ home: cairnHome(home) }, action);
}

// One pass over the install state (a render of every tool, the budget, the checks) asks for the same packs hundreds
// of times. Inside `withPackReads` they are read and hashed once: with a large pack that is 180 000 file operations
// less per pass, tens of seconds on a computer whose antivirus looks at each one. Only for passes that read: a
// change made to a pack or to the config inside the scope is not seen.
const packReads = new AsyncLocalStorage();

/** Runs `action` (sync or async), which only reads packs, with each pack read once. A scope inside another joins it. */
export function withPackReads(action) {
  return packReads.getStore() ? action() : packReads.run(new Map(), action);
}

function readOnce(key, read) {
  const kept = packReads.getStore();
  if (!kept) return read();
  if (!kept.has(key)) kept.set(key, read());
  return kept.get(key);
}

/**
 * Runs `action` with `home` as the Cairn home external packs are read from, unless a command or test
 * already chose one (an adapter's render then follows its caller, e.g. a check rendering into a scratch home).
 */
export function withDefaultPacksHome(home, action) {
  return homeContext.getStore() || homeOverride !== null ? action() : withPacksHome(home, action);
}

/** Test seam: reads external packs from another Cairn home. Returns a function that restores the previous one. */
export function usePacksHome(home) {
  const previous = homeOverride;
  homeOverride = home === null || home === undefined ? null : cairnHome(home);
  return () => { homeOverride = previous; };
}

export const packsHome = (home) => (home !== undefined && home !== null
  ? cairnHome(home)
  : homeContext.getStore()?.home ?? homeOverride ?? cairnHome());

/** The folder an external pack is installed in: <home>/packs/<id>. */
export const externalPacksRoot = (home) => join(packsHome(home), 'packs');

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

const readJsonFile = (path) => parseJson(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
const readText = (path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
// Kinds whose names are claimed across packs (collisions: an earlier layer wins, one layer refuses).
const KINDS_WITH_NAMES = ['agent', 'skill', 'mcp', 'mode'];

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

// The coordinator modes a pack contributes (`contributes.modes`, one JSON file). An invalid file
// refuses the pack: its texts would land in the coordinator's always-loaded contract.
function readPackModes(dir, path) {
  if (typeof path !== 'string') return { modes: [], problems: [] };
  const file = join(dir, path);
  if (!existsSync(file)) return { modes: [], problems: [`modes points at ${path}, which is missing`] };
  let value;
  try { value = readJsonFile(file); } catch (error) { return { modes: [], problems: [`${path} is not valid JSON: ${error.message}`] }; }
  const { modes, problems } = readModes(value);
  return { modes, problems: problems.map((problem) => `${path}: ${problem}`) };
}

// The model catalogues, tier sets and tier presets a pack contributes (`contributes.models`, one JSON
// file, core/config/pack-models.mjs). An invalid file refuses the pack, like any rendered artifact.
function readPackModels(dir, path) {
  if (typeof path !== 'string') return { models: null, problems: [] };
  const file = join(dir, path);
  if (!existsSync(file)) return { models: null, problems: [`models points at ${path}, which is missing`] };
  let value;
  try { value = readJsonFile(file); } catch (error) { return { models: null, problems: [`${path} is not valid JSON: ${error.message}`] }; }
  const { models, problems } = readModelsContribution(value);
  return { models, problems: problems.map((problem) => `${path}: ${problem}`) };
}

// Everything a pack contributes that adapters render, read once per resolution. Problems skip the pack.
function readArtifacts(record) {
  const entry = (kind) => record.contributes.find((item) => item.kind === kind)?.path;
  const agents = readAgents(record.dir, entry('agent'));
  const skills = readPackSkills(record.dir, entry('skill'));
  const builtins = readBuiltins(record.dir, entry('builtins'));
  const modes = readPackModes(record.dir, entry('modes'));
  const models = readPackModels(record.dir, entry('models'));
  const recipes = readPackRecipes(record.dir, entry('recipe'));
  const problems = [...agents.problems, ...skills.problems, ...builtins.problems, ...modes.problems, ...models.problems, ...recipes.problems];
  const servers = [];
  const seenServers = new Set();
  for (const item of readPackDeclarations(record.dir)) {
    const label = item.file.slice(record.dir.length + 1).replaceAll('\\', '/');
    if (item.problems.length > 0) { problems.push(`MCP declaration ${label}: ${item.problems.join('; ')}`); continue; }
    if (seenServers.has(item.value.name)) { problems.push(`MCP server "${item.value.name}" is declared twice in this pack`); continue; }
    seenServers.add(item.value.name);
    servers.push(item.value);
  }
  return { agents: agents.agents, skills: skills.skills, builtins: builtins.entries, modes: modes.modes, models: models.models, recipes: recipes.recipes, servers, problems };
}

// A third-party pack made for an earlier major ("cairn": "<1" on 1.x) still loads, with a
// `pack-range-major` warning and a fix, when the major is the only thing its range misses: a pack
// does not stop working because Cairn crossed a major number. Any other range failure (this Cairn
// is too old, an exact pin) still skips it. Packs shipped with Cairn are never tolerated: they must
// satisfy their range (test/pack-compat.test.mjs).
export const RANGE_MAJOR = 'pack-range-major';
function majorTolerance(findings, { id, origin, range, version }) {
  if (origin === 'repo' || typeof range !== 'string' || version === undefined) return findings;
  const blocking = findings.filter(({ severity, rule }) => severity === 'error' && rule !== 'pack-layer-claim');
  if (blocking.length !== 1 || blocking[0].rule !== UNSATISFIED) return findings;
  let outgrown = false;
  try { outgrown = outgrownByMajor(version, range); } catch { outgrown = false; }
  if (!outgrown) return findings;
  return findings.map((finding) => (finding.rule !== UNSATISFIED ? finding : {
    ...finding,
    rule: RANGE_MAJOR,
    severity: 'warn',
    message: `${id} declares Cairn ${range}, made for an earlier major; this is ${version}. Loaded anyway: check it works, then ask its author for a release that declares this major.`,
    fix: `Run \`cairn pack update ${id}\` for a version made for Cairn ${version.split('.')[0]}.x, or disable it (\`cairn pack disable ${id}\`) if it misbehaves.`,
  }));
}

// One pack folder as a record. `dirName` is checked against the manifest name when given.
// `grant` is a layer the user gave an external pack when adding it (`cairn pack add --org`); the
// pack's own claim never decides its layer, but a claim that matches the grant is not an error.
function recordFor({ id, dir, origin, version, checkName = true, grant = null }) {
  const base = { id, dir, origin };
  let manifest;
  try {
    manifest = readJsonFile(join(dir, 'pack.json'));
  } catch (error) {
    const message = error.code === 'ENOENT' ? 'pack.json is missing.' : `pack.json is not valid JSON: ${error.message}`;
    return {
      ...base, layer: deriveLayer({ id, origin }), claimed: null, manifest: null, version: null, requires: {}, contributes: [],
      skip: true, skipRules: ['pack-manifest'], findings: [{ rule: 'pack-manifest', severity: 'error', pack: id, message, source: 'manifest' }],
    };
  }
  const checked = checkPackManifest({ manifest, ...(checkName ? { dirName: id } : {}), origin, cairnVersion: version });
  const findings = majorTolerance(checked.findings
    .filter((finding) => !(grant && finding.rule === 'pack-layer-claim' && checked.claimed === grant))
    .map((finding) => ({ ...finding, pack: id, source: 'manifest' })), { id, origin, range: manifest?.cairn, version });
  return {
    ...base,
    ...(grant ? { granted: grant } : {}),
    layer: grant ?? checked.layer ?? deriveLayer({ id, origin }),
    claimed: checked.claimed,
    manifest: checked.manifest ?? (manifest && typeof manifest === 'object' && !Array.isArray(manifest) ? manifest : null),
    version: checked.manifest && parseVersion(checked.manifest.version) ? checked.manifest.version : null,
    requires: checked.requires,
    contributes: checked.contributes,
    schema: checked.schema,
    skip: findings.some((item) => item.severity === 'error' && item.rule !== 'pack-layer-claim'),
    skipRules: [...new Set(findings.filter((item) => item.severity === 'error' && item.rule !== 'pack-layer-claim').map((item) => item.rule))],
    findings,
  };
}

/** A pack folder outside packs/ (a checkout, a download) as a record with its artifacts; nothing is installed. */
export function readPackFolder(dir, { id, origin = 'external', grant = null } = {}) {
  let name = id;
  if (name === undefined) {
    try { name = readJsonFile(join(dir, 'pack.json'))?.name; } catch { name = undefined; }
  }
  const record = recordFor({ id: typeof name === 'string' ? name : 'unknown', dir, origin, version: cairnVersion(), checkName: typeof name === 'string', grant });
  if (!record.skip) record.artifacts = readArtifacts(record);
  return record;
}

// `cairn pack enable <id> --force` (docs/SPEC.md, "Versioning"): the user chose to load a pack whose
// `cairn` range leaves out this Cairn. Kept in the config as {"packCompat": {"<id>": "<pack version>"}};
// it holds only for that version of the pack and only when the range is the one reason the pack
// cannot load. The pack then loads with a `cairn-version-forced` warning instead of being skipped.
export const COMPAT_KEY = 'packCompat';
const UNSATISFIED = 'cairn-version-unsatisfied';

/** The `packCompat` overrides of a config (an object of pack id to pack version), or {}. */
export function compatOverrides(config) {
  const value = config?.[COMPAT_KEY];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([, version]) => typeof version === 'string'));
}

function readCompatOverrides(home) {
  return readOnce(`compat\0${packsHome(home)}`, () => { try { return compatOverrides(readUserConfig({ home: packsHome(home) })); } catch { return {}; } });
}

// What this person chose inside their packs (config `packChoices`): the agents turned off (core/pack-choices.mjs)
// and the optional modules (core/pack-modules.mjs). A preview plans on a config not written yet: `withPlannedChoices` makes every resolve inside it read that config instead.
const plannedChoices = new AsyncLocalStorage();

/** Runs `action` (sync or async) with the agents and modules as `config` says, without writing it. */
export function withPlannedChoices(config, action) {
  return plannedChoices.run({ off: readAgentsOff(config).off, modules: readModuleChoices(config).choices }, action);
}

function readConfigAgentsOff(home) {
  const planned = plannedChoices.getStore();
  if (planned) return planned.off;
  return readOnce(`off\0${packsHome(home)}`, () => { try { return readAgentsOff(readUserConfig({ home: packsHome(home) })).off; } catch { return new Map(); } });
}

function readConfigModules(home) {
  const planned = plannedChoices.getStore();
  if (planned) return planned.modules;
  try { return readModuleChoices(readUserConfig({ home: packsHome(home) })).choices; } catch { return new Map(); }
}

/** Whether optional modules count here. While the switch is off every pack is whole, as on a Cairn that does not know them. */
export const modulesOn = (home) => featureOn('pack-modules', { home: packsHome(home) });

/** What is wrong with the modules of a pack record (shape, then names and modes), as sentences. Empty when it has none. */
export function recordModuleProblems(record) {
  const shape = moduleProblems(record.manifest);
  // A part that cannot be read is already a problem of its own: do not also call it missing.
  return shape.length || packArtifacts(record).problems.length ? shape : modulePartProblems(readModules(record.manifest), packArtifacts(record)).problems;
}

/** True when the only reason `record` cannot load is its `cairn` range (what `--force` may override). */
export const onlyCairnRange = (record) => Boolean(record?.skip) && record.skipRules.length === 1 && record.skipRules[0] === UNSATISFIED;

function applyCompat(record, overrides) {
  if (!onlyCairnRange(record) || record.version === null || overrides[record.id] !== record.version) return record;
  return {
    ...record,
    skip: false,
    skipRules: [],
    forced: true,
    findings: record.findings.map((finding) => (finding.rule !== UNSATISFIED ? finding : {
      ...finding, rule: 'cairn-version-forced', severity: 'warn',
      message: `${finding.message} Loaded anyway: enabled with --force (config ${COMPAT_KEY}).`,
    })),
  };
}

const refuseRecord = (record, rule, message) => ({
  ...record,
  skip: true,
  skipRules: [...new Set([...record.skipRules, rule])],
  findings: [...record.findings, { rule, severity: 'error', pack: record.id, message, source: 'pin' }],
});

// Content hashes of external packs, remembered while the folder's files keep their size and time.
const pinCache = new Map();
function folderSignature(dir) {
  let count = 0;
  let size = 0;
  let latest = 0;
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const stat = lstatSync(path);
      count += 1;
      if (stat.isDirectory() && !stat.isSymbolicLink()) visit(path);
      else { size += stat.size; latest = Math.max(latest, stat.mtimeMs); }
    }
  };
  visit(dir);
  return `${count}:${size}:${latest}`;
}
function pinnedHash(dir) {
  const signature = folderSignature(dir);
  const cached = pinCache.get(dir);
  if (cached?.signature === signature) return cached.sha256;
  const { sha256 } = hashDirectory(dir);
  pinCache.set(dir, { signature, sha256 });
  return sha256;
}

/**
 * The packs added with `cairn pack add`: every folder of <home>/packs except the personal pack. An
 * external pack loads only while the lock pins it: an entry for its id with an external source, the
 * same version and the content hash of the folder as it is now. Anything else is skipped with a
 * finding (fail closed), and so is an id that a pack of the Cairn repository already has.
 */
function readExternalRecords({ home, version, taken }) {
  const root = externalPacksRoot(home);
  if (!existsSync(root)) return [];
  const lock = readLock(lockPath(packsHome(home)));
  const locked = new Map((lock.ok ? lock.lock.packs : []).map((entry) => [entry.id, entry]));
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== PERSONAL_PACK && !entry.name.startsWith('.'))
    .map(({ name }) => name)
    .sort((a, b) => a.localeCompare(b))
    .map((id) => {
      const dir = join(root, id);
      const entry = locked.get(id);
      // The org layer of an external pack is granted by its user at `cairn pack add --org` and kept in the lock.
      const grant = entry && isExternalSource(entry) && entry.layer === 'org' ? 'org' : null;
      const record = recordFor({ id, dir, origin: 'external', version, grant });
      if (entry) record.source = entry.source;
      if (taken.has(id)) return refuseRecord(record, 'pack-id-taken', `External pack ${id} has the id of a pack shipped with Cairn; the shipped pack is used. Remove it with \`cairn pack remove ${id}\`.`);
      if (!lock.ok) return refuseRecord(record, 'pack-unpinned', `External pack ${id} is not loaded: packs.lock.json is not valid, so nothing pins it.`);
      if (!entry || !isExternalSource(entry)) return refuseRecord(record, 'pack-unpinned', `External pack ${id} is not pinned in packs.lock.json; add it again with \`cairn pack add\`.`);
      let sha256;
      try { sha256 = pinnedHash(dir); } catch (error) {
        return refuseRecord(record, 'pack-pin-mismatch', `External pack ${id} cannot be read to check its pin (${error.code ?? error.message}).`);
      }
      if (sha256 !== entry.sha256 || (record.version !== null && record.version !== entry.version)) {
        return refuseRecord(record, 'pack-pin-mismatch', `External pack ${id} changed since it was added (pinned ${entry.version} ${entry.sha256.slice(0, 12)}, found ${record.version ?? '?'} ${sha256.slice(0, 12)}); run \`cairn pack update ${id}\` to validate and pin it again.`);
      }
      return record;
    });
}

/**
 * Every pack as a record: the folders of packs/ in the Cairn repository, then the external packs of
 * the Cairn home. Each has its id, layer (derived), manifest findings, and `skip` when the manifest
 * check (or, for an external pack, the pin) says the pack cannot load. Unreadable manifests become
 * skipped records, never throws.
 */
export function readPackRecords({ root = packsRoot, home, external = true, compat } = {}) {
  const overrides = compat ?? readCompatOverrides(home);
  // A new list each time, as without the scope: callers may sort it. The records are shared, and never changed.
  return [...readOnce(['records', root, external ? packsHome(home) : '', JSON.stringify(overrides)].join('\0'), () => readPackRecordsNow({ root, home, external, overrides }))];
}

function readPackRecordsNow({ root, home, external, overrides }) {
  const version = cairnVersion();
  const shipped = !existsSync(root) ? [] : readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name)
    .sort((a, b) => a.localeCompare(b))
    .map((id) => applyCompat(recordFor({ id, dir: join(root, id), origin: 'repo', version }), overrides));
  if (!external) return shipped;
  return [...shipped, ...readExternalRecords({ home, version, taken: new Set(shipped.map(({ id }) => id)) }).map((record) => applyCompat(record, overrides))];
}

// Layer first; within a layer the base pack first when `baseFirst` (agents, roster, modes, MCP), else by id.
// The base pack owns the coordinator, the base instructions and the protected names. It is always on.
export const BASE_PACK = 'core';
// Pack ids of earlier versions and the packs that took over their content. A config that still names
// one is read as its successors, so nothing an existing user had disappears.
export const RENAMED_PACKS = Object.freeze({ team: Object.freeze(['core', 'dev', 'creative']) });

const listed = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join(''));

/** What to say when a command names a pack id that no longer exists, or null. */
export function renamedPackMessage(name, installed = []) {
  if (!Object.hasOwn(RENAMED_PACKS, name) || installed.includes(name)) return null;
  return `Pack ${name} was split into ${listed(RENAMED_PACKS[name])}; use those names (\`cairn pack list\` shows them). A config that still lists ${name} is read as all of them.`;
}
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
 * two packs of one layer: the later id is skipped whole; checked for agents, skills, MCP servers
 * and coordinator modes), protected names (coach) and harness
 * built-in entries. A part of an optional module the person left out (`modules`) is not there at all: it is not
 * rendered and claims no name; `modulesOff` lists what left with it. A skip can unblock or block another pack, so the rules repeat until stable.
 * @returns {{requested: string[], loaded: string[], skipped: Array<{pack, layer, rules}>, findings: object[],
 *   agents: object[], servers: object[], skills: Array<{pack, name, file, installed}>,
 *   builtins: Array<{pack, entries}>, modes: Array<{pack, name, route, rules}>, recipes: object[],
 *   modulesOff: Array<{pack, module, agents: string[]}>, records: Map<string, object>}}
 */
export function resolvePackSet(names, { root = packsRoot, home, compat, agentsOff = readConfigAgentsOff(home), modules = readConfigModules(home) } = {}) {
  const every = readPackRecords({ root, home, compat });
  // An external folder with the id of a shipped pack never replaces it; it is only reported.
  const shadows = every.filter((record) => record.skipRules?.includes('pack-id-taken'));
  const records = every.filter((record) => !shadows.includes(record));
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
  // The parts of each pack this person has: the whole pack, less the modules they left out.
  const useModules = modulesOn(home);
  const chosen = new Map();
  const modulesOff = [];
  const partsOf = (record) => chosen.get(record.id) ?? record.artifacts;
  for (const shadow of shadows) {
    if (requested.includes(shadow.id)) for (const finding of shadow.findings.filter(({ rule }) => rule === 'pack-id-taken')) report({ ...finding, severity: 'warn' });
  }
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
    if (useModules && (record.manifest?.modules !== undefined || record.manifest?.profiles !== undefined)) {
      const problems = recordModuleProblems(record);
      if (problems.length > 0) {
        for (const problem of problems) report({ rule: 'pack-modules', severity: 'error', pack: id, message: `${id}: ${problem} ${id} is skipped.` });
        skip(id, 'pack-modules');
        continue;
      }
      const states = moduleStates(readModules(record.manifest), modules.get(id));
      chosen.set(id, withoutModules(record.artifacts, states));
      for (const module of states) if (!module.on) modulesOff.push({ pack: id, module: module.id, agents: module.parts.agents });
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
      const parts = partsOf(record);
      const names = {
        agent: parts.agents.map(({ name }) => name),
        skill: parts.skills.map(({ name }) => name),
        mcp: parts.servers.map(({ name }) => name),
        mode: parts.modes.map(({ name }) => name),
      };
      if (record.id !== PROTECTED_OWNER) {
        // The whole pack: a protected name is refused even in a module that is off.
        const taken = [
          ...protectedNames('agent', record.artifacts.agents.map(({ name }) => name)).map((name) => `agent "${name}"`),
          ...protectedNames('skill', record.artifacts.skills.map(({ name }) => name)).map((name) => `skill "${name}"`),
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
      for (const agent of partsOf(byId.get(id)).agents) if (!dropped.has(droppedKey(id, 'agent', agent.name))) agentNames.add(agent.name);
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
    // An agent the person turned off (config packChoices) is left out of every render, like a dropped one;
    // `agentsOff` lists those that existed, so screens and checks can show them as off.
    agents: loaded.flatMap((record) => partsOf(record).agents.filter(({ name }) => kept(record.id, 'agent', name) && !agentIsOff(agentsOff, record.id, name)).map((agent) => ({ ...agent, pack: record.id }))),
    agentsOff: loaded.flatMap((record) => partsOf(record).agents.filter(({ name }) => agentIsOff(agentsOff, record.id, name)).map(({ name }) => ({ pack: record.id, name }))),
    servers: loaded.flatMap((record) => partsOf(record).servers.filter(({ name }) => kept(record.id, 'mcp', name)).map((server) => ({ ...server, pack: record.id, origin: record.origin }))),
    skills: skillOrder.flatMap((record) => partsOf(record).skills.map(({ name, file }) => ({ pack: record.id, name, file, installed: kept(record.id, 'skill', name) }))),
    builtins: loaded.map((record) => ({ pack: record.id, entries: record.artifacts.builtins })),
    modes: loaded.flatMap((record) => partsOf(record).modes.filter(({ name }) => kept(record.id, 'mode', name)).map((mode) => ({ ...mode, pack: record.id }))),
    models: loaded.filter((record) => record.artifacts.models).map((record) => ({ pack: record.id, models: record.artifacts.models })),
    recipes: loaded.flatMap((record) => partsOf(record).recipes.map((recipe) => ({ ...recipe, pack: record.id }))),
    modulesOff: modulesOff.filter(({ pack }) => active.has(pack)),
    records: new Map(loaded.map((record) => [record.id, record])),
  };
}

// Packs with a readable version, shaped for the dependency functions of core/spec/requires.mjs.
export function dependencyView(records) {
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
    ...(record.origin === 'external' ? { origin: 'external', defaultEnabled: false, ...(record.source ? { source: record.source } : {}) } : {}),
    ...(record.skip ? { skipped: true, problems: record.skipRules } : {}),
    // Out of the pack's `cairn` range: `pack list` and doctor flag it; `forced` when enabled with --force.
    ...(record.findings?.some(({ rule }) => rule === UNSATISFIED || rule === 'cairn-version-forced') ? { incompatible: true } : {}),
    ...(record.forced ? { forced: true } : {}),
    // Made for an earlier major ("<1" on 1.x) and loaded anyway with a `pack-range-major` warning.
    ...(record.findings?.some(({ rule }) => rule === RANGE_MAJOR) ? { rangeMajor: true } : {}),
  };
};

/** Every pack folder as its manifest with the derived `layer`; a pack that cannot load has `skipped` and `problems`. */
export function listPackDefinitions({ root = packsRoot, home } = {}) {
  return readPackRecords({ root, home }).filter((record) => !record.skipRules?.includes('pack-id-taken')).map(definitionOf);
}

/**
 * The enabled pack names from the user config (`packs`), or the default-enabled packs. A config that
 * is not an array of names is reported in `problems` and the defaults apply: one bad setting must not
 * break every command. Unknown names stay in `names` (they are reported when packs resolve).
 * Two rules keep an older or hand-edited config working: a renamed pack id (`team`) is read as its
 * successors, with one `pack-renamed` info, and the base pack is part of every selection even when
 * the list leaves it out (it cannot be disabled, and every other pack needs it).
 */
export function packSelection({ home, definitions = listPackDefinitions({ home }), config } = {}) {
  let configured;
  let problems = [];
  try {
    configured = (config ?? readUserConfig({ home })).packs;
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
  const installed = definitions.map(({ name }) => name);
  // Both rules need the base pack to exist: a packs folder without it (a fixture) is read as written.
  if (!installed.includes(BASE_PACK)) return { names: [...new Set(configured)], configured: true, problems };
  const names = [];
  for (const name of configured) {
    if (renamedPackMessage(name, installed) === null) { names.push(name); continue; }
    const successors = RENAMED_PACKS[name].filter((id) => installed.includes(id));
    names.push(...successors);
    problems = [...problems, {
      rule: 'pack-renamed', severity: 'info',
      message: `Config "packs" lists ${name}, a pack that was split: it is read as ${listed(successors)}. \`cairn pack enable\` or \`disable\` rewrites the list.`,
    }];
  }
  return { names: [...new Set([BASE_PACK, ...names])], configured: true, problems };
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
  const definitions = listPackDefinitions({ home });
  const names = packSelection({ home, definitions }).names;
  const enabled = new Set(names);
  const loaded = new Set(resolvePackSet(names, { home }).loaded);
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
  const resolved = resolvePackSet(packs ?? selection.names, { home });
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
 * collisions (the earlier layer wins). `config` plans on top of that config instead of the file
 * (`cairn preset apply` chains several enables before writing once).
 */
export function packToggle({ home, name, enabled, config: given, force = false }) {
  const config = given ?? readUserConfig({ home });
  const overrides = compatOverrides(config);
  let records = readPackRecords({ home, compat: overrides }).filter((record) => !record.skipRules?.includes('pack-id-taken'));
  const ids = records.map(({ id }) => id);
  const current = new Set(packSelection({ home, definitions: records.map(definitionOf), config }).names);
  const finish = (next, added, warnings = []) => {
    const packs = [...ids.filter((id) => next.has(id)), ...[...next].filter((id) => !ids.includes(id))];
    const { [COMPAT_KEY]: _previous, ...rest } = config;
    return {
      config: { ...rest, packs, ...(Object.keys(overrides).length > 0 ? { [COMPAT_KEY]: overrides } : {}) },
      install: hasPersonalPack(cairnHome(home)) ? [...packs, PERSONAL_PACK] : packs,
      added,
      warnings,
      ...(forced ? { forced } : {}),
    };
  };
  let forced = null;
  if (force && !enabled) throw new PackError('pack-force', '--force applies to pack enable only.');
  let target = records.find((record) => record.id === name);
  if (enabled && force && onlyCairnRange(target) && target.version !== null) {
    // The one override --force allows: this version of the pack, outside its `cairn` range.
    overrides[name] = target.version;
    records = records.map((record) => applyCompat(record, overrides));
    target = records.find((record) => record.id === name);
    forced = { pack: name, version: target.version, cairn: target.manifest?.cairn ?? null, running: cairnVersion() };
  }
  if (!enabled && Object.hasOwn(overrides, name)) delete overrides[name];
  const byId = new Map(records.map((record) => [record.id, record]));
  if (!target) {
    // A name left in the config by hand (a typo) can be removed.
    if (!enabled && current.has(name)) { current.delete(name); return finish(current, []); }
    const renamed = renamedPackMessage(name, ids);
    if (renamed) throw new PackError('pack-renamed', renamed);
    throw new PackError('pack-unknown', `Unknown pack: ${name}`);
  }
  if (!enabled) {
    if (name === BASE_PACK) throw new PackError('pack-core', `Refused: cannot disable ${name}: it is always on. It owns the coordinator, the base instructions and the protected coach names, so every other pack depends on it.`);
    const plan = disablePlan(name, dependencyView(records), current);
    if (plan.refuse) {
      const many = plan.dependents.length > 1;
      throw new PackError('pack-required', `Refused: cannot disable ${name}: enabled pack${many ? 's' : ''} ${plan.dependents.join(', ')} require${many ? '' : 's'} it. Disable ${many ? 'them' : 'it'} first.`, plan.dependents);
    }
    current.delete(name);
    return finish(current, []);
  }
  const blockedMessages = (record) => record.findings.filter(({ severity, rule }) => severity === 'error' && rule !== 'pack-layer-claim').map(({ message }) => message);
  if (target.skip) {
    const hint = onlyCairnRange(target)
      ? ` Use a version of ${name} made for Cairn ${cairnVersion()} (\`cairn pack update ${name}\`), or enable it anyway with \`cairn pack enable ${name} --force\`.`
      : '';
    throw new PackError('pack-refused', `Refused: cannot enable ${name}: ${blockedMessages(target).join(' ')}${hint}`, blockedMessages(target));
  }
  const plan = enablePlan(name, dependencyView(records), current);
  if (plan.problems.length > 0) throw new PackError('pack-requires', `Refused: cannot enable ${name}: ${plan.problems.map(({ message }) => message).join(' ')}`, plan.problems);
  const toAdd = plan.add.includes(name) ? plan.add : [...plan.add, name];
  const next = new Set([...current, ...toAdd]);
  const fresh = new Set(toAdd.filter((id) => !current.has(id)));
  const problems = [];
  for (const id of fresh) if (byId.get(id)?.skip) problems.push(...blockedMessages(byId.get(id)).map((message) => `${id}: ${message}`));
  const resolved = resolvePackSet([...next], { home, compat: overrides });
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

export function setPackEnabled({ home, name, enabled, force = false }) {
  const { config, added, warnings, forced } = withUserConfigLock({ home }, () => {
    const toggled = packToggle({ home, name, enabled, force });
    // An organisation policy (core/policy/org.mjs) refuses a change that would break it, with its reason.
    assertPolicyAllows({ home, after: toggled.config, action: `${enabled ? 'enabling' : 'disabling'} pack ${name}` });
    writeUserConfig(toggled.config, { home });
    return toggled;
  });
  return {
    name,
    enabled,
    ...(forced ? { forced } : {}),
    ...(added.length > 0 ? { added } : {}),
    ...(warnings.length > 0 ? { warnings: warnings.map(({ rule, message }) => ({ rule, message })) } : {}),
  };
}

// The two agents of the base pack that Cairn itself relies on: every request enters through the coordinator, and
// Create and Improve work through the coach. The other base agents (brain-keeper, researcher) are helpers.
export const CORE_AGENTS = ['coordinator', 'coach'];
const isCoreAgent = (pack, agent) => pack === BASE_PACK && CORE_AGENTS.includes(agent);

/**
 * The config change that turns one agent of a pack on or off (config `packChoices.<pack>.agentsOff`), without
 * writing it. Refused with a PackError that names the reason when: the pack is unknown or does not define the
 * agent; the agent is the coordinator or the coach (CORE_AGENTS: Cairn itself relies on them); an organisation
 * policy requires the pack (its agents come as a whole); or, when turning off, a coordinator mode that stays
 * loaded has a flow step for it (`needs` lists each one). A mode that only names the agent does not refuse: it
 * comes back in `named`, and the coordinator is told the agent is off (agentsOffLine). Turning an agent on is
 * always allowed.
 * @returns {{ config: object, pack: string, agent: string, enabled: boolean, unchanged: boolean, enabledPack: boolean, named?: string[] }}
 */
export function packAgentToggle({ home, pack, agent, enabled, config: given, policies }) {
  const config = given ?? readUserConfig({ home });
  const record = readPackRecords({ home }).find((item) => item.id === pack && !item.skipRules?.includes('pack-id-taken'));
  if (!record) throw new PackError('pack-unknown', `Unknown pack: ${pack}`);
  const defined = record.skip ? [] : (record.artifacts ??= readArtifacts(record)).agents.map(({ name }) => name);
  if (!defined.includes(agent)) throw new PackError('agent-unknown', `Pack ${pack} has no agent ${agent}${defined.length ? ` (it has ${listed(defined)})` : ''}.`);
  const off = readAgentsOff(config).off;
  const unchanged = agentIsOff(off, pack, agent) === !enabled;
  const next = withAgentChoice(config, { pack, agent, enabled });
  const selection = packSelection({ home, config: next }).names;
  const result = { config: next, pack, agent, enabled, unchanged, enabledPack: selection.includes(pack) };
  if (enabled || unchanged) return result;
  if (isCoreAgent(pack, agent)) throw new PackError('agent-core', `Refused: ${agent} stays on: ${agent === 'coach' ? 'Create and Improve work through it' : 'every request goes through it'}.`);
  const required = (policies ?? readPolicies({ home }).policies).filter(({ policy }) => (policy?.packs?.required ?? []).includes(pack)).map(({ pack: owner }) => owner);
  if (required.length > 0) throw new PackError('agent-policy', `Refused: the policy of ${listed(required)} requires the ${pack} pack, so its agents stay on.`, required);
  const resolved = resolvePackSet(selection, { home, agentsOff: readAgentsOff(next).off, modules: readModuleChoices(next).choices });
  const { blocking, named } = splitNeeds(agentNeeds(agent, { modes: resolved.modes }));
  if (blocking.length > 0) {
    const what = blocking.map((need) => `mode ${need.name} of the ${need.pack} pack`);
    throw new PackError('agent-needed', `Refused: cannot turn off ${agent}: it is a step of ${listed(what)}. Turn off the pack instead, or keep the agent.`, blocking);
  }
  return named.length > 0 ? { ...result, named: named.map((need) => need.name) } : result;
}

/**
 * For the Packs screen: each agent of each pack, whether the person turned it off and, when it cannot be turned
 * off, why (`lock`: `core`, `policy`, or the modes it is a step of). `named` lists the modes that only mention
 * it. One resolve for every pack, so the screen shows the locks before anyone clicks; packAgentToggle stays the
 * check that decides.
 * @returns {Map<string, Map<string, { off: boolean, named: string[], lock: null | { kind: 'core'|'policy'|'mode', names: string[] } }>>}
 */
export function packAgentStates({ home, policies } = {}) {
  let config = {};
  try { config = readUserConfig({ home }); } catch { config = {}; }
  const off = readAgentsOff(config).off;
  const selection = packSelection({ home, config }).names;
  const modes = resolvePackSet(selection, { home, agentsOff: off, modules: readModuleChoices(config).choices }).modes;
  let required = [];
  try { required = (policies ?? readPolicies({ home }).policies).flatMap(({ policy }) => policy?.packs?.required ?? []); } catch { required = []; }
  const states = new Map();
  for (const record of readPackRecords({ home })) {
    if (record.skip || record.skipRules?.includes('pack-id-taken')) continue;
    const agents = new Map();
    for (const { name } of (record.artifacts ??= readArtifacts(record)).agents) {
      const { blocking, named } = splitNeeds(agentNeeds(name, { modes }));
      const lock = isCoreAgent(record.id, name) ? { kind: 'core', names: [] }
        : required.includes(record.id) ? { kind: 'policy', names: [] }
          : blocking.length > 0 ? { kind: 'mode', names: [...new Set(blocking.map((need) => need.name))] } : null;
      agents.set(name, { off: agentIsOff(off, record.id, name), named: [...new Set(named.map((need) => need.name))], lock });
    }
    states.set(record.id, agents);
  }
  return states;
}

/** Writes the change packAgentToggle plans, under the config lock. Returns what changed. */
export function setPackAgentEnabled({ home, pack, agent, enabled, policies }) {
  return withUserConfigLock({ home }, () => {
    const plan = packAgentToggle({ home, pack, agent, enabled, policies });
    if (!plan.unchanged) writeUserConfig(plan.config, { home });
    const { config: _config, ...rest } = plan;
    return rest;
  });
}

const partCounts = (parts) => Object.fromEntries(Object.entries(parts).map(([kind, names]) => [kind, names.length]));

/**
 * The optional modules of each pack that has some: `Map<pack, { modules, profiles, profile }>`. A module comes
 * with `on`, `chosen` (the person decided, rather than the author's default), its parts by name, the words it
 * adds to every turn, and `needed`: the loaded modes of other packs that have a step for one of its agents.
 * Empty while the switch is off. packModuleChange stays the check that decides.
 */
export function packModuleStates({ home } = {}) {
  const states = new Map();
  if (!modulesOn(home)) return states;
  let config = {};
  try { config = readUserConfig({ home }); } catch { config = {}; }
  const { choices } = readModuleChoices(config);
  let modes = null;
  for (const record of readPackRecords({ home })) {
    if (record.skip || record.skipRules?.includes('pack-id-taken')) continue;
    const modules = readModules(record.manifest);
    if (!modules.length || recordModuleProblems(record).length) continue;
    modes ??= resolvePackSet(packSelection({ home, config }).names, { home, modules: choices, agentsOff: readAgentsOff(config).off }).modes;
    const list = moduleStates(modules, choices.get(record.id)).map((module) => {
      const own = new Set(module.parts.modes);
      const others = modes.filter((mode) => mode.pack !== record.id || !own.has(mode.name));
      const needed = [...new Set(module.parts.agents.flatMap((agent) => splitNeeds(agentNeeds(agent, { modes: others })).blocking.map(({ name }) => name)))];
      return { ...module, counts: partCounts(module.parts), words: loadedWords(modulePart(module, packArtifacts(record))).total, needed };
    });
    const profiles = readProfiles(record.manifest);
    states.set(record.id, { modules: list, profiles, profile: activeProfile(profiles, list) });
  }
  return states;
}

/**
 * The config change that turns one module of a pack on or off (`module`, `enabled`), or chooses a `profile`
 * (`default` follows the author again), without writing it. Refused with a PackError that names the reason when:
 * modules are switched off; the pack, module or profile is unknown; a coordinator mode that stays loaded has a
 * step for an agent that would leave; what comes back collides with another pack; or an organisation policy says
 * no. A policy that requires the pack does not lock its modules: what must stay belongs in the base of the pack.
 * @returns {{ config, pack, module?, profile?, modules: Object<string, boolean>, changed: string[], unchanged, enabledPack,
 *   brings?: { mcp: Array<{name, managed, runs?, url?}>, recipes: string[] } }} `brings`: the servers and recipes that come with what turns on
 */
export function packModuleChange({ home, pack, module, enabled, profile, config: given }) {
  if (!modulesOn(home)) throw new PackError('feature-off', featureOffMessage('pack-modules'));
  const config = given ?? readUserConfig({ home });
  const record = readPackRecords({ home }).find((item) => item.id === pack && !item.skipRules?.includes('pack-id-taken'));
  if (!record) throw new PackError('pack-unknown', `Unknown pack: ${pack}`);
  const problems = record.skip ? [] : recordModuleProblems(record);
  if (problems.length > 0) throw new PackError('pack-refused', `Refused: ${pack} does not load: ${problems.join(' ')}`, problems);
  const modules = record.skip ? [] : readModules(record.manifest);
  if (!modules.length) throw new PackError('module-unknown', `Pack ${pack} has no optional modules.`);
  let set;
  if (profile !== undefined) {
    const profiles = readProfiles(record.manifest);
    const wanted = profiles.find(({ id }) => id === profile);
    if (!wanted && profile !== 'default') throw new PackError('module-unknown', `Pack ${pack} has no profile ${profile} (it has ${listed([...profiles.map(({ id }) => id), 'default'])}).`);
    set = wanted ? Object.fromEntries(modules.map(({ id }) => [id, wanted.modules.includes(id)])) : null;
  } else {
    if (!modules.some(({ id }) => id === module)) throw new PackError('module-unknown', `Pack ${pack} has no module ${module} (it has ${listed(modules.map(({ id }) => id))}).`);
    set = { [module]: Boolean(enabled) };
  }
  const before = moduleStates(modules, readModuleChoices(config).choices.get(pack));
  const next = withModuleChoice(config, { pack, set });
  const choices = readModuleChoices(next).choices;
  const after = moduleStates(modules, choices.get(pack));
  const changed = after.filter((item, index) => item.on !== before[index].on).map(({ id }) => id);
  const selection = packSelection({ home, config: next }).names;
  const result = {
    config: next, pack, ...(profile !== undefined ? { profile } : { module, enabled: Boolean(enabled) }),
    modules: Object.fromEntries(after.map(({ id, on }) => [id, on])), changed,
    unchanged: changed.length === 0 && (profile === undefined || JSON.stringify(config[PACK_CHOICES_KEY] ?? null) === JSON.stringify(next[PACK_CHOICES_KEY] ?? null)),
    enabledPack: selection.includes(pack),
  };
  const arriving = after.filter(({ id, on }) => on && changed.includes(id)).map((item) => modulePart(item, record.artifacts));
  const mcp = arriving.flatMap(({ servers }) => servers).map(({ name, managed, command, args, url }) => ({ name, managed: Boolean(managed), ...(url ? { url } : { runs: [command, ...(args ?? [])].filter(Boolean).join(' ') }) }));
  const recipes = arriving.flatMap((parts) => parts.recipes.map(({ name }) => name));
  if (mcp.length || recipes.length) result.brings = { mcp, recipes };
  if (changed.length === 0 || !result.enabledPack) return result;
  const agentsOff = readAgentsOff(next).off;
  const resolved = resolvePackSet(selection, { home, agentsOff, modules: choices });
  for (const item of after.filter(({ id, on }) => !on && changed.includes(id))) {
    for (const agent of item.parts.agents) {
      const { blocking } = splitNeeds(agentNeeds(agent, { modes: resolved.modes }));
      if (blocking.length > 0) throw new PackError('agent-needed', `Refused: cannot turn off ${item.id}: its agent ${agent} is a step of ${listed(blocking.map((need) => `mode ${need.name} of the ${need.pack} pack`))}.`, blocking);
    }
  }
  const known = new Set(resolvePackSet(selection, { home, agentsOff, modules: readModuleChoices(config).choices }).findings.map(({ rule, message }) => `${rule}\0${message}`));
  const fresh = resolved.findings.filter((finding) => finding.severity === 'error' && !known.has(`${finding.rule}\0${finding.message}`));
  if (fresh.length > 0) throw new PackError('pack-refused', `Refused: ${fresh.map(({ message }) => message).join(' ')}`, fresh.map(({ message }) => message));
  assertPolicyAllows({ home, before: config, after: next, action: `changing the modules of pack ${pack}` });
  return result;
}

/** Writes the change packModuleChange plans, under the config lock. Returns what changed. */
export function setPackModules({ home, ...choice }) {
  return withUserConfigLock({ home }, () => {
    const { config, ...rest } = packModuleChange({ home, ...choice });
    if (!rest.unchanged) writeUserConfig(config, { home });
    return rest;
  });
}

/** What a pack record contributes that adapters render (agents, skills, builtins, modes, servers, problems), read once. */
export function packArtifacts(record) {
  record.artifacts ??= readArtifacts(record);
  return record.artifacts;
}

// The `description:` of a SKILL.md frontmatter (plain, quoted or a folded block), or ''.
function skillDescription(text) {
  const match = /^---\n([\s\S]*?)\n---/.exec(text);
  if (!match) return '';
  const lines = match[1].split('\n');
  const at = lines.findIndex((line) => /^description:/.test(line));
  if (at < 0) return '';
  let value = lines[at].replace(/^description:[ \t]*/, '');
  if (/^[>|][-+]?$/.test(value)) {
    const block = [];
    for (const line of lines.slice(at + 1)) { if (!/^\s/.test(line) && line !== '') break; block.push(line.trim()); }
    value = block.filter(Boolean).join(' ');
  }
  return value.trim().replace(/^(["'])([\s\S]*)\1$/, '$2');
}

const oneLine = (value, max = 240) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
};

/**
 * What a pack holds, for a preview before it is turned on: its agents (name, tier, what it does),
 * skills (name, description), coordinator modes, MCP servers, base rules, presets, branding and
 * what it needs (packs, engines). Reads the pack folder only; a part that cannot be read is left
 * out and named in `problems`, so the preview never hides a pack that would not load.
 */
export function packContents(record) {
  const empty = { agents: [], skills: [], modes: [], mcp: [], recipes: [], instructions: false, presets: [], branding: null, templates: 0, models: null, requires: { packs: [], engines: [] }, problems: [] };
  if (!record) return empty;
  const manifest = record.manifest ?? {};
  const requiresPacks = Object.entries(record.requires ?? {}).map(([name, range]) => ({ name, range: String(range) }));
  const engines = Object.entries(manifest.requires?.engines ?? {}).map(([name, value]) => ({
    name, optional: !!(value && typeof value === 'object' && value.optional),
    range: typeof value === 'string' ? value : (value && typeof value.range === 'string' ? value.range : null),
  }));
  const contents = { ...empty, requires: { packs: requiresPacks, engines } };
  if (record.skip) return { ...contents, problems: (record.findings ?? []).filter(({ severity }) => severity === 'error').map(({ message }) => message) };
  const artifacts = record.artifacts ?? readArtifacts(record);
  contents.problems = [...artifacts.problems];
  contents.agents = artifacts.agents.map((agent) => ({
    name: agent.name, tier: typeof agent.tier === 'string' ? agent.tier : null,
    description: oneLine(agent.description || agent.roster || ''),
  }));
  contents.skills = artifacts.skills.map(({ name, file }) => {
    let description = '';
    try { description = oneLine(skillDescription(readText(file))); } catch { contents.problems.push(`skill ${name} cannot be read`); }
    return { name, description };
  });
  contents.modes = artifacts.modes.map((mode) => ({ name: mode.name, route: oneLine(mode.route || '') }));
  contents.mcp = artifacts.servers.map((server) => ({ name: server.name, purpose: oneLine(server.purpose || '') }));
  contents.recipes = artifacts.recipes.map((recipe) => ({ name: recipe.name, description: oneLine(recipe.description), inputs: Object.keys(recipe.input), readsFiles: readsFiles(recipe) }));
  const entry = (kind) => record.contributes.find((item) => item.kind === kind)?.path;
  contents.instructions = typeof entry('instructions') === 'string' && existsSync(join(record.dir, entry('instructions')));
  const presets = entry('preset');
  if (typeof presets === 'string') {
    const files = presets.endsWith('/')
      ? (existsSync(join(record.dir, presets)) ? readdirSync(join(record.dir, presets)).filter((name) => name.endsWith('.json')).sort((a, b) => a.localeCompare(b)).map((name) => join(record.dir, presets, name)) : [])
      : [join(record.dir, presets)];
    for (const file of files) {
      try { const preset = readJsonFile(file); contents.presets.push({ name: String(preset.name ?? ''), title: oneLine(preset.title || preset.name || '') }); } catch { contents.problems.push(`preset ${file.slice(record.dir.length + 1).replaceAll('\\', '/')} cannot be read`); }
    }
  }
  const branding = entry('branding');
  if (typeof branding === 'string') {
    try { const brand = readBranding(join(record.dir, branding)); if (brand) contents.branding = oneLine(brand.brand?.name || record.id); } catch { contents.problems.push('branding/brand.json cannot be read'); }
  }
  if (artifacts.models) {
    const { catalogs, tierSets, presets: tierPresets } = artifacts.models;
    contents.models = {
      tools: Object.entries(catalogs).map(([tool, list]) => ({ tool, count: list.length })),
      tierSets: Object.entries(tierSets).map(([name, set]) => ({ name, title: oneLine(set.title) })),
      presets: Object.entries(tierPresets).map(([name, preset]) => ({ name, title: oneLine(preset.title) })),
    };
  }
  const templates = entry('template');
  if (typeof templates === 'string' && existsSync(join(record.dir, templates))) {
    contents.templates = readdirSync(join(record.dir, templates), { withFileTypes: true }).filter((item) => item.isDirectory()).length;
  }
  return contents;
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
  const brand = parseJson(readFileSync(brandFile, 'utf8'));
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
  const record = readPackRecords().find(({ id }) => id === name);
  if (!record || (record.origin === 'external' && record.skip)) return null;
  const folder = record.manifest?.contributes?.branding;
  if (typeof folder !== 'string') return null;
  const branding = readBranding(join(record.dir, folder));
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

/** The model catalogues, tier sets (`pack:name`) and tier presets (`pack:name`) of the selected packs. */
export function selectedPackModels(packs) {
  return mergePackModels(resolvePackSet([...packs]).models);
}

/** The coordinator modes of the selected packs, in pack order (base pack first), each with its `pack`. */
export function selectedModes(packs) {
  return resolvePackSet([...packs]).modes;
}

/**
 * The MCP servers a pack declares (`contributes.mcp`), each with its `pack`. A pack that cannot be
 * read declares none (`packFindings` says why).
 */
export function packMcpServers(name) {
  const record = readPackRecords().find(({ id }) => id === name);
  if (!record || record.skip) return [];
  const artifacts = (record.artifacts ??= readArtifacts(record));
  return artifacts.problems.length > 0 ? [] : artifacts.servers.map((server) => ({ ...server, pack: name }));
}

/** The MCP servers available to the selected packs (core declarations plus enabled packs). */
export function selectedMcpServers(packs) {
  return resolvePackSet([...CORE_MCP_PACKS, ...packs]).servers;
}
