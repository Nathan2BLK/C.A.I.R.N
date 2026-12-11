// The hub's brain registry screen: every brain Cairn knows (own vault first) with its card, and the
// brain-add / brain-remove actions. The same steps as `cairn init --template` + `cairn brain brains add`
// and `cairn brain brains remove`; nothing is written before the person confirms a preview.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  BRAIN_ID_PATTERN, brainsRegistryPath, loadBrains, removeBrain, upsertBrain,
} from '../brain/brains.mjs';
import { ENCRYPTIONS, LOCATIONS, POLICIES, PRIVACY_LEVELS, readCard } from '../brain/cards.mjs';
import { loadVaultConfig } from '../brain/config.mjs';
import { knownBrains, OWN_BRAIN } from '../brain/route.mjs';
import { composeTemplate } from '../brain/templates/compose.mjs';
import { buildCard } from '../brain/templates/card.mjs';
import { materializeTemplate } from '../brain/templates/materialize.mjs';
import { shippedTemplateIds } from '../brain/templates/registry.mjs';
import { describeTemplate } from '../brain/templates/validate.mjs';
import { SKIPPED_DIRECTORIES } from '../brain/vault.mjs';
import { HubError } from './util.mjs';

const KINDS = ['own', 'team', 'pod', 'provider'];
const ACCESS = ['read', 'write'];
const MAX_PATH = 1024;
const MAX_FILES_COUNTED = 50000;
const bad = (code, message) => { throw new HubError(400, code, message); };

const inside = (root, path) => {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
};

/**
 * Markdown files of a brain, in total and per top-level folder, without reading one: a cheap count
 * for the list (the brain screen scans the active brain in full). Stops counting past a cap.
 */
export function countFiles(root) {
  const byFolder = {};
  let total = 0;
  let capped = false;
  const walk = (directory, top) => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (total >= MAX_FILES_COUNTED) { capped = true; return; }
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) walk(join(directory, entry.name), top ?? entry.name);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        total += 1;
        const key = top ?? '';
        byFolder[key] = (byFolder[key] ?? 0) + 1;
      }
    }
  };
  walk(root, null);
  return { total, byFolder, capped };
}

function cardSummary(card, counts) {
  if (!card) return null;
  return {
    scope: card.scope,
    topics: card.topics,
    languages: card.languages,
    vocabulary: card.vocabulary.length,
    privacyCeiling: card.privacyCeiling,
    encryption: card.encryption,
    template: card.template ?? null,
    zones: (card.zones ?? []).map((zone) => ({
      folder: zone.folder,
      title: zone.title,
      purpose: zone.purpose,
      privacy: zone.defaults?.privacy ?? null,
      files: counts ? counts.byFolder[zone.folder] ?? 0 : null,
    })),
  };
}

function vaultName(path) {
  try {
    const config = loadVaultConfig(path);
    return config.display_name ?? config.vault_id ?? null;
  } catch {
    return null;
  }
}

/**
 * Every brain the hub knows, own vault first, with its card (from the brain itself when it can be
 * read, else the registry's copy) and a file count per zone. Paths are shown: the hub is local and
 * for the owner of this machine; nothing here is sent to a model.
 */
export function brainsView(vault, activeId) {
  const brains = knownBrains(vault).map((brain) => {
    const reachable = brain.state.reachable;
    const counts = reachable && brain.path ? countFiles(brain.path) : null;
    const ceiling = brain.privacyCeiling ?? brain.card?.privacyCeiling ?? 'orange';
    return {
      id: brain.id,
      own: Boolean(brain.own),
      name: reachable && brain.path ? vaultName(brain.path) : null,
      kind: brain.kind,
      access: brain.access,
      location: brain.location,
      encryption: brain.encryption ?? brain.card?.encryption ?? 'none',
      privacyCeiling: ceiling,
      policy: brain.policy,
      repo: brain.repo ?? null,
      path: brain.path ?? null,
      url: brain.url ?? null,
      urlBacked: Boolean(brain.url),
      state: brain.state.state,
      reachable,
      reason: brain.state.reason ?? null,
      fix: brain.state.fix ?? null,
      files: counts ? counts.total : null,
      filesCapped: counts ? counts.capped : false,
      cardSource: brain.cardSource,
      cardProblems: brain.cardProblems ?? [],
      card: cardSummary(brain.card, counts),
      active: brain.own ? activeId === null : brain.id === activeId,
    };
  });
  return brains;
}

