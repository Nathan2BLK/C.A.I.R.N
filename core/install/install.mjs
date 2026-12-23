import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { adaptersFrom } from './adapters.mjs';
import { blockHash, replaceMarkedBlock } from './blocks.mjs';
import { checkDrift } from './drift.mjs';
import { userHome, vscodeUserDirectory } from './paths.mjs';
import { cairnHome, readJson, sha256 } from './state.mjs';
import { installPackNames, packFindings, selectedMcpServers, selectedPackAgents, withPackReads, withPacksHome } from '../packs.mjs';
import { passthroughReport, readPassthrough } from '../config/passthrough.mjs';
import { planPackLock } from './lock.mjs';
import { MCP_HARNESSES } from '../mcp/declarations.mjs';
import { readIgnoredTools } from '../tools/ignored.mjs';
import { mcpStatus, toolPresent } from '../mcp/status.mjs';
import { assessNodeVersion } from '../security/node-policy.mjs';
import { keptMode, retrySync } from '../fs/atomic.mjs';
import { currentVersion } from '../version.mjs';
import { isInside } from '../security/real-path.mjs';
import { cairnOwns, mayWriteMcpEntry, mcpLaunchHash } from './mcp-ownership.mjs';
import { parseJson } from '../fs/json.mjs';

// The install manifest (rendered/install/manifest.json) and each backup manifest: `schemaVersion` is
// the format, `cairnVersion` the Cairn that wrote it. A newer format is read for what this Cairn
// knows (the files it lists), with a warning; it is only replaced through a backup (docs/STABILITY.md).
export const INSTALL_MANIFEST_VERSION = 1;

/** A warning when `manifest` was written in a newer format than this Cairn writes; else null. */
export function manifestVersionWarning(manifest, label) {
  const version = manifest?.schemaVersion;
  if (typeof version !== 'number' || !Number.isInteger(version) || version <= INSTALL_MANIFEST_VERSION) return null;
  const by = typeof manifest.cairnVersion === 'string' ? ` by Cairn ${manifest.cairnVersion}` : '';
  return { rule: 'install-manifest-newer', message: `${label} was written${by} in a newer format (schemaVersion ${version}; this Cairn ${currentVersion()} writes ${INSTALL_MANIFEST_VERSION}): only the files it lists are read.` };
}

function timestamp() {
  return new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
}

// The name of a file's copy in a backup: a hash of its path. (Before 1.0 it was the path in base64url, which
// passes the 255-byte file name limit for a path of about 190 characters; old backups keep their names in
// their manifest, so rollback reads both.)
function encodedBackupName(path) {
  return createHash('sha256').update(path).digest('hex').slice(0, 40);
}

function hasCairnMarker(content) {
  return /cairn:managed-file/.test(Buffer.from(content).toString('utf8'));
}

/** `path` is `root` or below it (security/real-path.mjs isInside). */
export const within = (root, path) => isInside(root, path, { allowEqual: true });

export function allowedInstallRoots(home) {
  const root = cairnHome(home);
  const user = userHome(root);
  return [
    root,
    join(user, '.copilot'),
    join(user, '.kiro'),
    // Only the generated plugin folder: the rest of ~/.claude (settings, memory, sessions) is the user's.
    join(user, '.claude', 'skills', 'cairn'),
    join(user, '.codex'),
    // The open Agent Skills folder (agentskills.io): only the skills Cairn writes there carry its marker.
    join(user, '.agents', 'skills'),
    vscodeUserDirectory(root),
  ].map((path) => resolve(path));
}

/**
 * An install manifest (or backup manifest) written for another home: every path it lists is outside this
 * home's install roots, as after copying ~/.cairn to another computer or user (CLI audit finding 40).
 * Returns { foreign: false } or { foreign: true, example } (one listed path, to name the other home).
 */
export function foreignManifest(home, files) {
  const paths = (Array.isArray(files) ? files : []).map((entry) => entry?.path).filter((path) => typeof path === 'string' && path);
  if (paths.length === 0) return { foreign: false };
  const roots = allowedInstallRoots(home);
  const inside = paths.some((path) => roots.some((allowed) => within(allowed, resolve(path))));
  return inside ? { foreign: false } : { foreign: true, example: paths[0] };
}

