import { randomUUID } from 'node:crypto';
import {
  existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, win32 } from 'node:path';
import { spawnSync } from 'node:child_process';

import { DEFAULT_ROLES } from './config.mjs';
import { uuidv7 } from './id.mjs';
import { parseNote, yamlScalar } from './frontmatter.mjs';
import { isRawLayerFile, listNotes } from './vault.mjs';

const MANIFEST = join('_brain', 'migration-2.json');
// The newest brain layout this Cairn knows (note-v2). A brain whose `_brain/config.json` says more was
// written by a newer Cairn: migrating it would rewrite it down to 2, so it is refused, dry run included.
export const BRAIN_SCHEMA_VERSION = 2;
const V2_TYPE_MAP = new Map([['ticket', 'work-item']]);
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function firstLineEnding(text) {
  return text.match(/\r\n|\n|\r/)?.[0] ?? '\n';
}

function frontmatterBounds(text) {
  const opening = /^(?:\uFEFF)?---(\r\n|\n|\r)/.exec(text);
  if (!opening) return null;
  const close = /(?:^|\r\n|\n|\r)---(?=\r\n|\n|\r|$)/g;
  close.lastIndex = opening[0].length;
  const match = close.exec(text);
  if (!match) return null;
  return {
    contentStart: opening[0].length,
    contentEnd: match.index + match[0].length - 3,
  };
}