/** The brain templates a new brain can start from (shipped ones only: a folder template is a CLI step). */
export function brainTemplatesView() {
  return shippedTemplateIds().map((id) => {
    const composed = composeTemplate(id);
    const described = describeTemplate(composed);
    let ceiling = 'orange';
    try {
      ceiling = buildCard(composed).privacyCeiling;
    } catch {
      ceiling = 'orange';
    }
    return {
      id: described.id,
      title: described.title,
      description: described.description,
      version: described.version,
      extends: described.extends ?? null,
      privacyCeiling: ceiling,
      zones: described.zones.filter((zone) => zone.vocabulary.length > 0)
        .map(({ folder, title, purpose, defaults }) => ({ folder, title, purpose, privacy: defaults?.privacy ?? null })),
      usable: composed.findings.length === 0,
    };
  });
}

function choice(body, key, list, fallback) {
  const value = body[key];
  if (value === undefined || value === null || value === '') return fallback;
  if (!list.includes(value)) bad('invalid_arguments', `${key} must be one of ${list.join(', ')}`);
  return value;
}

function folderPath(raw) {
  if (typeof raw !== 'string' || !raw.trim()) bad('invalid_arguments', 'path is required: the full path of the brain folder');
  const given = raw.trim().replace(/^"(.*)"$/, '$1');
  if (given.length > MAX_PATH) bad('invalid_arguments', `path is limited to ${MAX_PATH} characters`);
  if (given.includes('\0')) bad('invalid_arguments', 'path contains a NUL character');
  if (!isAbsolute(given)) bad('not_absolute', `Use the full path, for example C:\\Users\\you\\Documents\\life-brain (got "${given}")`);
  return resolve(given);
}

const looksLikeBrain = (path) => existsSync(join(path, '_brain', 'config.json')) || existsSync(join(path, '.obsidian'));

/**
 * Check a brain-add request and say what it would do, without writing anything.
 *   id, path                    required; id as every registered id, path absolute
 *   template                    optional: create the brain from this shipped template (empty or new folder)
 *   kind, access                default own + write for a new brain, own + read for an existing folder
 *   policy, privacyCeiling, location, encryption, repo   the registry's optional fields
 *   git                         with template: start a git repository in the new folder (git init)
 */
