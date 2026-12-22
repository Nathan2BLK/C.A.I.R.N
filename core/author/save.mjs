// Writes a checked draft where it belongs, then makes Cairn use it:
// - personal (skills, rules): the personal pack in the Cairn home; the next install renders it.
// - a pack (agents, modes, skills, rules): a pack folder, by default one of the user's packs in the
//   workshop (<Cairn home>/workshop/<id>, made on first use). Saving publishes it: the folder is
//   validated against the pack contract, added (or updated) and pinned like any external pack, and
//   enabled. What loads is always what was checked; the workshop copy stays the one you edit.
// Nothing is written while a check error remains. `dryRun` returns the same plan without writing.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { retrySync, writeFileAtomic } from '../fs/atomic.mjs';
import { addPack, currentLock, updatePack } from '../pack-source/add.mjs';
import { scaffoldPack } from '../pack-source/scaffold.mjs';
import { validatePack } from '../pack-source/validate.mjs';
import { MODES_SCHEMA } from '../agents/modes.mjs';
import { packArtifacts, packSelection, readPackFolder, setPackEnabled, withPacksHome } from '../packs.mjs';
import { PERSONAL_PACK, personalRoot } from '../personal/pack.mjs';
import { canonicalName } from '../spec/protected.mjs';
import { packIdProblem } from '../spec/ids.mjs';
import { KEBAB } from '../lint/definitions.mjs';
import { cairnHome } from '../install/state.mjs';
import { authorContext, workshopPacks, workshopRoot } from './context.mjs';
import { checkDraft } from './check.mjs';
import { agentDraft, agentEntry, modeEntry, ruleLine, skillDraft, skillText } from './build.mjs';
import { parseJson } from '../fs/json.mjs';
import { CARD_FILE, cardDraft, declaredCard } from './pack-card.mjs';
import { templateDraft, templateFiles, TEMPLATES_DIR } from './brain-template.mjs';
import { TEMPLATE_ID_PATTERN } from '../brain/templates/manifest.mjs';

export class AuthorError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AuthorError';
    this.code = code;
    Object.assign(this, details);
  }
}

const readText = (path) => readFileSync(path, 'utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n');
const readJson = (path) => parseJson(readText(path));
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const inside = (root, path) => {
  const rel = relative(resolve(root), resolve(path));
  return rel !== '' && !rel.startsWith('..') && !rel.split(sep).includes('..');
};

/**
 * Where a draft goes, resolved to a folder. `target`: { kind: 'personal' } | { kind: 'pack', pack: id }
 * (a workshop pack, made when missing) | { kind: 'folder', path } (a pack folder you keep elsewhere).
 */
export function resolveTarget({ home, target, kind }) {
  const root = cairnHome(home);
  const wanted = target ?? (kind === 'skill' || kind === 'rule' ? { kind: 'personal' } : { kind: 'pack', pack: 'my-team' });
  if (wanted.kind === 'personal') return { kind: 'personal', pack: PERSONAL_PACK, dir: personalRoot(root), exists: true };
  if (wanted.kind === 'pack') {
    const id = String(wanted.pack ?? '').trim();
    if (!id) throw new AuthorError('target', 'Name the pack to save into.');
    const problem = packIdProblem(id);
    if (problem) throw new AuthorError('target', `Pack id ${JSON.stringify(id)}: ${problem.message}`);
    const dir = join(workshopRoot(root), id);
    return { kind: 'pack', pack: id, dir, exists: existsSync(join(dir, 'pack.json')) };
  }
  if (wanted.kind === 'folder') {
    const dir = resolve(String(wanted.path ?? ''));
    if (!existsSync(join(dir, 'pack.json'))) throw new AuthorError('target', `${dir} is not a pack folder (no pack.json). Make one with \`cairn new pack\`.`);
    let pack;
    try { pack = readJson(join(dir, 'pack.json')).name; } catch (error) { throw new AuthorError('target', `${dir}/pack.json cannot be read: ${error.message}`); }
    return { kind: 'folder', pack, dir, exists: true };
  }
  throw new AuthorError('target', `Unknown target ${JSON.stringify(wanted.kind)}: personal, pack or folder.`);
}