export function existingAncestor(path) {
  let candidate = resolve(path);
  while (!existsSync(candidate) && dirname(candidate) !== candidate) candidate = dirname(candidate);
  return candidate;
}

/**
 * `allowed` (an install root, or its nearest existing parent) as it is on disk when the folder holding it is
 * itself reached through a link: the user's home (a profile on another disk, a synced folder), or the parent
 * of a Cairn home kept elsewhere (macOS /var -> /private/var). A link below that folder still leads out.
 */
export function realRoot(allowed, user) {
  const anchor = user && within(resolve(user), resolve(allowed)) ? resolve(user) : dirname(resolve(allowed));
  try { return join(realpathSync(anchor), relative(anchor, resolve(allowed))); } catch { return resolve(allowed); }
}

/** True when `real` (a path resolved through links) is inside one of `roots`, by name or through a linked home. */
export function insideRealRoots(roots, real, user) {
  return roots.some((allowed) => {
    const existing = existingAncestor(allowed);
    return within(existing, real) || within(realRoot(existing, user), real);
  });
}

export function realExistingPath(path) {
  let candidate = path;
  while (!existsSync(candidate)) {
    const parent = dirname(candidate);
    if (parent === candidate) return resolve(path);
    candidate = parent;
  }
  return realpathSync(candidate);
}

// The user's MCP file is not valid JSON (a comment, a trailing comma, a typo): Cairn's entry is not added
// and the file is left byte for byte; install goes on with the other files and lists this one as skipped.
export class McpFileInvalid extends Error {}

// The name of a pack's managed server is taken by the user's own entry in that file: Cairn does not write it.
export class McpNameTaken extends Error {}