export function brainAddPlan(body, { vault, home }) {
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  if (!id || !BRAIN_ID_PATTERN.test(id) || id.length > 64) bad('invalid_arguments', 'id is required: letters, numbers, dots, underscores and dashes (64 at most), for example life or finance');
  if (id === OWN_BRAIN) bad('invalid_arguments', '"own" names your main vault; pick another id');
  if (loadBrains(vault).brains.some((brain) => brain.id === id)) {
    throw new HubError(409, 'exists', `A brain named ${id} is already registered. Remove it first, or pick another id.`);
  }
  const path = folderPath(body.path);
  if (inside(resolve(vault), path) || inside(path, resolve(vault))) bad('refused', 'This folder is your main vault, inside it or around it: a second brain needs its own folder.');
  if (home && (inside(resolve(home), path) || inside(path, resolve(home)))) bad('refused', 'A brain cannot live inside the Cairn home (~/.cairn), nor contain it. Pick another folder.');
  const other = loadBrains(vault).brains.find((brain) => brain.path && resolve(brain.path) === path);
  if (other) throw new HubError(409, 'exists', `This folder is already registered as ${other.id}.`);

  const templateId = body.template === undefined || body.template === null || body.template === '' ? null : String(body.template);
  const create = templateId !== null;
  const notes = [];
  let template = null;
  let card = null;
  let folderKind;
  if (create) {
    if (!shippedTemplateIds().includes(templateId)) bad('invalid_arguments', `Unknown brain template ${templateId}; pick one of ${shippedTemplateIds().join(', ')}`);
    const composed = composeTemplate(templateId);
    if (composed.findings.length) throw new HubError(409, 'template_unusable', `Brain template ${templateId} is not usable: ${composed.findings.map((f) => f.message).join('; ')}`);
    template = composed;
    card = buildCard(composed);
    if (existsSync(path)) {
      if (!statSync(path).isDirectory()) bad('not_a_folder', `${path} is a file, not a folder.`);
      if (readdirSync(path).length > 0) bad('not_empty', `${path} is not empty: a new brain needs an empty folder (or one that does not exist yet). To register a brain that is already there, choose "An existing folder".`);
      folderKind = 'empty';
    } else {
      if (!existsSync(dirname(path))) bad('not_found', `The parent folder ${dirname(path)} does not exist. Create it first, or check the spelling.`);
      folderKind = 'new';
    }
  } else {
    if (body.git) bad('invalid_arguments', 'git applies only to a new brain made from a template');
    if (!existsSync(path)) bad('not_found', `No folder at ${path}. To start a new brain there, choose "A new brain from a template".`);
    if (!statSync(path).isDirectory()) bad('not_a_folder', `${path} is a file, not a folder.`);
    if (!looksLikeBrain(path)) {
      if (readdirSync(path).length === 0) bad('empty_folder', `${path} is empty. To start a new brain there, choose "A new brain from a template".`);
      bad('not_a_vault', `${path} does not look like a brain: it has no _brain or .obsidian folder. Pick a Cairn brain or an Obsidian vault.`);
    }
    folderKind = existsSync(join(path, '_brain', 'config.json')) ? 'cairn' : 'obsidian';
    const found = readCard(path);
    card = found.card;
    for (const problem of found.problems) notes.push(`its card: ${problem}`);
    if (!card) notes.push('This brain has no card (_brain/card.json): Cairn opens it only when you name it, or switch to it here. `cairn brain card --brain <id> --suggest` proposes one.');
    if (existsSync(join(path, '.git'))) notes.push('This folder is a git clone: its location is recorded as git.');
  }

  const kind = choice(body, 'kind', KINDS, 'own');
  const access = choice(body, 'access', ACCESS, create ? 'write' : 'read');
  const policy = choice(body, 'policy', POLICIES, 'auto');
  const privacyCeiling = choice(body, 'privacyCeiling', PRIVACY_LEVELS, card?.privacyCeiling ?? 'orange');
  const encryption = choice(body, 'encryption', ENCRYPTIONS, card?.encryption ?? 'none');
  let repo;
  if (body.repo !== undefined && body.repo !== null && body.repo !== '') {
    if (typeof body.repo !== 'string' || body.repo.length > 1024 || /\s/.test(body.repo.trim()) || !body.repo.trim()) bad('invalid_arguments', 'repo must be a repository address without spaces');
    repo = body.repo.trim();
    if (/^[a-z][a-z0-9+.-]*:\/\/[^/@\s]+:[^/@\s]+@/i.test(repo)) bad('refused', 'Refused: the repository address holds a password. Give it without credentials; git signs in with your credential manager.');
  }
  const git = create && body.git === true;
  const isGit = git || Boolean(repo) || (!create && existsSync(join(path, '.git')));
  const location = choice(body, 'location', LOCATIONS.filter((l) => l !== 'remote'), encryption !== 'none' && isGit ? 'encrypted-git' : isGit ? 'git' : 'local');
  if (location === 'encrypted-git' && encryption === 'none') bad('invalid_arguments', 'An encrypted-git brain needs an encryption (git-crypt, sops, age or other).');
  if (privacyCeiling === 'red' && policy === 'auto') notes.push('This brain may hold privacy-red notes: a model opens it only when it is named, whatever its policy.');
  if (location === 'git' && privacyCeiling === 'red' && encryption === 'none') notes.push('Privacy-red notes in a git repository without encryption leave this machine in clear when you push.');

  let owner = typeof body.owner === 'string' && body.owner.trim() ? body.owner.trim().slice(0, 80) : null;
  if (!owner) {
    try {
      owner = loadVaultConfig(vault).owner ?? null;
    } catch {
      owner = null;
    }
  }
  owner = owner && owner !== 'unknown' ? owner : 'me';

  const entry = {
    id, kind, access, path, location, policy, privacyCeiling, encryption, ...(repo ? { repo } : {}),
  };
  const q = (value) => `"${value}"`;
  const commands = [
    ...(create ? [`cairn init --template ${templateId} --vault ${q(path)} --owner ${q(owner)}${git ? ' --git' : ''}`] : []),
    `cairn brain brains add ${id} --kind ${kind} --path ${q(path)} --access ${access} --location ${location} --policy ${policy} --privacy-ceiling ${privacyCeiling}${encryption !== 'none' ? ` --encryption ${encryption}` : ''}${repo ? ` --repo ${repo}` : ''}`,
  ];
  const writes = [
    ...(create ? [`${path} (${template.files.size} files from the ${templateId} template${git ? ', and git init' : ''})`] : []),
    ...(git && repo ? [`${path}/.git/config (remote origin = ${repo})`] : []),
    `${brainsRegistryPath(vault)} (a line for ${id})`,
  ];
  const next = [];
  if (git) {
    next.push(`git -C ${q(path)} add -A`, `git -C ${q(path)} commit -m "Start the ${id} brain"`);
    if (repo) next.push(`git -C ${q(path)} push -u origin HEAD`);
    else next.push(`gh repo create <name> --private --source ${q(path)} --push`);
  }
  return {
    id,
    path,
    mode: create ? 'create' : 'register',
    folderKind,
    owner,
    template: template ? { id: template.id, title: template.title, version: template.version, files: template.files.size, zones: card.zones?.length ?? 0 } : null,
    card: cardSummary(card, null),
    entry,
    git,
    commands,
    command: commands.join(' && '),
    writes,
    next,
    notes,
  };
}