// The path a kind lives at in a pack, from pack.json `contributes` (or the default), and the manifest change.
function contributed(manifest, key, fallback) {
  const path = manifest.contributes?.[key];
  return typeof path === 'string' ? { path, declare: false } : { path: fallback, declare: true };
}

// The keys a draft manages; any other key of a definition being edited (a mode's flow, an agent's
// extra settings) is kept as it was.
const MANAGED = { agent: ['name', 'description', 'tier', 'tools', 'roster', 'contract'], mode: ['name', 'route', 'rules'] };
function upsert(list, entry, editing, kind) {
  const at = list.findIndex((item) => canonicalName(String(item?.name ?? '')) === canonicalName(String(editing ?? entry.name)));
  if (at < 0) { list.push(entry); return 'create'; }
  const kept = Object.fromEntries(Object.entries(list[at] ?? {}).filter(([key]) => !MANAGED[kind].includes(key)));
  list[at] = { ...entry, ...kept };
  return 'update';
}

const readCard = (dir) => { try { return readJson(join(dir, CARD_FILE)); } catch { return null; } };

/**
 * What is saved under `editing` now, for the checks that compare with it (checkDraft `existing`): a pack's
 * manifest, card.json and what it holds; a brain template's template.json. Null for a creation and other kinds.
 */
export function existingOf({ kind, place, editing }) {
  if (!editing || !place?.exists) return null;
  if (kind === 'pack') {
    // A pack that cannot be read whole is still changed here; what is wrong with it is said when it is published.
    let held = {};
    try { const record = readPackFolder(place.dir); held = { requires: record.requires ?? {}, artifacts: packArtifacts(record) }; } catch { held = {}; }
    return { manifest: readJson(join(place.dir, 'pack.json')), ...held, card: readCard(place.dir) };
  }
  if (kind === 'brain-template') {
    try {
      const path = readJson(join(place.dir, 'pack.json')).contributes?.brainTemplates;
      const file = join(place.dir, String(path), editing, 'template.json');
      return inside(place.dir, file) ? { manifest: readJson(file) } : null;
    } catch { return null; }
  }
  return null;
}

// The pack a pack draft is about: a new one, or with `editing` one of the user's packs (workshop or folder).
function packPlace({ root, draft, target, editing }) {
  const kind = target?.kind === 'folder' ? 'folder' : 'workshop';
  const id = String(editing ?? draft.id ?? '').trim();
  if (!editing) {
    const dir = kind === 'folder' ? resolve(String(target.path ?? id)) : join(workshopRoot(root), id);
    return { kind, pack: id, dir, exists: existsSync(dir) };
  }
  const place = resolveTarget({ home: root, target: kind === 'folder' ? target : { kind: 'pack', pack: id }, kind: 'pack' });
  if (!place.exists || place.pack !== id) throw new AuthorError('not_found', `No pack ${id} of yours. \`cairn new list\` names them; a pack you added from elsewhere is changed in its own repository.`);
  return { ...place, kind };
}