function replaceTopLevelType(frontmatter, from, to) {
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^type:(\\s*)(?:"${escaped}"|'${escaped}'|${escaped})(.*)$`, 'm');
  if (!pattern.test(frontmatter)) return { text: frontmatter, changed: false };
  return {
    text: frontmatter.replace(pattern, (line, space, suffix) => {
      const quote = line.match(/^type:\s*(["'])/)?.[1];
      return `type:${space}${quote ? `${quote}${to}${quote}` : to}${suffix}`;
    }),
    changed: true,
  };
}

function hasExplicitJiraSource(props, notePath) {
  if (!/(^|\/)Tickets\//i.test(notePath) || !/[A-Z][A-Z0-9]+-\d+/i.test(notePath)) return false;
  return props.jira !== undefined
    || props.jira_status !== undefined
    || props.ticket_type !== undefined;
}

function classifySource(props, notePath) {
  return /(^|\/)Sources\/Confluence(\/|$)/i.test(notePath)
    || props.page_id !== undefined
    || (['ticket', 'work-item'].includes(String(props.type ?? ''))
      && hasExplicitJiraSource(props, notePath));
}

function privacyForClassification(classification) {
  // restricted notes stay readable by the owner's own agent; only confidential ones are hidden from MCP.
  return ({ public: 'green', internal: 'orange', restricted: 'orange', confidential: 'red' })[classification] ?? 'orange';
}

function originForNote(props, vaultOrigin) {
  if (String(props.type ?? '') === 'source' && typeof props.url === 'string' && props.url) {
    return props.url;
  }
  return vaultOrigin;
}

function migrationForNote(before, notePath, identity) {
  const text = decoder.decode(before);
  const parsed = parseNote(text);
  const bounds = frontmatterBounds(text);
  if (isRawLayerFile(notePath, parsed.props)) {
    return { finding: { path: notePath, code: 'RAW_LAYER' } };
  }
  if (!bounds || !parsed.hasFm) return { finding: { path: notePath, code: 'MISSING_TYPE' } };
  if (parsed.props.type === undefined || parsed.props.type === '') {
    return { finding: { path: notePath, code: 'MISSING_TYPE' } };
  }

  const newline = firstLineEnding(text);
  const prefix = text.slice(0, bounds.contentStart);
  let frontmatter = text.slice(bounds.contentStart, bounds.contentEnd);
  const changes = [];
  const mappedType = V2_TYPE_MAP.get(String(parsed.props.type));
  if (mappedType) {
    const replacement = replaceTopLevelType(frontmatter, String(parsed.props.type), mappedType);
    if (replacement.changed) {
      frontmatter = replacement.text;
      changes.push({ action: 'map_type', from: parsed.props.type, to: mappedType });
    }
  }
  if (mappedType === 'work-item' && parsed.props.tracker === undefined) {
    frontmatter += `${frontmatter.endsWith('\n') || frontmatter.endsWith('\r') ? '' : newline}tracker: jira`;
    changes.push({ action: 'add', field: 'tracker', value: 'jira' });
  }

  const classification = parsed.props.classification
    || (classifySource(parsed.props, notePath) ? 'internal' : 'restricted');
  const privacy = parsed.props.privacy || privacyForClassification(classification);
  const additions = [
    ['id', parsed.props.id === undefined ? uuidv7() : parsed.props.id],
    ['owner', identity.owner],
    ['origin', originForNote(parsed.props, identity.origin)],
    ['visibility', 'personal'],
    ['classification', classification],
    ['privacy', privacy],
  ];
  for (const [field, value] of additions) {
    if (parsed.props[field] !== undefined && parsed.props[field] !== '') continue;
    frontmatter += `${frontmatter.endsWith('\n') || frontmatter.endsWith('\r') ? '' : newline}${field}: ${yamlScalar(value)}`;
    changes.push({ action: 'add', field, value: field === 'id' ? '<uuidv7>' : value });
  }

  if (changes.length === 0) return null;
  if (!frontmatter.endsWith('\n') && !frontmatter.endsWith('\r')) frontmatter += newline;
  const after = Buffer.from(`${prefix}${frontmatter}${text.slice(bounds.contentEnd)}`, 'utf8');
  return { path: notePath, before, after, changes };
}

function mostCommonProperty(notes, property) {
  const counts = new Map();
  for (const note of notes) {
    const value = note.parsed?.props[property];
    if (typeof value === 'string' && value) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
}

function inferOwner(vault, notes) {
  const existing = mostCommonProperty(notes, 'owner');
  if (existing) return existing;
  if (process.env.USERNAME) return process.env.USERNAME;
  const configured = spawnSync('git', ['-C', vault, 'config', 'user.email'], { encoding: 'utf8' });
  if (configured.status === 0 && configured.stdout.trim()) {
    return configured.stdout.trim().split('@')[0].toLowerCase();
  }
  return 'unknown';
}

function loadConfig(vault) {
  const file = join(vault, '_brain', 'config.json');
  if (!existsSync(file)) return { raw: null, value: {} };
  const raw = readFileSync(file);
  const text = decoder.decode(raw).replace(/^\uFEFF/, '');
  return { raw, value: JSON.parse(text) };
}

function safeTarget(root, path) {
  if (typeof path !== 'string' || !path
    || isAbsolute(path) || win32.isAbsolute(path) || /^[A-Za-z]:/.test(path)) {
    throw new Error(`Unsafe migration path: ${path}`);
  }
  const parts = path.replaceAll('\\', '/').split('/');
  if (parts.includes('..')) throw new Error(`Unsafe migration path: ${path}`);
  const target = resolve(root, path);
  const fromRoot = relative(root, target);
  if (!fromRoot || fromRoot === '..' || fromRoot.startsWith(`..${win32.sep}`)
    || fromRoot.startsWith('../') || isAbsolute(fromRoot) || win32.isAbsolute(fromRoot)) {
    throw new Error(`Unsafe migration path: ${path}`);
  }
  return target;
}

function buildPlan(vault) {
  const root = resolve(vault);
  const notes = [];
  const findings = [];
  for (const file of listNotes(root)) {
    const before = readFileSync(file);
    const path = relative(root, file).replaceAll('\\', '/');
    try {
      const text = decoder.decode(before);
      notes.push({ file, path, before, parsed: parseNote(text) });
    } catch {
      findings.push({ path, code: 'NON_UTF8' });
    }
  }
  const config = loadConfig(root);
  const declared = config.value.schema_version;
  if (typeof declared === 'number' && declared > BRAIN_SCHEMA_VERSION) {
    throw Object.assign(new Error(`Refusing to migrate: this brain uses layout ${declared} (_brain/config.json schema_version), written by a newer Cairn; this Cairn knows layouts up to ${BRAIN_SCHEMA_VERSION}. Update Cairn to use this brain. Nothing was changed.`), { code: 'brain-newer' });
  }
  const owner = config.value.owner ?? inferOwner(root, notes);
  const origin = config.value.vault_id ?? basename(root);
  const noteChanges = [];
  for (const note of notes) {
    const result = migrationForNote(note.before, note.path, { owner, origin });
    if (result?.finding) findings.push(result.finding);
    else if (result) noteChanges.push(result);
  }

  const nextConfig = {
    ...config.value,
    vault_id: origin,
    owner,
    schema_version: 2,
    roles: { ...DEFAULT_ROLES, ...(config.value.roles ?? {}) },
  };
  const configText = `${JSON.stringify(nextConfig, null, 2)}\n`;
  return {
    noteChanges,
    findings,
    config: {
      path: '_brain/config.json',
      before: config.raw,
      after: Buffer.from(configText),
      changed: config.raw === null || !config.raw.equals(Buffer.from(configText)),
    },
  };
}

function gitStatus(vault) {
  const result = spawnSync('git', ['-C', vault, 'status', '--porcelain'], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`Migration requires a git worktree at ${vault}`);
  return result.stdout.trim();
}

function writeFileAtomic(path, contents) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, contents);
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function encodedBuffer(value) {
  return value === null ? null : Buffer.from(value).toString('base64');
}

function printPlan(plan, mode) {
  process.stdout.write(`Mode: ${mode}\n`);
  for (const note of plan.noteChanges) {
    const actions = note.changes.map(({ action, field, from, to, value }) =>
      action === 'map_type' ? `map type ${from} -> ${to}` : `add ${field}${value === undefined ? '' : `=${value}`}`);
    process.stdout.write(`${note.path}: ${actions.join('; ')}\n`);
  }
  for (const finding of plan.findings) {
    process.stdout.write(`${finding.path}: SKIP ${finding.code}\n`);
  }
  if (plan.config.changed) process.stdout.write(`${plan.config.path}: ${plan.config.before ? 'update' : 'create'} v2 config\n`);
  const count = plan.noteChanges.length + (plan.config.changed ? 1 : 0);
  const rawLayer = plan.findings.filter(({ code }) => code === 'RAW_LAYER').length;
  process.stdout.write(`Summary: ${count} file(s) changed; ${plan.noteChanges.length} note(s); ${plan.findings.length} skipped; RAW_LAYER ${rawLayer}.\n`);
}

function restoreFiles(root, files, writer) {
  for (const file of [...files].reverse()) {
    const target = safeTarget(root, file.path);
    if (file.before === null) rmSync(target, { force: true });
    else writer(target, file.before);
  }
}

export function migrateBrain(vault, { apply = false, writer = writeFileAtomic } = {}) {
  const root = resolve(vault);
  const plan = buildPlan(root);
  const total = plan.noteChanges.length + (plan.config.changed ? 1 : 0);
  if (!apply) {
    printPlan(plan, 'dry-run');
    return 0;
  }
  if (total === 0) {
    printPlan(plan, 'apply');
    process.stdout.write('No changes.\n');
    return 0;
  }
  if (gitStatus(root)) throw new Error('Refusing to apply migration: git worktree is dirty');

  const manifestFile = safeTarget(root, MANIFEST);
  // A later migration (notes added in v1 format after the first run) keeps the
  // previous rollback manifest under a dated name; an interrupted one blocks.
  let archived = null;
  if (existsSync(manifestFile)) {
    const previous = JSON.parse(decoder.decode(readFileSync(manifestFile)).replace(/^\uFEFF/, ''));
    if (previous.status !== 'complete') {
      throw new Error(`Refusing to replace incomplete rollback manifest ${MANIFEST}; run brain migrate --rollback first`);
    }
    const stamp = String(previous.created_at ?? 'unknown').replace(/[^0-9A-Za-z]/g, '');
    archived = join('_brain', `migration-2-${stamp}.json`);
    if (existsSync(safeTarget(root, archived))) throw new Error(`Refusing to replace archived rollback manifest ${archived}`);
    renameSync(manifestFile, safeTarget(root, archived));
  }
  const files = [
    ...plan.noteChanges.map(({ path, before, after }) => ({ path, before, after })),
    ...(plan.config.changed ? [plan.config] : []),
  ];
  for (const file of files) safeTarget(root, file.path);

  const manifest = {
    schema_version: 2,
    status: 'pending',
    created_at: new Date().toISOString(),
    files: files.map(({ path, before, after }) => ({
      path, before: encodedBuffer(before), after: encodedBuffer(after),
    })),
  };
  writer(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  const written = [];
  try {
    for (const file of files) {
      writer(safeTarget(root, file.path), file.after);
      written.push(file);
    }
    manifest.status = 'complete';
    writer(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  } catch (error) {
    try {
      restoreFiles(root, written, writer);
      rmSync(manifestFile, { force: true });
      if (archived) renameSync(safeTarget(root, archived), manifestFile);
    } catch (rollbackError) {
      throw new Error(`Migration failed (${error.message}); recovery failed: ${rollbackError.message}`);
    }
    throw new Error(`Migration failed and was rolled back: ${error.message}`);
  }
  printPlan(plan, 'apply');
  if (archived) process.stdout.write(`Previous rollback manifest archived as ${archived.replaceAll('\\', '/')}; rollback now undoes this run only.\n`);
  return 0;
}

function validateManifest(root, manifest) {
  if (manifest.schema_version !== 2 || !['pending', 'complete'].includes(manifest.status)
    || !Array.isArray(manifest.files)) {
    throw new Error('Migration rollback manifest is invalid');
  }
  const files = manifest.files.map((file) => {
    if (!file.path || typeof file.before !== 'string' && file.before !== null
      || typeof file.after !== 'string') throw new Error('Migration rollback manifest is invalid');
    return { path: file.path, target: safeTarget(root, file.path) };
  });
  return files;
}

export function rollbackMigration(vault, { force = false, writer = writeFileAtomic } = {}) {
  const root = resolve(vault);
  const manifestFile = safeTarget(root, MANIFEST);
  if (!existsSync(manifestFile)) throw new Error(`No migration rollback manifest at ${MANIFEST}`);
  if (!force && gitStatus(root)) throw new Error('Refusing rollback: git worktree is dirty (use --force)');
  const manifest = JSON.parse(decoder.decode(readFileSync(manifestFile)).replace(/^\uFEFF/, ''));
  const validated = validateManifest(root, manifest);
  if (!force) {
    for (let index = 0; index < validated.length; index += 1) {
      const file = validated[index];
      const entry = manifest.files[index];
      const actual = existsSync(file.target) ? readFileSync(file.target) : null;
      const expected = entry.after === null ? null : Buffer.from(entry.after, 'base64');
      if (!actual || !expected || !actual.equals(expected)) {
        throw new Error(`Refusing rollback: ${entry.path} changed after migration (use --force)`);
      }
    }
  }
  for (const { target, path } of validated.reverse()) {
    const entry = manifest.files.find((file) => file.path === path);
    if (entry.before === null) rmSync(target, { force: true });
    else writer(target, Buffer.from(entry.before, 'base64'));
  }
  rmSync(manifestFile);
  process.stdout.write(`Rolled back ${manifest.files.length} file(s).\n`);
  return 0;
}