/** Do what brainAddPlan said: create from the template when asked, then register. */
export function applyBrainAdd(plan, { vault }) {
  const notes = [...plan.notes];
  if (plan.mode === 'create') {
    const composed = composeTemplate(plan.template.id);
    if (existsSync(plan.path) && readdirSync(plan.path).length > 0) throw new HubError(409, 'refused', 'Refused: the folder is no longer empty; preview again.');
    materializeTemplate(composed, plan.path, { owner: plan.owner, record: true });
    if (plan.git) {
      try {
        execFileSync('git', ['init', '--quiet', plan.path], { stdio: 'ignore' });
        if (plan.entry.repo) execFileSync('git', ['-C', plan.path, 'remote', 'add', 'origin', plan.entry.repo], { stdio: 'ignore' });
      } catch (error) {
        notes.push(`git could not be set up in the new brain (${error.message.split('\n')[0]}); run git init there yourself`);
      }
    }
  }
  const entry = { ...plan.entry };
  const { card } = readCard(plan.path);
  if (card) entry.card = card;
  const { brain, file } = upsertBrain(entry, vault);
  return { result: { id: brain.id, path: brain.path, created: plan.mode === 'create', registry: file, next: plan.next }, notes };
}

/** What unregistering a brain changes: one registry line, and the active brain when it was this one. */
export function brainRemovePlan(id, { vault, activeId }) {
  if (id === OWN_BRAIN) bad('refused', 'Your main vault cannot be removed from the hub; connect another one in Setup instead.');
  const brain = loadBrains(vault).brains.find((entry) => entry.id === id);
  if (!brain) throw new HubError(404, 'not_found', `Brain not registered: ${id}`);
  const active = activeId === id;
  return {
    id,
    path: brain.path ?? brain.url ?? null,
    active,
    command: `cairn brain brains remove ${id}${active ? ' && cairn brain use own' : ''}`,
    writes: [`${brainsRegistryPath(vault)} (the line for ${id})`, ...(active ? ['~/.cairn/config.json (activeBrain back to your own vault)'] : [])],
    notes: ['Only the registration goes: the brain folder and its notes stay where they are. Add it again at any time.'],
  };
}

export function applyBrainRemove(plan, { vault }) {
  removeBrain(plan.id, vault);
  return { id: plan.id, removed: true, activeReset: plan.active };
}
