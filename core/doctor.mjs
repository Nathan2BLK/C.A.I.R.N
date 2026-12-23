import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { loadNodeSqlite } from './node-sqlite.mjs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { detectTools, leadTool } from './tools/presence.mjs';
import { readIgnoredTools } from './tools/ignored.mjs';
import { findVault, loadVaultConfig } from './brain/config.mjs';
import { brainOnPath, brainOnPathFindings, vaultContractFindings, vaultContractLegacyLines } from './brain/legacy.mjs';
import { cairnOnPath, cairnOnPathFindings } from './install/cairn-on-path.mjs';
import { stateFileFindings } from './check/state-files.mjs';
import { checkEngines, packEngineRequirements } from './engines/check.mjs';
import { detectEngine as findEngine } from './engines/detect.mjs';
import { checkDrift } from './install/drift.mjs';
import { markedBlocksIntact } from './install/blocks.mjs';
import { foreignManifest } from './install/install.mjs';
import { lockStatus } from './install/lock.mjs';
import { manifestVersionWarning } from './install/install.mjs';
import { userHome, vscodeConfigDirectory } from './install/paths.mjs';
import { cairnHome, envCairnHome, readJson, sha256 } from './install/state.mjs';
import { mcpStatus } from './mcp/status.mjs';
import { installPackNames, packFindings, readPackRecords, userLayerEnabled, withPackReads, withPacksHome } from './packs.mjs';
import { PERSONAL_PACK, personalKinds, personalProblems } from './personal/pack.mjs';
import { policyReport } from './policy/org.mjs';
import { assessNodeVersion } from './security/node-policy.mjs';
import { configPath, configWarnings, readConfigFile, validateConfig } from './config.mjs';
import { git as safeGit } from './security/git.mjs';

// Is `root` the real Cairn home of this profile (not a test or sandbox home)? Same rule as
// core/install/paths.mjs vscodeAppData: only then are PATH, %LOCALAPPDATA% and the registry read.
function isRealProfile(root, env) {
  return resolve(root) === resolve(envCairnHome(env) ?? join(homedir(), '.cairn'));
}

const COPILOT_NAME = { app: 'GitHub Copilot app', cli: 'Copilot CLI', 'app,cli': 'GitHub Copilot app and CLI' };

/**
 * One row per tool Cairn installs into. `detected` (alias `present`) means the tool ITSELF was found
 * (core/tools/presence.mjs): Cairn's own ~/.copilot, ~/.kiro and ~/.claude files never count, since
 * Cairn writes them. `configured` means Cairn's files for the tool are in place. `via` says how the
 * tool was found ("desktop app", "command line and desktop app"), `evidence` lists the paths.
 */
function toolChecks(root, { env = process.env, platform = process.platform, detectTools: detect = detectTools } = {}) {
  const home = userHome(root);
  let presence = {};
  try {
    presence = detect({ home, env, platform, realProfile: isRealProfile(root, env) }) || {};
  } catch {
    presence = {};
  }
  const ignored = readIgnoredTools({ home: root, env });
  return [
    {
      id: 'copilot',
      name: 'Copilot CLI',
      path: join(home, '.copilot'),
      artifacts: [join(home, '.copilot', 'agents', 'coordinator.agent.md'), join(home, '.copilot', 'mcp-config.json')],
    },
    {
      id: 'vscode',
      name: 'VS Code',
      path: vscodeConfigDirectory(root, env, platform),
      artifacts: [join(home, '.copilot', 'agents', 'coordinator.agent.md'), join(home, '.copilot', 'mcp-config.json')],
    },
    {
      id: 'kiro',
      name: 'Kiro',
      path: join(home, '.kiro'),
      artifacts: [join(home, '.kiro', 'steering', 'cairn.md'), join(home, '.kiro', 'settings', 'mcp.json')],
    },
    {
      id: 'claude-code',
      name: 'Claude Code',
      path: join(home, '.claude'),
      artifacts: [join(home, '.claude', 'skills', 'cairn', '.claude-plugin', 'plugin.json')],
    },
    {
      id: 'codex',
      name: 'Codex',
      path: join(home, '.codex'),
      artifacts: [join(home, '.codex', 'cairn.config.toml')],
    },
  ].map(({ artifacts, ...tool }) => {
    const configured = artifacts.every((path) => existsSync(path));
    const found = presence[tool.id] || { present: false, surfaces: [], via: null, evidence: [] };
    // An ignored tool (config ignoredTools) counts as absent everywhere; `found` keeps what was seen.
    const isIgnored = ignored.includes(tool.id);
    const name = tool.id === 'copilot' && found.surfaces?.length ? COPILOT_NAME[found.surfaces.join(',')] ?? tool.name : tool.name;
    return {
      ...tool,
      name,
      detected: Boolean(found.present) && !isIgnored,
      present: Boolean(found.present) && !isIgnored,
      ignored: isIgnored,
      found: Boolean(found.present),
      surfaces: found.surfaces ?? [],
      via: found.via ?? null,
      evidence: found.evidence ?? [],
      configured,
      status: configured ? 'installed' : 'not installed',
    };
  });
}

