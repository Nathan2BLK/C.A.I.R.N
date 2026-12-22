import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { cairnAdapter, prepareSafeDirectory } from '../../brain-adapters/cairn/index.mjs';
import { okfAdapter } from '../../brain-adapters/okf/index.mjs';
import { loadConfig, updateConfig } from '../../core/config.mjs';
import { applyBrainsFolder, brainsFolderPlan, brainsFolderView, forgetBrainsFolder, savedBrainsFolder, skipRemovedBrain } from '../../core/hub/brains-folder.mjs';
import { cairnHome } from '../../core/install/state.mjs';
import { findVault, loadVaultConfig } from '../../core/brain/config.mjs';
import {
  BRAIN_ID_PATTERN, findBrain, loadBrains, registeredBrains, removeBrain, saveBrains, upsertBrain, withBrainsLock,
} from '../../core/brain/brains.mjs';
import { knownBrains } from '../../core/brain/route.mjs';
import { adoptPlan, applyAdopt } from '../../core/brain/adopt.mjs';
import { movedBrains, relinkBrain, relinkMovedBrains } from '../../core/brain/relocate.mjs';
import { vaultPlan, writeVaultConfig } from '../../core/hub/vault.mjs';
import { brainState, readCard } from '../../core/brain/cards.mjs';
import { adaptationSentence, describeForeignBrain, formatAdaptation, measureAdaptation, suggestedCard } from '../../core/brain/adaptation.mjs';
import { featureOffMessage, featureOn } from '../../core/features.mjs';
import { ADAPTED_ROLES, detectBrainFormat, FIELD_NAME, FOREIGN_NOTICE, foreignIsClosed, foreignProfile } from '../../core/brain/foreign.mjs';
import { cloneBrain, parseBrainRepo, updateBrainClone } from '../../core/brain/git-import.mjs';
import {
  classificationGate, resolveVault, safeNamespace, selectShareable,
} from './brain-exchange.mjs';
import { git as safeGit } from '../../core/security/git.mjs';
import { samePlace } from '../../core/security/real-path.mjs';
import { parseJson } from '../../core/fs/json.mjs';

function fail(message) {
  process.stderr.write(`${message}\n`);
  return 1;
}

function parseOptions(options, allowed) {
  const values = new Map();
  const flags = new Set();
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (!allowed.has(option)) throw new Error(`Unknown brain option: ${option}`);
    if (option === '--approve') {
      const next = options[++index];
      if (!next || next.startsWith('--')) throw new Error('--approve requires note ids or all');
      values.set(option, next);
    } else {
      const next = options[++index];
      if (!next || next.startsWith('--')) throw new Error(`${option} requires a value`);
      values.set(option, next);
    }
  }
  return { values, flags };
}

function option(vault, reference, { write = false } = {}) {
  if (existsSync(reference) || /[/\\]/.test(reference) || reference.startsWith('.')) {
    if (write) {
      const path = resolve(reference);
      const matching = loadBrains(vault).brains.filter((brain) => {
        if (!brain.path) return false;
        return samePath(path, brain.path);
      });
      if (matching.length === 0) throw new Error(`Brain path is not registered for write access: ${reference}`);
      if (matching.some((brain) => brain.access !== 'write')) {
        throw new Error(`Brain path ${reference} does not grant write access.`);
      }
      const brain = matching[0];
      return { reference, ...brain, path: resolve(brain.path) };
    }
    return { reference, id: reference, path: resolve(reference), kind: null, access: write ? 'write' : 'read' };
  }
  let brain;
  try {
    brain = findBrain(reference, vault);
  } catch (error) {
    if (!String(error.message).startsWith('Brain not registered:')) throw error;
    if (write) throw new Error(`Brain is not registered for write access: ${reference}`);
    return { reference, id: reference, path: resolve(reference), kind: null, access: write ? 'write' : 'read' };
  }
  if (brain.url) throw new Error(`Brain ${brain.id} is URL-backed and is not reachable in file-only bridge v0.`);
  if (write && brain.access !== 'write') throw new Error(`Brain ${brain.id} does not grant write access.`);
  if (brain.access !== 'read' && brain.access !== 'write') throw new Error(`Brain ${brain.id} does not grant read access.`);
  return { reference: brain.id, ...brain, path: resolve(brain.path) };
}

const samePath = (left, right) => samePlace(left, right);

function formatFor(target) {
  return existsSync(join(target, '_brain', 'config.json')) ? 'cairn' : 'okf';
}

function targetNotes(target) {
  if (!existsSync(target)) return [];
  const format = formatFor(target);
  return format === 'cairn' ? cairnAdapter.read(target) : okfAdapter.read(target);
}

