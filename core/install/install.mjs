import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep, isAbsolute } from 'node:path';
import { adaptersFrom } from './adapters.mjs';
import { blockHash, replaceMarkedBlock } from './blocks.mjs';
import { userHome, vscodeUserDirectory } from './paths.mjs';
import { cairnHome, readJson, sha256 } from './state.mjs';

function timestamp() {
  return new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
}

function encodedBackupName(path) {
  return Buffer.from(path).toString('base64url');
}

function hasCairnMarker(content) {
  return /cairn:managed-file/.test(Buffer.from(content).toString('utf8'));
}

function within(root, path) {
  const rel = relative(root, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function allowedInstallRoots(home) {
  const root = cairnHome(home);
  const user = userHome(root);
  return [
    root,
    join(user, '.copilot'),
    join(user, '.kiro'),
    vscodeUserDirectory(root),
  ].map((path) => resolve(path));
}

function realExistingPath(path) {
  let candidate = path;
  while (!existsSync(candidate)) {
    const parent = dirname(candidate);
    if (parent === candidate) return resolve(path);
    candidate = parent;
  }
  return realpathSync(candidate);
}

function mergeMcpServer(original, name, content, collection = 'mcpServers') {
  const text = original.toString('utf8');
  const config = text.trim() ? JSON.parse(text) : {};
  config[collection] ??= {};
  if (Array.isArray(config[collection]) || typeof config[collection] !== 'object') {
    throw new Error(`MCP configuration has an invalid ${collection} value`);
  }
  config[collection][name] = JSON.parse(content);
  return Buffer.from(`${JSON.stringify(config, null, 2)}\n`);
}

function nextBytes(original, entry) {
  if (entry.operation === 'file') return Buffer.from(entry.content);
  if (entry.operation === 'mcp') return mergeMcpServer(original, entry.name, entry.content, entry.collection);
  return Buffer.from(replaceMarkedBlock(original.toString('utf8'), entry.name, entry.content, entry.style));
}

export async function planInstall({ home, adapters, force = false } = {}) {
  const root = cairnHome(home);
  const changes = [];
  const installed = [];
  const skipped = [];
  const manifestPath = join(root, 'rendered', 'install', 'manifest.json');
  const priorManifest = readJson(manifestPath);
  const priorFiles = new Set((Array.isArray(priorManifest?.files) ? priorManifest.files : [])
    .map(({ path }) => resolve(path)));
  for (const adapter of adaptersFrom({ adapters })) {
    if (!adapter || typeof adapter.id !== 'string' || typeof adapter.render !== 'function') {
      throw new Error('Each adapter requires id and render()');
    }
    const rendered = await adapter.render({ home: root });
    for (const entry of rendered ?? []) {
      if (!entry.path || !entry.name || typeof entry.content !== 'string') {
        throw new Error(`Adapter ${adapter.id} returned an invalid render entry`);
      }
      const path = resolve(entry.path);
      const original = existsSync(path) ? readFileSync(path) : Buffer.alloc(0);
      const conflict = (entry.operation ?? 'block') === 'file'
        && existsSync(path)
        && !hasCairnMarker(original)
        && !priorFiles.has(path);
      if (conflict && !force) {
        skipped.push({ path, action: 'conflict', reason: 'unowned existing file' });
        continue;
      }
      const next = nextBytes(original, entry);
      if (!original.equals(next)) changes.push({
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
        hash: entry.operation && entry.operation !== 'block'
          ? sha256(next)
          : blockHash(entry.content.replace(/\n$/, '')),
        operation: entry.operation ?? 'block',
      });
    }
  }

  const manifest = {
    schemaVersion: 1,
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
  return { home: root, changes, manifest, skipped };
}

export async function runInstall(options = {}) {
  const plan = await planInstall(options);
  if (!options.apply) {
    return {
      dryRun: true,
      home: plan.home,
      changed: plan.changes.map(({ path, previousExists }) => ({ path, action: previousExists ? 'update' : 'create' })),
      skipped: plan.skipped,
    };
  }
  if (plan.changes.length === 0) return { applied: true, changed: [], skipped: plan.skipped, backup: null };
  let backup = join(plan.home, 'backups', timestamp());
  if (existsSync(backup)) backup = `${backup}-${process.pid}`;
  mkdirSync(join(backup, 'files'), { recursive: true });
  const records = [];
  for (const change of plan.changes) {
    const record = {
      path: change.path,
      existed: change.previousExists,
      file: encodedBackupName(change.path),
    };
    if (change.previousExists) writeFileSync(join(backup, 'files', record.file), change.previous);
    records.push(record);
  }
  writeFileSync(join(backup, 'manifest.json'), `${JSON.stringify({ schemaVersion: 1, createdAt: new Date().toISOString(), files: records }, null, 2)}\n`);
  for (const change of plan.changes) {
    mkdirSync(dirname(change.path), { recursive: true });
    const temporary = `${change.path}.cairn-${process.pid}`;
    writeFileSync(temporary, change.next);
    renameSync(temporary, change.path);
  }
  return {
    applied: true,
    home: plan.home,
    changed: plan.changes.map(({ path }) => path),
    skipped: plan.skipped,
    backup: backup.split(sep).at(-1),
  };
}

export function rollback({ home, to } = {}) {
  const root = cairnHome(home);
  const backups = join(root, 'backups');
  let target = to;
  if (!target) {
    const entries = existsSync(backups) ? readdirSync(backups).filter((entry) => existsSync(join(backups, entry, 'manifest.json'))).sort() : [];
    if (entries.length === 0) throw new Error('No install backup found');
    target = entries.at(-1);
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(target ?? '')) throw new Error('Invalid backup timestamp');
  const directory = join(backups, target);
  const manifest = readJson(join(directory, 'manifest.json'));
  if (!manifest || !Array.isArray(manifest.files)) throw new Error(`Invalid or missing backup: ${target}`);
  const roots = allowedInstallRoots(home);
  for (const record of manifest.files) {
    const path = resolve(record.path);
    if (!roots.some((allowed) => within(allowed, path))) {
      throw new Error(`Refusing rollback path outside allowed install roots: ${record.path}`);
    }
    const existing = realExistingPath(path);
    if (!roots.some((allowed) => within(allowed, existing))) {
      throw new Error(`Refusing rollback path outside allowed install roots: ${record.path}`);
    }
  }
  for (const record of manifest.files) {
    if (record.existed) {
      mkdirSync(dirname(record.path), { recursive: true });
      cpSync(join(directory, 'files', record.file), record.path);
    } else {
      rmSync(record.path, { force: true });
    }
  }
  return { restored: manifest.files.map(({ path }) => path), backup: target };
}