function sqliteCheck() {
  try {
    const { DatabaseSync } = loadNodeSqlite();
    const database = new DatabaseSync(':memory:');
    database.exec('CREATE VIRTUAL TABLE probe USING fts5(body)');
    database.close();
    return { available: true, fts5: true };
  } catch (error) {
    return { available: false, fts5: false, error: error.message };
  }
}

function gitCheck() {
  try {
    return { available: true, version: String(safeGit(null, ['--version'])).trim() };
  } catch {
    return { available: false };
  }
}

function git(cwd, args) {
  return String(safeGit(cwd, args)).trim();
}

/**
 * Strips embedded userinfo (user:pass@ or user@) from a URL remote before it is ever shown in the
 * doctor report, the hub or --json, for example a URL with a login and password before the host loses them.
 * Scp-like ssh remotes (`git@host:path`, no scheme) are left alone: that `user@` is the ssh login,
 * not a credential, and there is no `://` to anchor the replacement.
 */
export function redactRemoteUrl(url) {
  if (typeof url !== 'string') return url;
  return url.replace(/^([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^/@\s]+@/, '$1');
}

/**
 * The vault's own git state, read-only and local-only (no fetch): whether it is a repo at all,
 * whether it has a remote, and — cheaply, from already-fetched refs — ahead/behind plus dirty
 * working tree. Used so the "Brain backup" check tells the truth about a vault that is already
 * versioned, instead of only looking at Cairn's separate `backup.remote` config.
 *
 * A repository whose own `.git/config` Cairn's git safety refuses (core/security/git.mjs) is a repository,
 * not "no repo": it reports `{ isRepo: true, refused: { code, keys, why, commands } }` so the person is told
 * what to change, instead of "no history".
 */
function vaultGitStatus(vault) {
  if (!vault) return { isRepo: false };
  try {
    git(vault, ['rev-parse', '--is-inside-work-tree']);
  } catch (error) {
    if (error?.code === 'unsafe-git-config') {
      return {
        isRepo: true,
        refused: {
          code: error.code,
          keys: error.keys,
          why: error.why,
          commands: error.keys.map((key) => `git -C "${vault}" config --local --unset ${key}`),
        },
      };
    }
    return { isRepo: false };
  }
  // A vault folder inside a bigger repository is versioned by it: say which, and look at this folder only.
  let enclosing = null;
  try {
    const top = git(vault, ['rev-parse', '--show-toplevel']);
    const real = (path) => { try { return realpathSync.native(resolve(path)).toLowerCase(); } catch { return resolve(path).toLowerCase(); } };
    if (top && real(top) !== real(vault)) enclosing = { name: top.split(/[\\/]/).filter(Boolean).at(-1) ?? top, top };
  } catch {
    enclosing = null;
  }
  const only = enclosing ? ['--', '.'] : [];
  let remotes = [];
  try {
    remotes = git(vault, ['remote']).split('\n').map((line) => line.trim()).filter(Boolean);
  } catch {
    remotes = [];
  }
  const remoteName = remotes[0] ?? null;
  let remote = null;
  if (remoteName) {
    try {
      remote = redactRemoteUrl(git(vault, ['remote', 'get-url', remoteName]));
    } catch {
      remote = null;
    }
  }
  let dirty = false;
  try {
    dirty = git(vault, ['status', '--porcelain', ...only]).length > 0;
  } catch {
    dirty = false;
  }
  let ahead = null;
  let behind = null;
  if (remoteName) {
    try {
      const upstream = git(vault, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
      const [behindCount, aheadCount] = git(vault, ['rev-list', '--left-right', '--count', `${upstream}...HEAD`, ...only]).split(/\s+/);
      behind = Number(behindCount);
      ahead = Number(aheadCount);
    } catch {
      ahead = null;
      behind = null;
    }
  }
  return { isRepo: true, hasRemote: Boolean(remoteName), remoteName, remote, dirty, ahead, behind, ...(enclosing ? { enclosing } : {}) };
}

// The finding for a vault whose own git settings Cairn refuses: what is wrong, and the exact commands.
function vaultGitFindings(vault, vaultGit) {
  const refused = vaultGit.refused;
  if (!refused) return [];
  return [{
    check: 'backup',
    rule: 'vault-git-refused',
    severity: 'warn',
    path: vault,
    keys: refused.keys,
    message: `Your brain folder is a git repository, but Cairn does not run git in it: its own git settings ${refused.keys.join(', ')} name a program or another file for git to use (${refused.why.join('; ')}). Its remote, backup and sync state cannot be read until then.`,
    fix: `If you did not set ${refused.keys.length === 1 ? 'it' : 'them'} on purpose, run: ${refused.commands.join(' ; ')} . If you did and trust ${refused.keys.length === 1 ? 'it' : 'them'}, move ${refused.keys.length === 1 ? 'it' : 'them'} to your global git config instead.`,
    commands: refused.commands,
  }];
}

// Packs, layers and the lock as doctor reports them: what loads, what was skipped and why, whether the
// user layer is on, and whether the lock matches the pack files on disk.
// An enabled pack outside its `cairn` range (docs/SPEC.md, "Versioning"): what to do about it.
function compatFix({ rule, pack }) {
  if (rule === 'cairn-version-unsatisfied') return { fix: `Update the pack (\`cairn pack update ${pack}\`) or Cairn, or disable it (\`cairn pack disable ${pack}\`). \`cairn pack enable ${pack} --force\` loads it anyway.` };
  if (rule === 'pack-range-major') return { fix: `Loaded anyway. Update the pack (\`cairn pack update ${pack}\`) to a version made for this major, or disable it (\`cairn pack disable ${pack}\`) if it misbehaves.` };
  if (rule === 'cairn-version-forced') return { fix: `Update the pack (\`cairn pack update ${pack}\`) to a version made for this Cairn; \`cairn pack disable ${pack}\` removes the override.` };
  return {};
}

function packReport({ root, disableUserLayer }) {
  const configEnabled = userLayerEnabled({ home: root });
  const names = installPackNames({ home: root, userLayer: disableUserLayer ? false : undefined });
  const { selection, resolved, findings } = packFindings({ home: root, packs: names });
  const lock = lockStatus({ home: root, packs: names });
  const present = personalKinds(root);
  const userLayer = {
    enabled: !disableUserLayer && configEnabled,
    disabledBy: disableUserLayer ? 'flag' : configEnabled ? null : 'config',
    present,
    rendered: names.includes(PERSONAL_PACK),
    note: 'Disabling the user layer re-renders without the personal pack; its files are never touched.',
  };
  const items = findings.map((finding) => ({
    check: 'packs', rule: finding.rule, severity: finding.severity, message: finding.message,
    ...(finding.pack ? { pack: finding.pack } : {}),
    ...(finding.pack ? compatFix(finding) : {}),
  }));
  if (!lock.ok) items.push({ check: 'packs', rule: 'lock-invalid', severity: 'error', message: `${lock.path} is not valid (${lock.problems.map((item) => `${item.path} ${item.message}`).join('; ')}).`, fix: 'Fix or delete the file, then run `cairn install --apply`.' });
  for (const { id, lockedVersion, version } of lock.drifted) {
    items.push({ check: 'packs', rule: 'pack-lock-drift', severity: 'info', pack: id, message: lockedVersion === version ? `Pack ${id} ${version} has different files than at the last install (same version number: a newer Cairn brought an updated copy, or a file was edited).` : `Pack ${id} changed since the last install (locked ${lockedVersion}, now ${version}).`, fix: 'Run `cairn install --apply` to refresh the lock.' });
  }
  for (const id of lock.unlocked) {
    items.push({ check: 'packs', rule: 'pack-unlocked', severity: 'info', pack: id, message: `Pack ${id} is enabled but not in the lock.`, fix: 'Run `cairn install --apply` to record it.' });
  }
  for (const problem of personalProblems(root)) {
    items.push({ check: 'packs', rule: 'personal-pack-unreadable', severity: 'warn', message: problem.message });
  }
  return {
    packs: {
      enabled: selection.names,
      loaded: resolved.loaded,
      skipped: resolved.skipped,
      userLayer,
      lock: { path: lock.path, exists: lock.exists, ok: lock.ok, packs: lock.packs, drifted: lock.drifted, unlocked: lock.unlocked, stale: lock.stale },
    },
    items,
  };
}

// The engines (external tools: Slidev, python-pptx, Pandoc...) the enabled packs declare in
// `requires.engines`, detected on this machine. Detection starts processes, so it runs only when an
// enabled pack requires an engine or `all` is asked (`cairn doctor --engines`); a plain doctor on an
// install without creative packs starts none. A pack that is enabled but skipped still counts: its
// missing tool is worth knowing before the pack loads.
function engineReport({ root, names, all, platform, detect }) {
  const enabled = new Set(names);
  const records = readPackRecords({ home: root }).filter((record) => enabled.has(record.id) && !record.skipRules?.includes('pack-id-taken'));
  return checkEngines({ requirements: packEngineRequirements(records), all, platform, ...(detect ? { detect } : {}) });
}

/**
 * What a render without the personal pack would change, compared with the render that includes it.
 * Nothing is written: the personal pack's files and the config stay as they are (M4).
 * @returns {Promise<{adapters: Array<{id: string, changed: string[], removed: string[]}>, total: number}>}
 */
export async function previewWithoutUserLayer(options) {
  return withPacksHome(cairnHome(options.home), () => withPackReads(() => previewWithoutUserLayerIn(options)));
}

async function previewWithoutUserLayerIn({ home, adapters }) {
  const root = cairnHome(home);
  const withLayer = new Set(installPackNames({ home: root, userLayer: true }));
  const without = new Set(installPackNames({ home: root, userLayer: false }));
  const result = [];
  for (const adapter of adapters) {
    const key = (entry) => `${entry.path}\0${entry.name}`;
    const before = new Map(((await adapter.render({ home: root, packs: withLayer })) ?? []).map((entry) => [key(entry), entry]));
    const after = new Map(((await adapter.render({ home: root, packs: without })) ?? []).map((entry) => [key(entry), entry]));
    const changed = [...after].filter(([id, entry]) => before.has(id) && before.get(id).content !== entry.content).map(([, entry]) => entry.path);
    const removed = [...before].filter(([id]) => !after.has(id)).map(([, entry]) => entry.path);
    result.push({ id: adapter.id, changed: [...new Set(changed)].sort(), removed: [...new Set(removed)].sort() });
  }
  return { adapters: result, total: result.reduce((sum, item) => sum + item.changed.length + item.removed.length, 0) };
}

/**
 * The `cairn doctor --json` report: node, drift, sqlite, git, vault, backup, installed blocks, tools,
 * MCP access of the enabled agents, the `brain` on PATH, packs (loaded, skipped, user layer, lock) and
 * `findings[]` (rule, severity, message, optional fix) for everything that needs the user.
 * `disableUserLayer` renders as if the personal pack were off (files untouched). `env` is a test seam.
 * `engines` lists the engines the enabled packs require (`requires.engines`) with their status and,
 * for one that is not ready, the install guidance for this platform; `allEngines` checks every known
 * engine. `detectEngine` and `platform` are test seams (no process is started when `detectEngine` is given).
 */
// Organisation policy (core/policy/org.mjs): its own findings, then one warning per violation.
function policyFindings(policy) {
  return [
    ...policy.findings.map(({ rule, severity, message }) => ({ check: 'policy', rule, severity, message })),
    ...policy.violations.map(({ rule, message, pack, reason }) => ({
      check: 'policy', rule, severity: 'warn', message: `${message} (org policy of ${pack}${reason ? `: ${reason}` : ''})`, fix: 'Run `cairn policy` for the full list.',
    })),
  ];
}

/**
 * config.json for doctor: `{}` with a `config-invalid` error when it cannot be read or breaks the schema
 * (what `cairn config`, setup and the brain lookup refuse), and one warning per key this version does not
 * know (kept and ignored).
 */
function readConfigForDoctor(root) {
  const path = configPath({ home: root });
  const findings = [];
  let value;
  try {
    value = readConfigFile({ home: root });
  } catch (error) {
    findings.push({ check: 'config', rule: 'config-invalid', severity: 'error', message: `${path} is not valid JSON (${error.reason ?? error.message})`, fix: `Fix or delete ${path}` });
    return { config: {}, findings };
  }
  if (value === undefined) return { config: {}, findings };
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    findings.push({ check: 'config', rule: 'config-invalid', severity: 'error', message: `${path} must hold a JSON object`, fix: `Fix or delete ${path}` });
    return { config: {}, findings };
  }
  try {
    validateConfig(value);
  } catch (error) {
    findings.push({ check: 'config', rule: 'config-invalid', severity: 'error', message: `${path}: ${error.message}`, fix: `Fix or delete ${path}` });
  }
  for (const warning of configWarnings(value)) {
    findings.push({
      check: 'config', rule: warning.rule, severity: 'warn', message: warning.message,
      ...(warning.rule === 'config-newer' ? { fix: 'Update Cairn to use the newer settings. Nothing is lost meanwhile: this version keeps the keys it does not know.' } : {}),
    });
  }
  return { config: value, findings };
}

/**
 * doctorReport for a caller that asks again and again (the hub): `engines` holds the programs found earlier
 * ({ id: detection }) and only the others are started. Returns the report and every detection to pass next time.
 */
export function doctorKeepingEngines({ engines = {}, detectEngine = findEngine, ...options } = {}) {
  const found = { ...engines };
  const platform = options.platform ?? process.platform;
  const report = doctorReport({ ...options, detectEngine: (id) => (found[id] ??= detectEngine(id, { platform })) });
  return { report, found };
}

export function doctorReport(options = {}) {
  return withPacksHome(cairnHome(options.home), () => withPackReads(() => doctorReportIn(options)));
}

function doctorReportIn({ timings = null, home, vault: explicitVault, env = process.env, disableUserLayer = false, allEngines = false, detectEngine, detectTools: detectToolsSeam, platform = process.platform } = {}) {
  const node = assessNodeVersion();
  const root = cairnHome(home);
  // `timings` (a plain object, optional) receives the milliseconds of each slow part, for the hub.doctor journal event.
  let lap = Date.now();
  const mark = (part) => { if (timings) { const now = Date.now(); timings[part] = (timings[part] ?? 0) + now - lap; lap = now; } };
  const vault = explicitVault ? (existsSync(explicitVault) ? explicitVault : null) : findVault();
  // Doctor is what people run when something is broken: a bad config or manifest is a finding, never a crash.
  const stateFindings = [];
  const { config, findings: configFindings } = readConfigForDoctor(root);
  stateFindings.push(...configFindings);
  const configFile = configPath({ home: root });
  const configReadable = !configFindings.some(({ rule, message }) => rule === 'config-invalid' && /not valid JSON|must hold a JSON object/.test(message));
  // A brain that is configured (config or --vault) but not there: moved, renamed, or on a drive that is not
  // mounted. Named, so nobody is invited to "connect a first brain" while theirs is only out of reach.
  const configuredVault = typeof config.vault === 'string' && config.vault.trim() ? config.vault : null;
  const missingVault = vault ? null
    : explicitVault ? resolve(explicitVault)
      : configuredVault && !existsSync(configuredVault) && !env.CAIRN_BRAIN ? resolve(configuredVault) : null;
  if (missingVault) {
    stateFindings.push({ check: 'vault', rule: 'vault-missing', severity: 'warn', path: missingVault, message: `Your brain at ${missingVault} is not reachable (moved, renamed, or on a drive that is not mounted).`, fix: `Plug the drive back in, or point Cairn at the brain's new place: cairn config set vault <new path>.` });
  }
  const manifestFile = join(root, 'rendered', 'install', 'manifest.json');
  let manifest;
  try {
    manifest = readJson(manifestFile, { files: [] });
  } catch (error) {
    manifest = { files: [] };
    stateFindings.push({ check: 'install', rule: 'install-manifest-invalid', severity: 'warn', path: manifestFile, message: `The install manifest ${manifestFile} cannot be read (${error.reason ?? error.message})`, fix: 'cairn install --apply rebuilds it.' });
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) manifest = { files: [] };
  const newerManifest = manifestVersionWarning(manifest, `The install manifest ${manifestFile}`);
  if (newerManifest) stateFindings.push({ check: 'install', severity: 'warn', path: manifestFile, ...newerManifest, fix: 'Update Cairn. Staying on this version works: the next cairn install --apply rewrites it and keeps the newer one in a backup.' });
  const foreign = foreignManifest(root, manifest.files);
  if (foreign.foreign) {
    stateFindings.push({ check: 'install', rule: 'install-manifest-foreign', severity: 'warn', path: manifestFile, message: `The install manifest lists files of another home (${foreign.example}): this Cairn home was copied or moved here.`, fix: 'Run `cairn install --apply` to install for this home; files the other home had are left as they are.' });
  }
  stateFindings.push(...stateFileFindings(root));
  const blocks = [];
  for (const entry of Array.isArray(manifest.files) ? manifest.files : []) {
    try {
      const bytes = readFileSync(entry.path);
      blocks.push({
        path: entry.path,
        name: entry.name,
        intact: entry.operation && entry.operation !== 'block'
          ? sha256(bytes) === entry.hash
          : markedBlocksIntact(bytes.toString('utf8'), [entry]),
      });
    } catch {
      blocks.push({ path: entry.path, name: entry.name, intact: false });
    }
  }
  mark('state');
  let schema = null;
  if (vault) {
    try {
      schema = loadVaultConfig(vault).schema_version;
    } catch {
      schema = null;
    }
  }
  let drift;
  try {
    const { files, drifted } = checkDrift({ home: root });
    drift = { count: drifted.length, files: drifted.map(({ path, status }) => ({ path, status })), checked: files.length };
  } catch {
    drift = { count: 0, files: [], checked: 0 };
  }
  mark('drift');
  const tools = toolChecks(root, { env, platform, ...(detectToolsSeam ? { detectTools: detectToolsSeam } : {}) });
  mark('tools');
  const packInfo = packReport({ root, disableUserLayer });
  mark('packs');
  // MCP access is checked where Cairn is installed: that is where its agents run.
  let mcp;
  try {
    mcp = mcpStatus({
      root,
      packs: installPackNames({ home: root, userLayer: disableUserLayer ? false : undefined }),
      harnesses: tools.filter(({ configured }) => configured).map(({ id }) => id),
      env,
    });
  } catch (error) {
    mcp = { servers: [], findings: [{ rule: 'mcp-declaration-invalid', severity: 'warn', message: `MCP access not checked: ${error.message}` }] };
  }
  mark('mcp');
  const brain = brainOnPath({ env });
  const cairnCommand = cairnOnPath({ env, platform });
  mark('path');
  let engines;
  try {
    engines = engineReport({ root, names: packInfo.packs.enabled, all: allEngines, platform, detect: detectEngine });
  } catch (error) {
    engines = { checked: false, platform, engines: [], findings: [{ check: 'engines', rule: 'engine-check-failed', severity: 'warn', message: `Engines not checked: ${error.message}` }] };
  }
  mark('engines');
  let policy;
  try {
    policy = policyReport({ home: root });
  } catch (error) {
    policy = { policies: [], violations: [], findings: [{ rule: 'org-policy-check-failed', severity: 'warn', message: `Organisation policy not checked: ${error.message}` }] };
  }
  const vaultGit = vaultGitStatus(vault);
  const findings = [
    ...stateFindings,
    ...vaultGitFindings(vault, vaultGit),
    // The packs' own unreadable-config finding says the same as doctor's: keep one.
    ...packInfo.items.filter(({ rule }) => !(rule === 'config-invalid' && stateFindings.some((item) => item.rule === 'config-invalid'))),
    ...policyFindings(policy),
    ...engines.findings,
    ...mcp.findings.map((finding) => ({ check: 'mcp', ...finding })),
    ...brainOnPathFindings(brain).map((finding) => ({ check: 'brain', ...finding })),
    ...cairnOnPathFindings(cairnCommand).map((finding) => ({ check: 'install', ...finding })),
    ...vaultContractFindings(vaultContractLegacyLines(vault)).map((finding) => ({ check: 'vault', ...finding })),
  ];
  const sqlite = sqliteCheck();
  const git = gitCheck();
  mark('git');
  return {
    node,
    drift,
    sqlite,
    git,
    vault: { path: vault, found: Boolean(vault), schemaVersion: schema, v2: schema === 2, ...(missingVault ? { missing: true, missingPath: missingVault } : {}) },
    config: { path: configFile, readable: configReadable },
    backup: { configured: Boolean(config.backup?.remote), vaultGit },
    installedBlocks: { manifest: Boolean(manifest.files), intact: blocks.every(({ intact }) => intact), files: blocks },
    tools,
    // The tool put forward: only when it is the one tool present (no usage here); null otherwise (core/tools/presence.mjs).
    leadTool: leadTool(tools.filter(({ present }) => present).map(({ id }) => id)),
    mcp: { servers: mcp.servers },
    packs: packInfo.packs,
    policy: { policies: policy.policies.map(({ pack }) => pack), violations: policy.violations.length },
    engines: { checked: engines.checked, platform: engines.platform, engines: engines.engines },
    brainOnPath: brain,
    cairnOnPath: cairnCommand,
    findings,
  };
}