function contentHash(note) {
  const value = {
    id: note.props.id,
    title: note.title,
    summary: note.props.summary,
    body: String(note.body).trim(),
    sources: (note.props.sources ?? []).map((source) =>
      typeof source === 'object' ? source.resource : source).filter(Boolean),
  };
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function noteHash(note) {
  return createHash('sha256').update(JSON.stringify({ path: note.path, props: note.props, body: note.body }))
    .digest('hex');
}

function proposalDiff(note, existing) {
  const target = existing.find((candidate) => candidate.props.id === note.props.id);
  if (!target) return { status: 'new', targetPath: null };
  return {
    status: contentHash(target) === contentHash(note) ? 'unchanged' : 'changed',
    targetPath: target.path,
  };
}

function reasonFor(note) {
  return `classification ${note.props.classification}; privacy ${note.props.privacy}; passes the share gate`;
}

function timestampName(now = new Date()) {
  return now.toISOString().replaceAll(':', '').replace(/\.\d{3}Z$/, 'Z');
}

function proposalFile(vault, value) {
  const directory = join(vault, '_brain', 'proposals');
  mkdirSync(directory, { recursive: true });
  const file = join(directory, `${timestampName()}.json`);
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
  return file;
}

function runSharePropose(options) {
  let parsed;
  try {
    parsed = parseOptions(options, new Set(['--to', '--vault', '--namespace', '--min-classification']));
  } catch (error) { return fail(error.message); }
  const to = parsed.values.get('--to');
  if (!to) return fail('brain share propose requires --to <dir-or-brain-id>');
  const audience = parsed.values.get('--min-classification') ?? 'internal';
  if (!['public', 'internal'].includes(audience)) return fail('--min-classification must be public or internal');
  try {
    const source = resolveVault(parsed.values.get('--vault'));
    const target = option(source, to);
    const notes = cairnAdapter.read(source);
    const selection = selectShareable(notes, audience);
    if (selection.excluded.secret) return fail('Share proposal refused: secret-like content was found in a shareable note.');
    const existing = targetNotes(target.path);
    const config = loadVaultConfig(source);
    const namespace = safeNamespace(parsed.values.get('--namespace') ?? `cairn-${config.vault_id}`).at(0);
    const value = {
      schemaVersion: 1,
      command: 'share-proposal',
      createdAt: new Date().toISOString(),
      source: { path: resolve(source), vaultId: config.vault_id },
      target: {
        reference: target.reference,
        path: target.path,
        kind: target.kind,
        format: formatFor(target.path),
      },
      audience,
      namespace,
      notes: selection.included.map((note) => ({
        id: String(note.props.id ?? note.path),
        sourcePath: note.path,
        hash: noteHash(note),
        contentHash: contentHash(note),
        reason: reasonFor(note),
        diff: proposalDiff(note, existing),
      })),
    };
    const file = proposalFile(source, value);
    process.stdout.write(`Proposal: ${file}\n`);
    process.stdout.write(`Shareable notes: ${value.notes.length}\n`);
    for (const note of value.notes) process.stdout.write(`  ${note.id}: ${note.diff.status}\n`);
    return 0;
  } catch (error) { return fail(`Cannot propose brain share: ${error.message}`); }
}

function proposalFrom(value) {
  const file = resolve(value);
  if (!existsSync(file)) throw new Error(`Proposal not found: ${file}`);
  let proposal;
  try {
    proposal = parseJson(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read proposal ${file}: ${error.message}`);
  }
  if (proposal?.schemaVersion !== 1 || proposal.command !== 'share-proposal'
      || !Array.isArray(proposal.notes) || !proposal.target?.path || !proposal.source?.path) {
    throw new Error('Invalid or unsupported share proposal.');
  }
  return proposal;
}

function selectedIds(raw, proposal) {
  if (!raw) throw new Error('brain share apply requires --approve <ids|all>');
  const available = new Set(proposal.notes.map((note) => note.id));
  if (raw === 'all') {
    if (available.size === 0) throw new Error('Proposal contains no shareable notes to approve.');
    return available;
  }
  const ids = new Set(raw.split(',').map((id) => id.trim()).filter(Boolean));
  for (const id of ids) if (!available.has(id)) throw new Error(`Note is not in proposal: ${id}`);
  if (ids.size === 0) throw new Error('--approve must name at least one proposal note');
  return ids;
}

function assertSourceCurrent(source, proposal) {
  if (resolve(source) !== resolve(proposal.source.path)) throw new Error('Proposal belongs to a different source brain.');
  const notes = new Map(cairnAdapter.read(source).map((note) => [String(note.props.id ?? note.path), note]));
  return (entry) => {
    const note = notes.get(entry.id);
    if (!note) throw new Error(`Approved note is no longer present: ${entry.id}`);
    if (noteHash(note) !== entry.hash) throw new Error(`Approved note changed after proposal: ${entry.id}`);
    if (classificationGate(note, proposal.audience) !== 'included') {
      throw new Error(`Approved note no longer passes the share gate: ${entry.id}`);
    }
    return note;
  };
}

function assertTargetClean(target) {
  if (!existsSync(target)) return;
  const gitEnvC = { LC_ALL: 'C', LANG: 'C' };
  let inside;
  try {
    inside = String(safeGit(target, ['rev-parse', '--is-inside-work-tree'], { env: gitEnvC })).trim();
  } catch (error) {
    if (error.code === 'unsafe-git-config') throw error;
    if (error.code === 'ENOENT') throw new Error(`Cannot determine whether target git tree is clean: ${error.message}`);
    if (/not a git repository/i.test(String(error.stderr ?? ''))) return;
    throw new Error('Cannot determine whether target is a git repository.');
  }
  if (inside !== 'true') throw new Error('Cannot determine whether target git tree is clean.');
  let status;
  try {
    status = String(safeGit(target, ['status', '--porcelain'], { env: gitEnvC }));
  } catch (error) {
    if (error.code === 'unsafe-git-config') throw error;
    throw new Error('Cannot determine whether target git tree is clean.');
  }
  if (status.trim()) throw new Error('Target git tree is dirty; apply was refused.');
}

function cairnOutput(note, namespace) {
  const stem = String(note.props.id ?? note.title).replace(/[^A-Za-z0-9._-]/g, '-');
  return {
    ...note,
    path: ['Knowledge', namespace, `${stem}.md`].join('/'),
    props: { ...note.props, visibility: 'team' },
  };
}

function applyOkf(notes, target, namespace, beforeCopy, afterCopy) {
  const destination = join(target, namespace);
  const temporary = mkdtempSync(join(tmpdir(), 'cairn-pod-bridge-'));
  try {
    const output = okfAdapter.write(notes, temporary);
    for (const [index, relativePath] of output.written.entries()) {
      prepareSafeDirectory(target, join(namespace, dirname(relativePath)));
      beforeCopy(notes[index]);
      copyFileSync(join(temporary, relativePath), join(destination, relativePath), constants.COPYFILE_EXCL);
      afterCopy(notes[index]);
    }
    const oldIndex = join(destination, 'index.md');
    if (!existsSync(oldIndex)) copyFileSync(join(temporary, 'index.md'), oldIndex, constants.COPYFILE_EXCL);
    return output.written.map((path) => join(namespace, path).replaceAll('\\', '/'));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function runShareApply(options) {
  const proposalReference = options.shift();
  if (!proposalReference) return fail('brain share apply requires <proposal>');
  let parsed;
  try {
    parsed = parseOptions(options, new Set(['--approve', '--vault']));
  } catch (error) { return fail(error.message); }
  try {
    const source = resolveVault(parsed.values.get('--vault'));
    const proposal = proposalFrom(proposalReference);
    const approved = selectedIds(parsed.values.get('--approve'), proposal);
    const target = option(source, proposal.target.reference, { write: true });
    if (!samePath(target.path, proposal.target.path)) {
      throw new Error('The proposal target has changed in the brains registry.');
    }
    assertTargetClean(target.path);
    const current = assertSourceCurrent(source, proposal);
    const notes = proposal.notes.filter((entry) => approved.has(entry.id)).map(current);
    const namespace = safeNamespace(proposal.namespace).at(0);
    const existing = targetNotes(target.path);
    for (const entry of proposal.notes.filter((candidate) => approved.has(candidate.id))) {
      const note = notes.find((candidate) => String(candidate.props.id ?? candidate.path) === entry.id);
      const diff = proposalDiff(note, existing);
      if (diff.status !== 'new' && diff.status !== 'unchanged') {
        throw new Error(`Target note differs and will not be overwritten: ${entry.id}`);
      }
    }
    const newNotes = notes.filter((note) => !existing.some((candidate) =>
      candidate.props.id === note.props.id));
    const config = loadVaultConfig(source);
    mkdirSync(join(source, '_brain'), { recursive: true });
    const log = (note, status) => {
      appendFileSync(join(source, '_brain', 'share-log.jsonl'), `${JSON.stringify({
        who: config.owner ?? process.env.USERNAME ?? process.env.USER ?? 'unknown',
        when: new Date().toISOString(),
        noteId: String(note.props.id ?? note.path),
        hash: noteHash(note),
        target: target.path,
        status,
      })}\n`, 'utf8');
    };
    let written = [];
    if (formatFor(target.path) === 'cairn') {
      prepareSafeDirectory(target.path, `Knowledge/${namespace}`);
      for (const note of newNotes) {
        log(note, 'pending');
        const result = cairnAdapter.write([cairnOutput(note, namespace)], target.path);
        written.push(...result.written);
        log(note, 'done');
      }
    } else {
      prepareSafeDirectory(target.path, namespace);
      written = applyOkf(
        newNotes,
        target.path,
        namespace,
        (note) => log(note, 'pending'),
        (note) => log(note, 'done'),
      );
    }
    process.stdout.write(`Approved: ${approved.size}\n`);
    process.stdout.write(`Written: ${written.length}\n`);
    process.stdout.write(`Unchanged: ${notes.length - newNotes.length}\n`);
    return 0;
  } catch (error) { return fail(`Cannot apply brain share: ${error.message}`); }
}

// Best-effort active-brain id for display; a user config that cannot be read should not break listing.
function activeBrainId() {
  try {
    return loadConfig().activeBrain;
  } catch {
    return null;
  }
}

// `brains folder`: the folder that holds every brain. Alone it shows the saved one; with a path it previews,
// and writes only with --apply.
async function runBrainsFolder(args) {
  const options = { path: null, main: null, apply: false, json: false, forget: false };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--apply') options.apply = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--forget') options.forget = true;
    else if (arg === '--main' && args[index + 1]) { options.main = args[index + 1]; index += 1; }
    else if (!arg.startsWith('--') && options.path === null) options.path = arg;
    else throw new Error('Usage: cairn brain brains folder [<path>] [--main <subfolder>] [--apply] [--forget] [--json]');
  }
  const vault = findVault();
  const out = (value) => process.stdout.write(`${value}\n`);
  if (options.forget) {
    forgetBrainsFolder();
    out('Brains folder forgotten. The brains already connected stay connected.');
    return 0;
  }
  const saved = savedBrainsFolder();
  if (options.path === null && !saved) {
    out('No brains folder yet. Give the folder that holds your brains: cairn brain brains folder <path> --apply');
    return 0;
  }
  const plan = brainsFolderPlan({ path: options.path === null ? saved.path : resolve(options.path), ...(options.main ? { main: options.main } : {}) }, { vault, home: cairnHome(), keepSkipped: options.path === null });
  const result = options.apply ? await applyBrainsFolder(plan, { home: cairnHome(), keepSkipped: options.path === null }) : null;
  if (options.json) {
    out(JSON.stringify({ schema: 'cairn.brains-folder/1', applied: options.apply, plan: brainsFolderView(plan), ...(result ? { result } : {}) }, null, 2));
    return result?.failed.length ? 1 : 0;
  }
  const word = { main: 'main brain', connected: 'already connected', new: options.apply ? 'connected' : 'to connect', moved: options.apply ? 'found again' : 'moved here, to find again', skipped: 'left off the list', refused: 'left out' };
  out(`Brains in ${plan.path}:`);
  for (const item of plan.found) {
    const failure = result?.failed.find(({ id }) => id === item.id);
    out(`  ${item.name.padEnd(24)} ${failure ? `not connected: ${failure.reason}` : `${item.name === plan.main ? 'main brain' : word[item.state]}${item.reason ? ` (${item.reason})` : ''}`}`);
  }
  if (plan.others.length) out(`Not brains, left alone: ${plan.others.join(', ')}`);
  if (!options.apply) out(plan.unchanged ? 'Nothing to change.' : `Nothing written. To do it: ${plan.command}`);
  return result?.failed.length ? 1 : 0;
}

function missingMainVault() {
  try {
    const configured = loadConfig().vault;
    return typeof configured === 'string' && configured.trim() && !existsSync(configured) ? configured : null;
  } catch {
    return null;
  }
}

/**
 * `cairn brain brains main <id|folder> [--apply] [--json]`: make a registered brain (or a folder) the main vault.
 * The list of brains goes with it (carryPlan), the old main vault stays in the list, nothing is deleted.
 */
function runBrainsMain(rest, current) {
  const apply = rest.includes('--apply');
  const json = rest.includes('--json');
  const target = rest.find((arg) => !arg.startsWith('--'));
  if (!target || rest.filter((arg) => !arg.startsWith('--')).length > 1 || rest.some((arg) => arg.startsWith('--') && !['--apply', '--json'].includes(arg))) {
    throw new Error('Usage: cairn brain brains main <id|folder> [--apply] [--json]');
  }
  let path = null;
  if (current && BRAIN_ID_PATTERN.test(target) && !existsSync(resolve(target))) {
    const found = knownBrains(current).find((brain) => brain.id === target);
    if (!found) throw new Error(`No brain named ${target}. See cairn brain brains list.`);
    if (found.own) throw new Error(`${target} is already the main vault.`);
    if (found.url || found.managed || found.format === 'foreign') throw new Error(`${target} cannot be the main vault: ${found.url ? 'it has no folder here' : found.managed ? 'Cairn keeps it as a read-only clone' : 'it is not in Cairn\'s format (connect it as a foreign brain, or adopt it first)'}.`);
    if (!found.state?.reachable) throw new Error(`${target} is not on this computer (${found.state?.reason ?? found.state?.state}).`);
    path = found.path;
  } else {
    path = resolve(target);
  }
  const home = cairnHome();
  let plan;
  try { plan = vaultPlan(path, { home }); } catch (error) { throw new Error(error.message); }
  if (json && !apply) {
    process.stdout.write(`${JSON.stringify({ preview: true, ...plan }, null, 2)}\n`);
    return 0;
  }
  const lines = [`Main vault: ${plan.before ?? '(none)'} -> ${plan.path}`, ...plan.notes.map((note) => `  - ${note}`)];
  if (!apply) {
    process.stdout.write(`${[...lines, 'Nothing written. To do it, add --apply.'].join('\n')}\n`);
    return 0;
  }
  const result = writeVaultConfig(plan.path, { home });
  if (json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else process.stdout.write(`${[...lines, `Done: ${result.configFile} now names ${plan.path}.`].join('\n')}\n`);
  return 0;
}

/**
 * `cairn brain brains relink [<id>] [--path <folder>] [--apply] [--json]`: a brain whose folder moved.
 * Without --path, lists where each missing brain may be (and links it with --apply when one strong match).
 */
function runBrainsRelink(rest, vault) {
  if (!vault) throw new Error('No vault found. Set CAIRN_BRAIN or run inside a v2 vault.');
  const apply = rest.includes('--apply');
  const json = rest.includes('--json');
  const pathIndex = rest.indexOf('--path');
  const path = pathIndex >= 0 ? rest[pathIndex + 1] : null;
  if (pathIndex >= 0 && (!path || path.startsWith('--'))) throw new Error('--path requires the new folder');
  const id = rest.find((arg, index) => !arg.startsWith('--') && index !== pathIndex + 1) ?? null;
  const roots = [savedBrainsFolder({ home: cairnHome() })?.path].filter(Boolean);
  if (path) {
    if (!id) throw new Error('Usage: cairn brain brains relink <id> --path <folder> [--apply]');
    if (!apply) { process.stdout.write(`Would link ${id} to ${resolve(path)}. Add --apply to do it.\n`); return 0; }
    const result = relinkBrain(vault, id, path);
    process.stdout.write(json ? `${JSON.stringify(result, null, 2)}\n` : `${id}: ${result.from} -> ${result.to}\n`);
    return 0;
  }
  const moved = movedBrains(vault, { roots }).filter((entry) => !id || entry.id === id);
  if (apply) {
    const result = relinkMovedBrains(vault, { roots });
    if (json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    else {
      for (const r of result.relinked) process.stdout.write(`${r.id}: found again at ${r.to}\n`);
      for (const o of result.offered) process.stdout.write(`${o.id}: not linked on its own; maybe ${o.candidates.map((c) => `${c.path} (${c.match})`).join(', ')}. Use --path to choose.\n`);
      if (!result.relinked.length && !result.offered.length) process.stdout.write('No moved brain found.\n');
    }
    return 0;
  }
  if (json) { process.stdout.write(`${JSON.stringify({ moved }, null, 2)}\n`); return 0; }
  if (!moved.length) { process.stdout.write('Every registered brain is where Cairn expects it.\n'); return 0; }
  for (const entry of moved) {
    process.stdout.write(`${entry.id}: missing (${entry.from})\n`);
    for (const c of entry.candidates) process.stdout.write(`  maybe ${c.path} (${c.match}${c.strong ? '' : ', check it'})\n`);
    if (!entry.candidates.length) process.stdout.write('  not found nearby: cairn brain brains relink ' + entry.id + ' --path <folder> --apply\n');
  }
  return 0;
}

/**
 * `cairn brain brains adopt <id|folder> [--privacy-ceiling green|orange|red] [--classification ...] [--apply] [--json]`:
 * make a brain that does not follow Cairn's format a Cairn brain in place (core/brain/adopt.mjs). Two files
 * are written into its _brain folder; no note changes. A registered foreign brain becomes a Cairn brain.
 */
function runBrainsAdopt(rest, vault) {
  const values = new Map();
  const positionals = [];
  let apply = false;
  let json = false;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (arg === '--apply') apply = true;
    else if (arg === '--json') json = true;
    else if (arg === '--privacy-ceiling' || arg === '--classification') {
      const value = rest[++index];
      if (!value || value.startsWith('--')) throw new Error(`${arg} requires a value`);
      values.set(arg, value);
    } else if (arg.startsWith('--')) throw new Error(`Unknown option: ${arg}`);
    else positionals.push(arg);
  }
  const parsed = { values };
  const target = positionals.length === 1 ? positionals[0] : null;
  if (!target) throw new Error('Usage: cairn brain brains adopt <id|folder> [--privacy-ceiling green|orange|red] [--classification public|internal|confidential|restricted] [--apply] [--json]');
  let entry = null;
  if (vault && BRAIN_ID_PATTERN.test(target) && !existsSync(resolve(target))) {
    entry = loadBrains(vault).brains.find((brain) => brain.id === target) ?? null;
    if (!entry) throw new Error(`No brain named ${target}. See cairn brain brains list.`);
    if (entry.managed || entry.url) throw new Error(`${target} is ${entry.managed ? 'a read-only clone Cairn keeps in step with its repository: adopt it in its own repository' : 'URL-backed'}.`);
  }
  const path = entry ? entry.path : resolve(target);
  let owner = 'unknown';
  try { owner = vault ? loadVaultConfig(vault).owner : owner; } catch { owner = 'unknown'; }
  const plan = adoptPlan(path, {
    id: entry?.id ?? null, owner,
    privacy: parsed.values.get('--privacy-ceiling') ?? entry?.privacyCeiling ?? null,
    classification: parsed.values.get('--classification') ?? entry?.classification ?? null,
    adaptation: entry?.adaptation ?? null,
  });
  if (!apply) {
    if (json) process.stdout.write(`${JSON.stringify({ preview: true, ...plan }, null, 2)}\n`);
    else process.stdout.write(`${[`Adopt ${path} as a Cairn brain (vault_id ${plan.config.vault_id}):`, ...plan.writes.map((w) => `  writes ${w}`), ...plan.notes.map((n) => `  - ${n}`), 'Nothing written. To do it, add --apply.'].join('\n')}\n`);
    return 0;
  }
  const result = applyAdopt(plan);
  if (entry) {
    const { format: _format, adaptation: _adaptation, ...rest2 } = entry;
    upsertBrain({ ...rest2, privacyCeiling: plan.legacy.privacy, classification: plan.legacy.classification, card: result.card }, vault);
  }
  if (json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else process.stdout.write(`Adopted ${path} (vault_id ${result.vaultId}). ${entry ? `${entry.id} is now a Cairn brain${entry.access === 'read' ? ' (still read-only: cairn brain brains add ' + entry.id + ' --access write to let agents write)' : ''}.` : 'Register it with cairn brain brains add <id> --path <folder>.'}\n`);
  return 0;
}

// `cairn brain adaptation <id | folder>`: how Cairn reads a brain that does not follow its format. Measured from
// the folder, without a model. A folder is only previewed; a registered brain can keep the result (--write) and
// the owner's own choices (--map title=titre, or --map title= to go back to the measure). Never writes in the brain.
function runBrainsAdaptation(rest, vault) {
  if (!featureOn('brain-adaptation')) throw new Error(featureOffMessage('brain-adaptation'));
  const usage = `Usage: cairn brain adaptation <id | folder> [--map <${ADAPTED_ROLES.join('|')}>=<field>]... [--write] [--json]`;
  const map = {};
  let target = null;
  let write = false;
  let json = false;
  for (let index = 0; index < rest.length; index += 1) {
    const option = rest[index];
    if (option === '--write') write = true;
    else if (option === '--json') json = true;
    else if (option === '--map') {
      const [, role, field] = /^([a-z]+)=(.*)$/s.exec(rest[index += 1] ?? '') ?? [];
      if (!ADAPTED_ROLES.includes(role)) throw new Error(usage);
      if (field && (!FIELD_NAME.test(field) || ['privacy', 'classification'].includes(field))) throw new Error(`${JSON.stringify(field.slice(0, 64))} cannot be used: name one front matter field, not a privacy label.`);
      map[role] = field || null;
    } else if (option.startsWith('--') || target) throw new Error(usage);
    else target = option;
  }
  if (!target) throw new Error(usage);
  const entry = vault && BRAIN_ID_PATTERN.test(target) ? loadBrains(vault).brains.find((brain) => brain.id === target) ?? null : null;
  if (entry && entry.format !== 'foreign') throw new Error(`${target} follows Cairn's format: it needs no adaptation.`);
  if (entry && !brainState(entry).reachable) throw new Error(`Brain ${target} cannot be read: ${brainState(entry).reason}.`);
  if (!entry && !existsSync(resolve(target))) throw new Error(`No brain or folder named ${target}.`);
  if (!entry && write) throw new Error('Only a registered brain keeps its adaptation. Add the folder first: cairn brain add <id> --path <folder>');
  const card = measureAdaptation(entry ? entry.path : target, { stored: entry?.adaptation ?? null, map });
  const changed = Boolean(entry) && JSON.stringify(entry.adaptation ?? null) !== JSON.stringify(card.stored);
  let cardKept = false;
  if (write && changed) {
    withBrainsLock(vault, () => {
      const registry = loadBrains(vault);
      const current = registry.brains.find((brain) => brain.id === entry.id);
      if (!current) throw new Error(`Brain ${entry.id} was removed meanwhile: nothing written.`);
      // The card is suggested again with the new fields only when nobody edited it: an owner's words are kept.
      const untouched = !current.card || JSON.stringify(current.card) === JSON.stringify(suggestedCard(current));
      current.adaptation = card.stored;
      if (untouched) current.card = suggestedCard(current);
      else cardKept = true;
      saveBrains(registry, vault);
    });
  }
  const { stored: _stored, ...shown } = card;
  if (json) process.stdout.write(`${JSON.stringify({ ...shown, brain: entry?.id ?? null, inUse: Boolean(entry) && (write || !changed), written: write && changed }, null, 2)}\n`);
  else process.stdout.write(`${[...formatAdaptation(card, { id: entry?.id ?? null, changed: changed && !write }), ...(write ? ['', changed ? `Saved in your list of brains. Nothing was written into the brain itself.${cardKept ? ' Its card was kept as it is.' : ''}` : 'Already in use.'] : [])].join('\n')}\n`);
  return 0;
}

function runBrains(options) {
  const [command, ...rest] = options;
  if (command === 'folder') return runBrainsFolder(rest).catch((error) => fail(error.message));
  try {
    const vault = findVault();
    // The main vault the config names, when it is not on this computer: its brains come from this computer's copy.
    const missing = vault ? null : missingMainVault();
    if (command === 'main') return runBrainsMain(rest, vault ?? missing);
    if (command === 'relink') return runBrainsRelink(rest, vault);
    if (command === 'adopt') return runBrainsAdopt(rest, vault);
    if (command === 'adaptation') return runBrainsAdaptation(rest, vault);
    if (command === 'list') {
      if (rest.length) throw new Error(`brain brains list does not accept options (got ${rest.join(' ')}).`);
      const active = activeBrainId();
      let listed;
      if (missing) {
        const known = registeredBrains(missing);
        process.stderr.write(`Your main vault is not on this computer now (${missing}). ${known.source === 'copy' ? `These brains come from this computer's copy of the list${known.savedAt ? ` (saved ${known.savedAt.slice(0, 10)})` : ''}.` : 'No copy of the list of brains is kept on this computer.'} Reconnect it, or make another brain the main vault: cairn brain brains main <id> --apply\n`);
        listed = known.brains;
      } else listed = loadBrains(vault).brains;
      for (const brain of listed) {
        const location = brain.path ?? brain.url;
        const reachable = brain.url
          ? 'offline unsupported'
          : existsSync(brain.path) ? (brainState(brain).state === 'locked' ? 'locked' : 'local') : 'missing';
        // Card fields are shown only when set, so a registry without them prints as it always did.
        const extra = [
          brain.format === 'foreign' ? 'foreign: not Cairn-native, limited support' : null,
          brain.location && brain.location !== 'local' ? brain.location : null,
          brain.encryption && brain.encryption !== 'none' ? brain.encryption : null,
          brain.policy && brain.policy !== 'auto' ? `policy ${brain.policy}` : null,
          brain.privacyCeiling ? `up to ${brain.privacyCeiling}` : null,
        ].filter(Boolean);
        process.stdout.write(`${brain.id} [${brain.kind}, ${brain.access}] ${location} (${reachable})${extra.length ? ` {${extra.join(', ')}}` : ''}${brain.id === active ? ' [active]' : ''}\n`);
      }
      return 0;
    }
    if (command === 'add') {
      const id = rest.shift();
      if (!id) throw new Error('Usage: cairn brain brains add <id> (--path <dir> | --git <https-url> [--ref <tag|branch|commit>]) [--kind own|team|pod|provider] [--access read|write] [--format cairn|foreign] [--classification public|internal|confidential|restricted] [--location local|git|encrypted-git|remote] [--encryption none|git-crypt|sops|age|other] [--private-notes auto|local|block] [--policy auto|confirm|explicit] [--privacy-ceiling green|orange|red] [--repo <address>]');
      const parsed = parseOptions(rest, new Set(['--kind', '--path', '--url', '--git', '--ref', '--access', '--format', '--classification', '--location', '--encryption', '--private-notes', '--policy', '--privacy-ceiling', '--repo']));
      // Adding an id that exists updates it: what is not given again keeps its value.
      const previous = loadBrains(vault).brains.find((brain) => brain.id === id) ?? {};
      const given = (option, key) => (parsed.values.has(option) ? { [key]: parsed.values.get(option) } : {});
      let cloned = null;
      if (parsed.values.has('--git')) {
        if (parsed.values.has('--path') || parsed.values.has('--url') || parsed.values.has('--repo')) throw new Error('Use --git alone: Cairn clones the repository into its home and records it as the brain\'s repo.');
        if (previous.id) throw new Error(`A brain named ${id} is already registered. Update its clone with \`cairn brain brains update ${id}\`, or remove it first.`);
        const url = parseBrainRepo(parsed.values.get('--git'));
        const ref = parsed.values.get('--ref');
        process.stderr.write(`Cloning ${url}${ref ? ` at ${ref}` : ''} (read-only; git signs in, Cairn never stores a password)...\n`);
        cloned = { ...cloneBrain({ id, url, ref }), url, ref };
      } else if (parsed.values.has('--ref')) throw new Error('--ref applies to --git.');
      const place = cloned ? { path: cloned.path }
        : parsed.values.has('--path') || parsed.values.has('--url')
          ? { ...given('--path', 'path'), ...given('--url', 'url') }
          : { ...(previous.path ? { path: previous.path } : {}), ...(previous.url ? { url: previous.url } : {}) };
      const { path: _path, url: _url, ...kept } = previous;
      // A new folder that does not follow Cairn's format is registered as foreign (read-only) unless
      // --format says otherwise; an existing registration keeps its format.
      let detected = null;
      if (!parsed.values.has('--format') && !previous.format && !previous.id && place.path && existsSync(place.path)) {
        detected = detectBrainFormat(place.path);
      }
      const format = parsed.values.get('--format') ?? previous.format ?? (detected?.format === 'foreign' ? 'foreign' : undefined);
      const entry = {
        ...kept,
        id,
        kind: parsed.values.get('--kind') ?? previous.kind ?? (cloned || format === 'foreign' ? 'team' : undefined),
        access: parsed.values.get('--access') ?? previous.access ?? (cloned || format === 'foreign' ? 'read' : undefined),
        ...place,
        ...(cloned ? { location: 'git', repo: cloned.url, managed: true, commit: cloned.commit, ...(cloned.ref ? { ref: cloned.ref } : {}) } : {}),
        ...(format && format !== 'cairn' ? { format } : {}),
        ...given('--classification', 'classification'),
        ...given('--location', 'location'),
        ...given('--encryption', 'encryption'),
        ...given('--private-notes', 'privateNotes'),
        ...given('--policy', 'policy'),
        ...given('--privacy-ceiling', 'privacyCeiling'),
        ...given('--repo', 'repo'),
      };
      if (format === 'cairn') { delete entry.format; delete entry.adaptation; }
      if (!entry.kind || !entry.access) throw new Error('Brain needs --kind and --access.');
      // Keep a copy of the brain's own card, so routing still knows it when it is offline. A foreign brain
      // has none: Cairn suggests one from its pages and keeps it in the registry only, never in the brain.
      let adaptation = null;
      if (entry.path && existsSync(entry.path)) {
        if (entry.format === 'foreign') {
          adaptation = describeForeignBrain(entry, { adapt: featureOn('brain-adaptation'), keepCard: true });
        } else {
          const { card } = readCard(entry.path);
          if (card) entry.card = card;
        }
      }
      let result;
      try {
        result = upsertBrain(entry, vault);
      } catch (error) {
        if (cloned) rmSync(cloned.path, { recursive: true, force: true });
        throw error;
      }
      process.stdout.write(`Registered ${result.brain.id} in ${result.file}\n`);
      if (cloned) process.stdout.write(`Cloned into ${cloned.path} at ${cloned.commit.slice(0, 12)}${cloned.ref ? ` (${cloned.ref})` : ''}. Update it with \`cairn brain brains update ${id}\`.\n`);
      if (result.brain.format === 'foreign') {
        process.stdout.write(`${id} is a foreign brain. ${FOREIGN_NOTICE}${detected ? ` Detected because ${detected.reason}.` : ''}\n`);
        if (adaptation) process.stdout.write(`${adaptationSentence(adaptation)} Details: cairn brain adaptation ${id}\n`);
        const profile = foreignProfile(result.brain);
        if (foreignIsClosed(profile)) {
          process.stdout.write(`Its pages carry no privacy labels, so they count as ${profile.privacy} and ${profile.classification} (fail closed): no agent reads them yet. When you know what it holds, declare it, for example \`cairn brain brains add ${id} --privacy-ceiling orange --classification internal\`.\n`);
        }
      }
      return 0;
    }
    if (command === 'update') {
      const [id, ...more] = rest;
      if (!id) throw new Error('Usage: cairn brain brains update <id> [--ref <tag|branch|commit>]');
      const parsed = parseOptions(more, new Set(['--ref']));
      const brain = findBrain(id, vault);
      const { commit, previous, changed, ref } = updateBrainClone({ brain, ref: parsed.values.get('--ref') });
      const updated = { ...brain, commit, ...(ref ? { ref } : {}) };
      if (updated.format === 'foreign') describeForeignBrain(updated, { adapt: featureOn('brain-adaptation') });
      else {
        const { card } = readCard(updated.path);
        if (card) updated.card = card;
      }
      upsertBrain(updated, vault);
      process.stdout.write(changed ? `Updated ${id}: ${previous.slice(0, 12)} -> ${commit.slice(0, 12)}${ref ? ` (${ref})` : ''}.\n` : `${id} is already at ${commit.slice(0, 12)}${ref ? ` (${ref})` : ''}.\n`);
      return 0;
    }
    if (command === 'remove') {
      if (rest.length !== 1) throw new Error('Usage: cairn brain brains remove <id>');
      const listed = loadBrains(vault).brains.find((brain) => brain.id === rest[0]);
      if (listed?.kind === 'pack') throw new Error(`${rest[0]} comes with the pack ${listed.pack}: it leaves with the pack (cairn pack remove ${listed.pack}). To keep it closed, set its policy to explicit.`);
      const managed = listed?.managed ? listed : null;
      process.stdout.write(`Removed ${rest[0]} from ${removeBrain(rest[0], vault)}\n`);
      if (listed?.path) skipRemovedBrain(listed.path);
      if (managed) process.stdout.write(`Its clone stays in ${managed.path}; delete that folder yourself if you no longer need it.\n`);
      return 0;
    }
    throw new Error(`Unknown brain brains command: ${command ?? ''}`);
  } catch (error) { return fail(error.message); }
}

function runUse(options) {
  if (options.length !== 1) throw new Error('Usage: cairn brain use <id|own>');
  const [id] = options;
  const vault = findVault();
  if (id !== 'own') {
    const brain = findBrain(id, vault);
    if (brain.url) throw new Error(`Brain ${id} is URL-backed and is not supported for use (file-only, local brains only).`);
  }
  updateConfig((config) => ({ ...config, activeBrain: id === 'own' ? null : id }));
  process.stdout.write(id === 'own' ? 'Active brain reset to own vault.\n' : `Active brain set to ${id}.\n`);
  return 0;
}

export function reachableBrain(vault, id) {
  return option(vault, id);
}

export function runBrainBridge(command, options = []) {
  if (command === 'brains') return runBrains(options);
  if (command === 'use') {
    try {
      return runUse(options);
    } catch (error) { return fail(error.message); }
  }
  if (command === 'share') {
    const [action, ...rest] = options;
    if (action === 'propose') return runSharePropose(rest);
    if (action === 'apply') return runShareApply(rest);
    return fail(`Unknown brain share command: ${action ?? ''}`);
  }
  return fail(`Unknown brain bridge command: ${command}`);
}

export { loadBrains, saveBrains };