function mergeMcpServer(original, name, content, collection = 'mcpServers', recorded = null) {
  const text = original.toString('utf8').replace(/^\uFEFF/, '');
  let config;
  try {
    config = text.trim() ? parseJson(text) : {};
  } catch (error) {
    throw new McpFileInvalid(error.message);
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new McpFileInvalid('it is not a JSON object');
  config[collection] ??= {};
  if (Array.isArray(config[collection]) || typeof config[collection] !== 'object') {
    throw new Error(`MCP configuration has an invalid ${collection} value`);
  }
  const next = parseJson(content);
  const existing = Object.hasOwn(config[collection], name) ? config[collection][name] : undefined;
  if (!mayWriteMcpEntry(existing, next, recorded)) throw new McpNameTaken(name);
  config[collection][name] = next;
  return Buffer.from(`${JSON.stringify(config, null, 2)}\n`);
}

// A Kiro CLI setting (~/.kiro/settings/cli.json holds flat dotted keys, kiro.dev/docs/reference/settings):
// one top-level key set to the entry's JSON value; every other key stays as the user or Kiro wrote it.
export function mergeSetting(original, name, content) {
  const text = original.toString('utf8').replace(/^\uFEFF/, '');
  const config = text.trim() ? parseJson(text) : {};
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('The settings file is not a JSON object');
  config[name] = parseJson(content);
  return Buffer.from(`${JSON.stringify(config, null, 2)}\n`);
}

function nextBytes(original, entry, recorded) {
  if (entry.operation === 'file') return Buffer.from(entry.content);
  if (entry.operation === 'mcp') return mergeMcpServer(original, entry.name, entry.content, entry.collection, recorded);
  if (entry.operation === 'setting') return mergeSetting(original, entry.name, entry.content);
  return Buffer.from(replaceMarkedBlock(original.toString('utf8'), entry.name, entry.content, entry.style));
}

// `packs` overrides the configured selection (a pack toggle preview); default is what the config enables.
// `models` overrides the configured tier/model config (a model-tier preview); default is what each
// adapter reads itself from ~/.cairn/config.json (core/config/models.mjs).
// The plan is computed with `home` as the Cairn home external packs are read from, for every adapter.
export async function planInstall(options = {}) {
  return withPacksHome(cairnHome(options.home), () => withPackReads(() => planInstallIn(options)));
}

async function planInstallIn({ home, adapters, force = false, packs: selection, models } = {}) {
  const root = cairnHome(home);
  const packs = new Set(selection ?? installPackNames({ home: root }));
  const changes = [];
  const installed = [];
  const skipped = [];
  const manifestPath = join(root, 'rendered', 'install', 'manifest.json');
  const warnings = [];
  // The manifest only says which files Cairn wrote before. Unreadable (a crash mid-write, a bad edit):
  // this run rebuilds it, and a file without a Cairn marker is treated as not Cairn's.
  let priorManifest = null;
  try {
    priorManifest = readJson(manifestPath);
  } catch (error) {
    warnings.push({ rule: 'install-manifest-unreadable', message: `${error.message.replace(/\. Fix or delete it.*$/, '')}. The install manifest is rebuilt from this run; files without a Cairn marker are treated as not Cairn's.` });
  }
  const newer = manifestVersionWarning(priorManifest, 'The install manifest');
  if (newer) warnings.push({ ...newer, message: `${newer.message} \`cairn install --apply\` rewrites it in this Cairn's format and keeps the newer one in its backup (\`cairn rollback\` puts it back).` });
  const priorFiles = new Set((Array.isArray(priorManifest?.files) ? priorManifest.files : [])
    .map(({ path }) => resolve(path)));
  // The MCP entries Cairn wrote before, by file and server name: only those it may replace or take back.
  const priorMcp = new Map((Array.isArray(priorManifest?.files) ? priorManifest.files : [])
    .filter((item) => item?.operation === 'mcp' && item.path && item.name)
    .map((item) => [`${resolve(item.path)}\0${item.name}`, item]));
  const ignored = readIgnoredTools({ home: root });
  for (const adapter of adaptersFrom({ adapters })) {
    if (!adapter || typeof adapter.id !== 'string' || typeof adapter.render !== 'function') {
      throw new Error('Each adapter requires id and render()');
    }
    // A tool the person ignores (config ignoredTools) gets nothing; what Cairn wrote for it before is taken back below.
    if (ignored.includes(adapter.id)) {
      skipped.push({ adapter: adapter.id, action: 'ignored', reason: `${adapter.id} is ignored (cairn config set ignoredTools)` });
      continue;
    }
    const rendered = await adapter.render({ home: root, packs, ...(models ? { models } : {}) });
    for (const entry of rendered ?? []) {
      if (!entry.path || !entry.name || typeof entry.content !== 'string') {
        throw new Error(`Adapter ${adapter.id} returned an invalid render entry`);
      }
      const path = resolve(entry.path);
      // Several entries can merge into one shared file (two MCP servers, several settings): each one
      // starts from the bytes the previous one produced, and the file gets a single change.
      const pending = changes.find((change) => change.path === path);
      const original = pending ? pending.next : existsSync(path) ? readFileSync(path) : Buffer.alloc(0);
      const conflict = (entry.operation ?? 'block') === 'file'
        && existsSync(path)
        && !hasCairnMarker(original)
        && !priorFiles.has(path);
      if (conflict && !force) {
        skipped.push({ path, action: 'conflict', reason: 'unowned existing file' });
        continue;
      }
      let next;
      try {
        next = nextBytes(original, entry, priorMcp.get(`${path}\0${entry.name}`));
      } catch (error) {
        // F3: a pack's managed server never replaces the user's own server of the same name.
        if (error instanceof McpNameTaken) {
          skipped.push({
            path,
            adapter: adapter.id,
            action: 'conflict',
            code: 'pack-mcp-name-taken',
            name: entry.name,
            reason: `${path} already has your own MCP server named "${entry.name}": Cairn did not replace it. Rename or remove your entry (or disable the pack that declares "${entry.name}"), then run cairn install again`,
          });
          continue;
        }
        // A tool's settings or MCP file it cannot read as JSON: the rest installs, that entry waits for the fix.
        if (error instanceof McpFileInvalid) {
          skipped.push({
            path,
            adapter: adapter.id,
            action: 'invalid-json',
            reason: `${path} is not valid JSON (${error.message}): Cairn's MCP entry was not added and the file was left as it is; fix the file and run cairn install again`,
          });
          continue;
        }
        if (entry.operation !== 'setting') throw error;
        skipped.push({ path, action: 'invalid', reason: `${error.message}: setting ${entry.name} not written` });
        continue;
      }
      if (pending) pending.next = next;
      else if (!original.equals(next)) changes.push({
        path,
        previousExists: existsSync(path),
        previous: original,
        next,
        adapter: adapter.id,
        name: entry.name,
        style: entry.style ?? 'html',
        contentHash: blockHash(entry.content.replace(/\n$/, '')),
        operation: entry.operation ?? 'block',
      });
      installed.push({
        path,
        adapter: adapter.id,
        name: entry.name,
        style: entry.style ?? 'html',
        hash: entry.operation === 'setting' ? sha256(Buffer.from(entry.content))
          : entry.operation && entry.operation !== 'block'
            ? sha256(next)
            : blockHash(entry.content.replace(/\n$/, '')),
        operation: entry.operation ?? 'block',
        ...(entry.operation === 'mcp' ? { launchHash: mcpLaunchHash(parseJson(entry.content)) } : {}),
      });
    }
  }
  const desiredPaths = new Set(installed.map(({ path }) => resolve(path)));
  for (const entry of Array.isArray(priorManifest?.files) ? priorManifest.files : []) {
    if (!entry.path || !['file', 'mcp', 'setting'].includes(entry.operation)) continue;
    const path = resolve(entry.path);
    if (!existsSync(path)) continue;
    if (!allowedInstallRoots(home).some((allowed) => within(allowed, path))) continue;
    if (entry.operation === 'setting') {
      // A setting Cairn wrote earlier that it no longer renders: removed only while it still holds the
      // value Cairn wrote (the user's own value for the same key is theirs).
      if (installed.some((item) => resolve(item.path) === path && item.name === entry.name)) continue;
      const pending = changes.find((change) => change.path === path);
      const previous = pending ? pending.next : readFileSync(path);
      let config;
      try { config = parseJson(previous.toString('utf8').replace(/^\uFEFF/, '')); } catch { continue; }
      if (!config || typeof config !== 'object' || !Object.hasOwn(config, entry.name)) continue;
      if (sha256(Buffer.from(JSON.stringify(config[entry.name]))) !== entry.hash) continue;
      delete config[entry.name];
      const next = Buffer.from(`${JSON.stringify(config, null, 2)}\n`);
      if (pending) pending.next = next;
      else changes.push({ path, previousExists: true, previous, next, adapter: entry.adapter, name: entry.name, operation: 'setting' });
      continue;
    }
    if (entry.operation === 'mcp') {
      // A server entry Cairn wrote earlier that no adapter renders any more.
      if (installed.some((item) => resolve(item.path) === path && item.name === entry.name)) continue;
      const previous = readFileSync(path);
      let config;
      try { config = parseJson(previous.toString('utf8')); } catch { continue; }
      const collection = ['servers', 'mcpServers'].find((key) => config?.[key]?.[entry.name]);
      if (!collection) continue;
      // Only the entry Cairn wrote: a server the user put back under that name stays.
      if (!cairnOwns(config[collection][entry.name], entry)) continue;
      delete config[collection][entry.name];
      changes.push({
        path,
        previousExists: true,
        previous,
        next: Buffer.from(`${JSON.stringify(config, null, 2)}\n`),
        adapter: entry.adapter,
        name: entry.name,
        operation: 'mcp',
      });
      continue;
    }
    if (desiredPaths.has(path)) continue;
    const previous = readFileSync(path);
    if (!within(root, path) && !hasCairnMarker(previous)) continue;
    changes.push({
      path,
      previousExists: true,
      previous,
      next: Buffer.alloc(0),
      adapter: entry.adapter,
      name: entry.name,
      operation: 'delete',
    });
  }

  const modified = new Set(checkDrift({ home: root }).drifted
    .filter(({ status }) => status === 'modified').map(({ path }) => resolve(path)));
  for (const change of changes) {
    if (modified.has(resolve(change.path))) change.modifiedSinceInstall = true;
  }

  const manifest = {
    schemaVersion: INSTALL_MANIFEST_VERSION,
    cairnVersion: currentVersion(),
    files: installed.map((entry) => ({ ...entry, path: entry.path })),
  };
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  const previousManifest = existsSync(manifestPath) ? readFileSync(manifestPath) : Buffer.alloc(0);
  if (!previousManifest.equals(manifestBytes)) changes.push({
    path: manifestPath,
    previousExists: existsSync(manifestPath),
    previous: previousManifest,
    next: manifestBytes,
    adapter: 'install',
    name: 'manifest',
  });
  // Agents are rendered even when an MCP server they request is not configured: say so.
  const harnesses = adaptersFrom({ adapters }).map(({ id }) => id)
    .filter((id) => !ignored.includes(id))
    .filter((id) => MCP_HARNESSES.includes(id) && toolPresent(root, id));
  warnings.push(...mcpStatus({ root, packs, harnesses, plannedManaged: true }).findings
    .map(({ severity, ...finding }) => finding));
  // Packs that did not load, requirements, collisions: the install renders what loads and says what it left out.
  warnings.push(...packFindings({ home: root, packs: [...packs] }).findings.filter(({ severity }) => severity !== 'info')
    .map(({ rule, pack, message }) => ({ rule, ...(pack ? { pack } : {}), message })));
  // The pack lock and the personal pack's pack.json are part of the plan: backed up, listed in a dry run, undone by rollback.
  const lock = planPackLock({ home: root, packs });
  changes.push(...lock.changes);
  warnings.push(...lock.warnings);
  // The user's native tool options (config `passthrough`): what each agent file gets, and every key
  // refused or aimed at a role no enabled pack renders, so nothing is dropped silently.
  const kiroServers = selectedMcpServers(packs).filter(({ managed, harnesses }) => managed && harnesses.includes('kiro')).map(({ name }) => name);
  const passthrough = passthroughReport(readPassthrough({ home: root }), selectedPackAgents(packs).map(({ name }) => name), { servers: kiroServers });
  const scope = (tool, agent) => (agent.startsWith('mcp.') || agent === 'settings' ? `${tool}.${agent}` : `${tool}.agents.${agent}`);
  for (const { tool, agent, key, reason } of passthrough.refused) {
    warnings.push({ rule: 'passthrough-refused', message: `passthrough ${scope(tool, agent)}.${key} is not applied: ${reason}.` });
  }
  for (const { tool, agent, server } of passthrough.unknownAgents) {
    warnings.push(server
      ? { rule: 'passthrough-unknown-server', message: `passthrough ${tool}.mcp.${server} names no MCP server Cairn manages for ${tool}; nothing is applied for it.` }
      : { rule: 'passthrough-unknown-agent', message: `passthrough ${tool}.agents.${agent} names no rendered agent; nothing is applied for it.` });
  }
  return { home: root, changes, manifest, skipped, warnings, lock: lock.lock, passthrough };
}

export async function runInstall(options = {}) {
  const node = assessNodeVersion(options.nodeVersion);
  if (options.apply && !node.supported) throw new Error(node.message);
  const plan = await planInstall(options);
  if (!options.apply) {
    return {
      dryRun: true,
      node,
      home: plan.home,
      changed: plan.changes.map(({ path, previousExists, modifiedSinceInstall }) => ({
        path,
        action: previousExists ? 'update' : 'create',
        ...(modifiedSinceInstall ? { note: 'file was modified since install; apply will overwrite it (backup is kept)' } : {}),
      })),
      skipped: plan.skipped,
      warnings: plan.warnings,
      lock: plan.lock,
      passthrough: plan.passthrough,
    };
  }
  if (plan.changes.length === 0) return { applied: true, node, changed: [], skipped: plan.skipped, warnings: plan.warnings, lock: plan.lock, passthrough: plan.passthrough, backup: null };
  const backup = backupAndApply(plan.home, plan.changes);
  return {
    applied: true,
    node,
    home: plan.home,
    changed: plan.changes.map(({ path }) => path),
    skipped: plan.skipped,
    warnings: plan.warnings,
    lock: plan.lock,
    passthrough: plan.passthrough,
    modifiedSinceInstall: plan.changes.filter((change) => change.modifiedSinceInstall).map(({ path }) => path),
    backup,
  };
}

/**
 * Backs up the current bytes of every planned change in `<home>/backups/<timestamp>` (the backup
 * `cairn rollback` restores), then writes or deletes each file. Shared by install and uninstall.
 * Returns the backup's timestamp name.
 */
export function backupAndApply(home, changes, { rename = renameSync } = {}) {
  const base = join(home, 'backups', timestamp());
  let backup = base;
  // Two runs in the same second (install then uninstall) keep separate backups, sorted oldest first.
  for (let count = 1; existsSync(backup); count += 1) backup = `${base}-${process.pid}${count > 1 ? `-${count}` : ''}`;
  const createdDirectories = new Set();
  for (const change of changes) {
    let directory = dirname(change.path);
    while (!existsSync(directory)) {
      createdDirectories.add(resolve(directory));
      const parent = dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  }
  // Backups hold copies of the user's tool configs (their own MCP servers' tokens too): private on POSIX.
  mkdirSync(join(home, 'backups'), { recursive: true, mode: 0o700 });
  mkdirSync(join(backup, 'files'), { recursive: true, mode: 0o700 });
  const records = [];
  for (const change of changes) {
    const record = {
      path: change.path,
      existed: change.previousExists,
      file: encodedBackupName(change.path),
    };
    if (change.previousExists) writeFileSync(join(backup, 'files', record.file), change.previous, { mode: 0o600 });
    records.push(record);
  }
  writeFileSync(join(backup, 'manifest.json'), `${JSON.stringify({
    schemaVersion: INSTALL_MANIFEST_VERSION,
    cairnVersion: currentVersion(),
    createdAt: new Date().toISOString(),
    files: records,
    createdDirectories: [...createdDirectories],
  }, null, 2)}\n`, { mode: 0o600 });
  for (const change of changes) {
    if (change.operation === 'delete') {
      rmSync(change.path, { force: true });
      continue;
    }
    mkdirSync(dirname(change.path), { recursive: true });
    const temporary = `${change.path}.cairn-${process.pid}`;
    // A rewrite keeps the file's own mode (never wider); a new tool config that can hold the user's MCP
    // servers or settings is created 0600, other new files with the default mode.
    const fallback = ['mcp', 'setting'].includes(change.operation) ? 0o600 : 0o666;
    rmSync(temporary, { force: true });
    writeFileSync(temporary, change.next, { mode: change.previousExists ? keptMode(change.path, fallback) : fallback });
    // Windows: an antivirus or indexer holding the file makes a rename fail for a moment (EPERM, EBUSY).
    try {
      retrySync(() => rename(temporary, change.path));
    } catch (error) {
      rmSync(temporary, { force: true });
      throw new Error(`Cannot write ${change.path} (${error.code ?? error.message}); the files written before it are in backup ${backup.split(sep).at(-1)}: run cairn rollback to undo, or try again`);
    }
  }
  pruneBackups(home);
  return backup.split(sep).at(-1);
}

// Install backups are kept for `cairn rollback`; without a limit they grew by one folder per install or
// uninstall (dozens in two weeks), each with copies of the tools' configs. The newest ones are kept.
export const KEEP_BACKUPS = 20;

/**
 * Removes the oldest install backups beyond `keep` (names sort oldest first, as rollback reads them). Only
 * folders that look like Cairn's (a timestamp name and a manifest.json) are touched; a removal that fails
 * (a file held open on Windows) is left for the next run. Returns the names removed.
 */
export function pruneBackups(home, { keep = KEEP_BACKUPS } = {}) {
  const backups = join(home, 'backups');
  if (!existsSync(backups)) return [];
  const entries = readdirSync(backups)
    .filter((entry) => /^\d{14}(?:-[0-9-]+)?$/.test(entry) && existsSync(join(backups, entry, 'manifest.json')))
    .sort();
  const removed = [];
  for (const entry of entries.slice(0, Math.max(0, entries.length - keep))) {
    try {
      rmSync(join(backups, entry), { recursive: true, force: true });
      removed.push(entry);
    } catch {
      // Held open: tried again after the next install.
    }
  }
  return removed;
}

export function rollback({ home, to } = {}) {
  const root = cairnHome(home);
  const backups = join(root, 'backups');
  let target = to;
  // A backup whose manifest cannot be read (a run killed while writing it) cannot be restored: the default
  // is the newest readable one, and the others are named in `skipped`, never a rollback stuck on them.
  const skipped = [];
  if (!target) {
    const entries = existsSync(backups) ? readdirSync(backups).filter((entry) => existsSync(join(backups, entry, 'manifest.json'))).sort() : [];
    while (entries.length > 0 && !target) {
      const candidate = entries.pop();
      let candidateManifest = null;
      try { candidateManifest = readJson(join(backups, candidate, 'manifest.json')); } catch { candidateManifest = null; }
      // A backup made for another home (this one was copied or moved) cannot be restored here either.
      if (candidateManifest && Array.isArray(candidateManifest.files) && !foreignManifest(home, candidateManifest.files).foreign) target = candidate;
      else skipped.push(candidate);
    }
    if (!target) return { restored: [], backup: null, ...(skipped.length ? { skipped } : {}) };
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(target ?? '')) throw new Error('Invalid backup timestamp');
  const directory = join(backups, target);
  const manifest = readJson(join(directory, 'manifest.json'));
  if (!manifest || !Array.isArray(manifest.files)) throw new Error(`Invalid or missing backup: ${target}`);
  // A backup made by a newer Cairn is restored when its records read as this Cairn's (path, existed,
  // file); anything else is refused before a file is touched.
  const newer = manifestVersionWarning(manifest, `Backup ${target}`);
  if (newer && manifest.files.some((record) => !record || typeof record.path !== 'string' || (record.existed && typeof record.file !== 'string'))) {
    throw new Error(`Backup ${target} was written by a newer Cairn in a format this one cannot restore; nothing was changed. Update Cairn, then run cairn rollback again.`);
  }
  const roots = allowedInstallRoots(home);
  const validatePath = (value) => {
    const path = resolve(value);
    if (!roots.some((allowed) => within(allowed, path))) {
      throw new Error(`Refusing rollback path outside allowed install roots: ${value}`);
    }
    // A root that does not exist yet (the Claude Code plugin folder before its first install, or after
    // a rollback removed it) stands for its nearest existing parent, by name: a symlink there still fails.
    const existing = realExistingPath(path);
    if (!insideRealRoots(roots, existing, userHome(cairnHome(home)))) {
      throw new Error(`Refusing rollback path outside allowed install roots: ${value}`);
    }
  };
  for (const record of manifest.files) validatePath(record.path);
  // A folder the install created may also be a parent of a root (~/.claude and ~/.claude/skills above
  // the plugin folder) inside the user's home; it is only ever removed when empty.
  const user = resolve(userHome(root));
  for (const path of manifest.createdDirectories ?? []) {
    const folder = resolve(path);
    if (within(user, folder) && folder !== user && roots.some((allowed) => within(folder, allowed))) {
      const real = realExistingPath(folder);
      if (!within(existingAncestor(folder), real) && !within(realRoot(existingAncestor(folder), user), real)) throw new Error(`Refusing rollback path outside allowed install roots: ${path}`);
      continue;
    }
    validatePath(path);
  }
  for (const record of manifest.files) {
    if (record.existed) {
      mkdirSync(dirname(record.path), { recursive: true });
      cpSync(join(directory, 'files', record.file), record.path);
    } else {
      rmSync(record.path, { force: true });
    }
  }
  rmSync(directory, { recursive: true, force: true });
  try {
    rmdirSync(backups);
  } catch (error) {
    if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error;
  }
  for (const path of [...(manifest.createdDirectories ?? [])].sort((left, right) => right.length - left.length)) {
    try {
      rmdirSync(path);
    } catch (error) {
      if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error;
    }
  }
  return { restored: manifest.files.map(({ path }) => path), backup: target, ...(newer ? { warnings: [newer] } : {}), ...(skipped.length ? { skipped } : {}) };
}