/** The writes (and removals) that put `draft` into the target folder. Pure but for reading the folder. */
function plannedWrites({ kind, draft, place, editing, packMeta }) {
  const writes = [];
  const removes = [];
  const manifestPath = join(place.dir, 'pack.json');
  let manifest = place.kind === 'personal' ? null : place.exists ? readJson(manifestPath) : null;
  const declare = (key, path) => { manifest = { ...manifest, contributes: { ...(manifest.contributes ?? {}), [key]: path } }; };
  if (place.kind !== 'personal' && !place.exists) {
    manifest = { schema: 'cairn.pack/2', name: place.pack, title: packMeta?.title ?? null, description: packMeta?.description ?? null, contributes: {} };
  }
  if (kind === 'skill') {
    const name = String(draft.name).trim();
    let base = join(place.dir, 'skills');
    if (manifest) {
      const where = contributed(manifest, 'skills', 'skills/');
      if (!where.path.endsWith('/')) throw new AuthorError('target', `The pack keeps a single skill (contributes.skills is ${where.path}): add skills to a pack whose contributes.skills is a folder.`);
      base = join(place.dir, where.path);
      if (where.declare) declare('skills', 'skills/');
    }
    const file = join(base, name, 'SKILL.md');
    writes.push({ path: file, content: skillText(draft), action: existsSync(file) ? 'update' : 'create' });
    if (editing && canonicalName(editing) !== canonicalName(name)) removes.push(join(base, editing));
  }
  if (kind === 'agent') {
    const where = contributed(manifest, 'agents', 'agents.json');
    if (where.declare) declare('agents', 'agents.json');
    const entry = agentEntry(draft);
    if (where.path.endsWith('/')) {
      const file = join(place.dir, where.path, `${entry.name}.json`);
      const old = editing ? join(place.dir, where.path, `${editing}.json`) : file;
      const value = existsSync(old) ? readJson(old) : { schemaVersion: 1, agents: [] };
      value.agents = Array.isArray(value.agents) ? value.agents : [];
      upsert(value.agents, entry, editing, 'agent');
      writes.push({ path: file, content: json(value), action: existsSync(file) ? 'update' : 'create' });
      if (editing && canonicalName(editing) !== canonicalName(entry.name)) removes.push(join(place.dir, where.path, `${editing}.json`));
    } else {
      const file = join(place.dir, where.path);
      const value = existsSync(file) ? readJson(file) : { schemaVersion: 1, agents: [] };
      value.agents = Array.isArray(value.agents) ? value.agents : [];
      const action = upsert(value.agents, entry, editing, 'agent');
      writes.push({ path: file, content: json(value), action });
    }
  }
  if (kind === 'mode') {
    const where = contributed(manifest, 'modes', 'modes.json');
    if (where.declare) declare('modes', 'modes.json');
    const file = join(place.dir, where.path);
    const value = existsSync(file) ? readJson(file) : { schema: MODES_SCHEMA, modes: [] };
    value.modes = Array.isArray(value.modes) ? value.modes : [];
    const action = upsert(value.modes, modeEntry(draft), editing, 'mode');
    writes.push({ path: file, content: json(value), action });
  }
  if (kind === 'rule') {
    let file = join(place.dir, 'instructions.md');
    if (manifest) {
      const where = contributed(manifest, 'instructions', 'instructions.md');
      if (where.declare) declare('instructions', 'instructions.md');
      file = join(place.dir, where.path);
    }
    const line = ruleLine(draft);
    const before = existsSync(file) ? readText(file) : (manifest ? `## ${manifest.title || manifest.name}\n` : '');
    const lines = before.split('\n');
    const at = editing ? lines.findIndex((existing) => existing.trim() === ruleLine({ text: editing }).trim()) : -1;
    if (editing && at < 0) throw new AuthorError('not_found', 'The rule to change is no longer there; it may have been edited elsewhere.');
    if (at >= 0) lines[at] = line;
    const content = at >= 0 ? lines.join('\n') : `${before.replace(/\s*$/, '')}${before.trim() ? '\n' : ''}${line}\n`;
    writes.push({ path: file, content: content.endsWith('\n') ? content : `${content}\n`, action: existsSync(file) ? 'update' : 'create' });
  }
  if (kind === 'brain-template') {
    const where = contributed(manifest, 'brainTemplates', TEMPLATES_DIR);
    if (!where.path.endsWith('/')) throw new AuthorError('target', `contributes.brainTemplates is ${where.path}: it must be a folder.`);
    if (where.declare) declare('brainTemplates', TEMPLATES_DIR);
    const id = String(draft.id).trim();
    const dir = join(place.dir, where.path, id);
    const old = editing ? join(place.dir, where.path, editing) : dir;
    const before = editing && existsSync(join(old, 'template.json')) ? readJson(join(old, 'template.json')) : null;
    const files = templateFiles(draft, before);
    const zoneDirs = new Set(files.filter(({ always }) => !always).map(({ rel }) => rel.split('/')[1]));
    for (const file of files) {
      const path = join(dir, file.rel);
      const before = join(old, file.rel);
      // The template.json is rewritten; an index note the author already edited is kept as it is.
      if (file.always || !existsSync(before)) writes.push({ path, content: file.content, action: existsSync(path) ? 'update' : 'create' });
      else if (old !== dir) writes.push({ path, content: readText(before), action: 'create' });
    }
    if (existsSync(join(old, 'files'))) {
      for (const entry of readdirSync(join(old, 'files'), { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (!zoneDirs.has(entry.name)) removes.push(join(old, 'files', entry.name));
        else if (old !== dir) {
          for (const inner of readdirSync(join(old, 'files', entry.name))) {
            const rel = `files/${entry.name}/${inner}`;
            if (!files.some((file) => file.rel === rel)) writes.push({ path: join(dir, rel), content: readText(join(old, rel)), action: 'create' });
          }
        }
      }
    }
    if (old !== dir && existsSync(old)) removes.push(old);
  }
  if (manifest && (!place.exists || JSON.stringify(manifest) !== JSON.stringify(readJson(manifestPath)))) {
    writes.push({ path: manifestPath, content: json(manifest), action: place.exists ? 'update' : 'create', manifest: true });
  }
  return { writes, removes };
}

// A pack itself: its name and description in pack.json (an existing one keeps everything else), and card.json.
function packWrites({ draft, place, editing }) {
  const writes = [];
  const removes = [];
  if (editing) {
    const manifest = readJson(join(place.dir, 'pack.json'));
    const next = { ...manifest };
    for (const key of ['title', 'description']) {
      const value = String(draft[key] ?? '').trim();
      if (value) next[key] = value; else delete next[key];
    }
    if (JSON.stringify(next) !== JSON.stringify(manifest)) writes.push({ path: join(place.dir, 'pack.json'), content: json(next), action: 'update' });
  }
  const file = join(place.dir, CARD_FILE);
  const before = editing ? readCard(place.dir) : null;
  const card = declaredCard(draft, before);
  if (card && JSON.stringify(card) !== JSON.stringify(before)) writes.push({ path: file, content: json(card), action: existsSync(file) ? 'update' : 'create' });
  if (!card && existsSync(file)) removes.push(file);
  return { writes, removes };
}

/**
 * The plan for a draft: the check, the folder it goes to and the files written. `ok` false: nothing
 * would be written (an error is left in `check.findings`).
 */
export function planSave({ home, kind, draft = {}, target, editing = null, context } = {}) {
  const root = cairnHome(home);
  if (editing !== null && editing !== undefined && ((kind === 'skill' || kind === 'agent') ? !KEBAB.test(String(editing)) : (kind === 'brain-template' && !TEMPLATE_ID_PATTERN.test(String(editing))) || (kind === 'pack' && packIdProblem(String(editing)) !== null))) {
    throw new AuthorError('not_found', `No ${kind} named ${JSON.stringify(editing)}.`);
  }
  const ctx = context ?? authorContext({ home: root });
  const place = kind === 'pack' ? packPlace({ root, draft, target, editing }) : resolveTarget({ home: root, target, kind });
  const check = checkDraft({ kind, draft, context: ctx, target: kind === 'pack' ? null : { kind: place.kind === 'folder' ? 'pack' : place.kind, pack: place.pack }, editing, existing: existingOf({ kind, place, editing }) });
  if (kind === 'pack') {
    const refused = !editing && existsSync(place.dir) && readdirSync(place.dir).length > 0 ? `${place.dir} already exists and is not empty.` : null;
    const { writes, removes } = check.ok && !refused ? packWrites({ draft, place, editing }) : { writes: [], removes: [] };
    return { ok: check.ok && !refused, check, target: place, writes, removes, ...(refused ? { refused } : {}) };
  }
  if (!check.ok) return { ok: false, check, target: place, writes: [], removes: [] };
  const { writes, removes } = plannedWrites({ kind, draft, place, editing });
  return { ok: true, check, target: place, writes, removes };
}

/** Publishes a pack folder: validate, add or update (pinned), enable. Returns what happened. */
export function publishPack({ home, dir, id }) {
  const root = cairnHome(home);
  const report = validatePack(dir);
  if (!report.ok) {
    throw new AuthorError('pack_invalid', `The pack ${id} does not meet the pack contract; nothing was added: ${report.findings.filter(({ severity }) => severity === 'error').map(({ message }) => message).join(' ')}`, { findings: report.findings });
  }
  return withPacksHome(root, () => {
    const { lock } = currentLock(root);
    const locked = lock.packs.find((entry) => entry.id === id);
    const step = locked ? updatePack({ home: root, id, source: dir, yes: true }) : addPack({ home: root, source: dir });
    const enabled = packSelection({ home: root }).names.includes(id);
    if (!enabled) setPackEnabled({ home: root, name: id, enabled: true });
    return {
      pack: id, action: locked ? 'updated' : 'added', enabled: true, newlyEnabled: !enabled,
      capabilities: step.capabilities ?? step.added?.capabilities ?? null,
      warnings: report.findings.filter(({ severity }) => severity === 'warn').map(({ rule, message, file }) => ({ rule, message, ...(file ? { file } : {}) })),
    };
  });
}

/**
 * Saves a draft: plan, write, publish. `publish: false` writes the files only (a pack folder you will
 * add later). Throws AuthorError('invalid') with the findings while a check error remains.
 */
export function saveDraft({ home, kind, draft = {}, target, editing = null, dryRun = false, publish = true, packMeta } = {}) {
  const root = cairnHome(home);
  const plan = planSave({ home: root, kind, draft, target, editing });
  if (!plan.ok) {
    if (plan.refused) throw new AuthorError('exists', plan.refused, { check: plan.check });
    throw new AuthorError('invalid', `Not saved: ${plan.check.findings.filter(({ severity }) => severity === 'error').map(({ message }) => message).join(' ')}`, { check: plan.check });
  }
  const shown = (path) => path;
  if (kind === 'pack' && !editing) {
    const id = String(draft.id).trim();
    if (dryRun) return { dryRun, kind, check: plan.check, target: plan.target, writes: [], next: [`cairn new agent --pack ${id}`] };
    const made = scaffoldPack({ id, dir: plan.target.dir, title: draft.title || undefined, description: draft.description || undefined, kinds: [], empty: true });
    for (const write of plan.writes) writeFileAtomic(write.path, write.content);
    return { dryRun, kind, check: plan.check, target: plan.target, writes: [...made.files.map((file) => ({ path: join(made.path, file), action: 'create' })), ...plan.writes.map(({ path, action }) => ({ path, action }))], published: null,
      next: [`cairn new agent --pack ${id}`, `cairn new skill --pack ${id}`, `git -C ${made.path} init`] };
  }
  const place = plan.target;
  // An empty pack has nothing to turn on: its card is saved, and it is published with its first creation.
  const empty = kind === 'pack' && !Object.keys(readJson(join(place.dir, 'pack.json')).contributes ?? {}).length;
  if (!dryRun) {
    if (place.kind === 'pack' && !place.exists) {
      scaffoldPack({ id: place.pack, dir: place.dir, title: packMeta?.title, description: packMeta?.description ?? 'My own agents, skills, modes and rules for Cairn.', kinds: [], empty: true });
      // The scaffold wrote pack.json: plan again on top of it, so `contributes` keeps what it declared.
      const again = planSave({ home: root, kind, draft, target: { kind: 'pack', pack: place.pack }, editing });
      plan.writes = again.writes;
      plan.removes = again.removes;
    }
    for (const write of plan.writes) {
      mkdirSync(dirname(write.path), { recursive: true });
      writeFileAtomic(write.path, write.content);
    }
    for (const path of plan.removes) {
      if (inside(place.dir, path) && existsSync(path)) retrySync(() => rmSync(path, { recursive: statSync(path).isDirectory(), force: true }));
    }
  }
  let published = null;
  if (!dryRun && publish && place.kind !== 'personal' && !empty) published = publishPack({ home: root, dir: place.dir, id: place.pack });
  return {
    dryRun, kind, check: plan.check, target: { kind: place.kind, pack: place.pack, dir: shown(place.dir) },
    writes: plan.writes.map(({ path, action, content }) => ({ path: shown(path), action, ...(dryRun ? { content } : {}) })),
    removes: plan.removes.map(shown),
    published,
    next: dryRun || kind === 'pack' ? [] : kind === 'brain-template' ? [`cairn init --template ${String(draft.id).trim()} --vault <new folder>`] : ['cairn install --apply'],
  };
}

/** Removes one creation (a personal skill or rule, or an agent, skill, mode or rule of a workshop pack), then publishes. */
export function removeCreation({ home, kind, name, target, dryRun = false } = {}) {
  const root = cairnHome(home);
  if ((kind === 'skill' || kind === 'agent') && !KEBAB.test(String(name ?? ''))) throw new AuthorError('not_found', `No ${kind} named ${JSON.stringify(name)}.`);
  const place = resolveTarget({ home: root, target, kind });
  if (!place.exists) throw new AuthorError('not_found', `There is no pack ${place.pack} in your workshop.`);
  const manifest = place.kind === 'personal' ? null : readJson(join(place.dir, 'pack.json'));
  const changes = [];
  if (kind === 'skill') {
    const base = manifest ? join(place.dir, manifest.contributes?.skills ?? 'skills/') : join(place.dir, 'skills');
    const dir = join(base, name);
    if (!existsSync(join(dir, 'SKILL.md')) || !inside(place.dir, dir)) throw new AuthorError('not_found', `No skill ${name} in ${place.pack}.`);
    changes.push({ remove: dir });
  } else if (kind === 'agent' || kind === 'mode') {
    const key = kind === 'agent' ? 'agents' : 'modes';
    const path = manifest?.contributes?.[key];
    if (typeof path !== 'string') throw new AuthorError('not_found', `${place.pack} has no ${key}.`);
    if (path.endsWith('/')) {
      const file = join(place.dir, path, `${name}.json`);
      if (!existsSync(file)) throw new AuthorError('not_found', `No ${kind} ${name} in ${place.pack}.`);
      changes.push({ remove: file });
    } else {
      const file = join(place.dir, path);
      const value = readJson(file);
      const list = value[key] ?? [];
      const kept = list.filter((item) => canonicalName(String(item?.name ?? '')) !== canonicalName(name));
      if (kept.length === list.length) throw new AuthorError('not_found', `No ${kind} ${name} in ${place.pack}.`);
      if (kept.length === 0) {
        const { [key]: _dropped, ...rest } = manifest.contributes;
        changes.push({ remove: file }, { path: join(place.dir, 'pack.json'), content: json({ ...manifest, contributes: rest }) });
      } else changes.push({ path: file, content: json({ ...value, [key]: kept }) });
    }
  } else if (kind === 'rule') {
    const file = join(place.dir, manifest?.contributes?.instructions ?? 'instructions.md');
    const text = existsSync(file) ? readText(file) : '';
    const line = ruleLine({ text: name }).trim();
    const lines = text.split('\n');
    if (!lines.some((existing) => existing.trim() === line)) throw new AuthorError('not_found', 'No such rule.');
    changes.push({ path: file, content: lines.filter((existing) => existing.trim() !== line).join('\n') });
  } else if (kind === 'brain-template') {
    const path = manifest?.contributes?.brainTemplates;
    const dir = typeof path === 'string' ? join(place.dir, path, String(name)) : null;
    if (!TEMPLATE_ID_PATTERN.test(String(name)) || !dir || !inside(place.dir, dir) || !existsSync(join(dir, 'template.json'))) throw new AuthorError('not_found', `No brain template ${name} in ${place.pack}.`);
    changes.push({ remove: dir });
    const left = readdirSync(join(place.dir, path), { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name !== name);
    if (left.length === 0) {
      const { brainTemplates: _dropped, ...rest } = manifest.contributes;
      changes.push({ remove: join(place.dir, path) }, { path: join(place.dir, 'pack.json'), content: json({ ...manifest, contributes: rest }) });
    }
  } else throw new AuthorError('kind', `Cannot remove a ${kind} here.`);
  if (!dryRun) {
    for (const change of changes) {
      // Windows: an antivirus or the search indexer holding the file makes a removal fail for a moment (EPERM, EBUSY), as it does a rename.
      if (change.remove) retrySync(() => rmSync(change.remove, { recursive: true, force: true }));
      else writeFileAtomic(change.path, change.content);
    }
  }
  const published = !dryRun && place.kind !== 'personal' ? publishPack({ home: root, dir: place.dir, id: place.pack }) : null;
  return { dryRun, kind, name, target: { kind: place.kind, pack: place.pack, dir: place.dir }, changes: changes.map((c) => c.remove ?? c.path), published, next: dryRun ? [] : ['cairn install --apply'] };
}

/** Everything the user created: personal skills and rules, and what each workshop pack holds. */
export function listCreations({ home } = {}) {
  const root = cairnHome(home);
  const personal = personalRoot(root);
  const skills = [];
  const skillsDir = join(personal, 'skills');
  if (existsSync(skillsDir)) {
    for (const entry of readdirSync(skillsDir, { withFileTypes: true }).filter((item) => item.isDirectory())) {
      const file = join(skillsDir, entry.name, 'SKILL.md');
      if (!existsSync(file)) continue;
      const draft = skillDraft(readText(file));
      skills.push({ kind: 'skill', name: entry.name, description: draft.description, userOnly: draft.userOnly, target: { kind: 'personal' } });
    }
  }
  const rulesFile = join(personal, 'instructions.md');
  const rules = existsSync(rulesFile)
    ? readText(rulesFile).split('\n').filter((line) => /^\s*[-*]\s+\S/.test(line)).map((line) => ({ kind: 'rule', name: line.replace(/^\s*[-*]\s+/, '').trim(), target: { kind: 'personal' } }))
    : [];
  const { lock } = (() => { try { return currentLock(root); } catch { return { lock: { packs: [] } }; } })();
  const packs = workshopPacks(root).map(({ id, dir }) => {
    let manifest = {};
    try { manifest = readJson(join(dir, 'pack.json')); } catch { manifest = {}; }
    const target = { kind: 'pack', pack: id };
    const items = [];
    const agentsPath = manifest.contributes?.agents;
    const agentFiles = typeof agentsPath !== 'string' ? [] : agentsPath.endsWith('/')
      ? (existsSync(join(dir, agentsPath)) ? readdirSync(join(dir, agentsPath)).filter((name) => name.endsWith('.json')).map((name) => join(dir, agentsPath, name)) : [])
      : [join(dir, agentsPath)];
    for (const file of agentFiles) {
      try { for (const agent of readJson(file).agents ?? []) items.push({ kind: 'agent', name: agent.name, description: agent.description ?? '', tier: agent.tier ?? null, target }); } catch { /* listed by validate */ }
    }
    const skillsPath = manifest.contributes?.skills;
    if (typeof skillsPath === 'string' && skillsPath.endsWith('/') && existsSync(join(dir, skillsPath))) {
      for (const entry of readdirSync(join(dir, skillsPath), { withFileTypes: true }).filter((item) => item.isDirectory())) {
        const file = join(dir, skillsPath, entry.name, 'SKILL.md');
        if (existsSync(file)) items.push({ kind: 'skill', name: entry.name, description: skillDraft(readText(file)).description, target });
      }
    }
    const modesPath = manifest.contributes?.modes;
    if (typeof modesPath === 'string' && existsSync(join(dir, modesPath))) {
      try { for (const mode of readJson(join(dir, modesPath)).modes ?? []) items.push({ kind: 'mode', name: mode.name, description: mode.route ?? '', target }); } catch { /* listed by validate */ }
    }
    const rulesPath = manifest.contributes?.instructions;
    if (typeof rulesPath === 'string' && existsSync(join(dir, rulesPath))) {
      for (const line of readText(join(dir, rulesPath)).split('\n').filter((item) => /^\s*[-*]\s+\S/.test(item))) items.push({ kind: 'rule', name: line.replace(/^\s*[-*]\s+/, '').trim(), target });
    }
    const templatesPath = manifest.contributes?.brainTemplates;
    if (typeof templatesPath === 'string' && existsSync(join(dir, templatesPath))) {
      for (const entry of readdirSync(join(dir, templatesPath), { withFileTypes: true }).filter((item) => item.isDirectory())) {
        try { items.push({ kind: 'brain-template', name: entry.name, description: readJson(join(dir, templatesPath, entry.name, 'template.json')).description ?? '', target }); } catch { /* listed by validate */ }
      }
    }
    const locked = lock.packs.find((entry) => entry.id === id);
    return { id, title: manifest.title ?? id, description: manifest.description ?? '', dir, added: Boolean(locked), card: existsSync(join(dir, CARD_FILE)), items };
  });
  return { personal: [...skills, ...rules], packs, workshop: workshopRoot(root) };
}

/** A saved definition back to a draft, for editing. */
export function loadDraft({ home, kind, name, target } = {}) {
  const root = cairnHome(home);
  if ((kind === 'skill' || kind === 'agent') && !KEBAB.test(String(name ?? ''))) throw new AuthorError('not_found', `No ${kind} named ${JSON.stringify(name)}.`);
  if (kind === 'pack') {
    if (packIdProblem(String(name ?? '')) !== null) throw new AuthorError('not_found', `No pack named ${JSON.stringify(name)}.`);
    const own = packPlace({ root, draft: {}, target, editing: String(name) });
    const saved = readJson(join(own.dir, 'pack.json'));
    return { kind, draft: { id: saved.name, title: saved.title ?? '', description: saved.description ?? '', ...cardDraft(readCard(own.dir)) }, editing: saved.name, target: { kind: own.kind, pack: own.pack } };
  }
  const place = resolveTarget({ home: root, target, kind });
  if (kind === 'rule') return { kind, draft: { text: name }, editing: name, target: { kind: place.kind, pack: place.pack } };
  const manifest = place.kind === 'personal' ? null : readJson(join(place.dir, 'pack.json'));
  if (kind === 'skill') {
    const base = manifest ? join(place.dir, manifest.contributes?.skills ?? 'skills/') : join(place.dir, 'skills');
    const file = join(base, name, 'SKILL.md');
    if (!inside(place.dir, file) || !existsSync(file)) throw new AuthorError('not_found', `No skill ${name} in ${place.pack}.`);
    return { kind, draft: skillDraft(readText(file)), editing: name, target: { kind: place.kind, pack: place.pack } };
  }
  if (kind === 'brain-template') {
    const path = manifest?.contributes?.brainTemplates;
    const file = typeof path === 'string' ? join(place.dir, path, String(name), 'template.json') : null;
    if (!TEMPLATE_ID_PATTERN.test(String(name)) || !file || !inside(place.dir, file) || !existsSync(file)) throw new AuthorError('not_found', `No brain template ${name} in ${place.pack}.`);
    return { kind, draft: templateDraft(readJson(file)), editing: String(name), target: { kind: place.kind, pack: place.pack } };
  }
  const key = kind === 'agent' ? 'agents' : 'modes';
  const path = manifest?.contributes?.[key];
  if (typeof path !== 'string') throw new AuthorError('not_found', `${place.pack} has no ${key}.`);
  const files = path.endsWith('/') ? readdirSync(join(place.dir, path)).filter((file) => file.endsWith('.json')).map((file) => join(place.dir, path, file)) : [join(place.dir, path)];
  for (const file of files) {
    const found = (readJson(file)[key] ?? []).find((item) => canonicalName(String(item?.name ?? '')) === canonicalName(name));
    if (found) {
      const draft = kind === 'agent' ? agentDraft(found) : { name: found.name, route: found.route ?? '', rules: found.rules ?? [] };
      return { kind, draft, editing: found.name, target: { kind: place.kind, pack: place.pack } };
    }
  }
  throw new AuthorError('not_found', `No ${kind} ${name} in ${place.pack}.`);
}
