// The hub's brain registry screen: every brain Cairn knows (own vault first) with its card, and the
// brain-add / brain-remove actions. The same steps as `cairn init --template` + `cairn brain brains add`
// and `cairn brain brains remove`; nothing is written before the person confirms a preview.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  BRAIN_ID_PATTERN, brainsRegistryPath, loadBrains, removeBrain, upsertBrain,
} from '../brain/brains.mjs';
import { cardFix, ENCRYPTIONS, LOCATIONS, POLICIES, PRIVACY_LEVELS, PRIVATE_NOTE_RULES, readCard, suggestCard, writeCard } from '../brain/cards.mjs';
import { keepAdaptation } from '../brain/adapt.mjs';
import { adaptationSentence, describeForeignBrain } from '../brain/adaptation.mjs';
import { featureOn } from '../features.mjs';
import {
  ADAPTED_ROLES, CLASSIFICATIONS, detectBrainFormat, FOREIGN_DEFAULTS, FOREIGN_NOTICE, foreignIsClosed, foreignProfile, normalizeAdaptation,
} from '../brain/foreign.mjs';
import { cloneBrain, managedBrainPath, parseBrainRepo } from '../brain/git-import.mjs';
import { cloneWorkingCopy, defaultCloneParent, parseRepoInput } from '../brain/github-brain.mjs';
import { collaborationOf, setCollaboration, sharedHere, sharedRefusal, shareHere } from '../brain/collaboration.mjs';
import { COLLABORATIONS, loadVaultConfig } from '../brain/config.mjs';
import { readMaintenanceConfig, writeMaintenanceJob } from './maintenance.mjs';
import { knownBrains, OWN_BRAIN, routeQuestion } from '../brain/route.mjs';
import { composeTemplate } from '../brain/templates/compose.mjs';
import { buildCard } from '../brain/templates/card.mjs';
import { materializeTemplate } from '../brain/templates/materialize.mjs';
import { availableTemplateIds, packTemplates } from '../brain/templates/registry.mjs';
import { describeTemplate } from '../brain/templates/validate.mjs';
import { SKIPPED_DIRECTORIES } from '../brain/vault.mjs';
import { brainGitState, brainGitStateAsync, notRepoReason, pushAllowed, syncSummary } from '../brain/sync.mjs';
import { findMovedBrain, relinkBrain, takenFolders } from '../brain/relocate.mjs';
import { adoptPlan, applyAdopt } from '../brain/adopt.mjs';
import { HubError } from './util.mjs';
import { assertNotOption, git as safeGit } from '../security/git.mjs';
import { overlaps, samePlace } from '../security/real-path.mjs';
import { exampleFolder } from './example-path.mjs';

const KINDS = ['own', 'team', 'pod', 'provider'];
const ACCESS = ['read', 'write'];
const MAX_PATH = 1024;
const MAX_FILES_COUNTED = 50000;
const bad = (code, message) => { throw new HubError(400, code, message); };

// Containment and sameness are checked on real paths (links and junctions followed): a link to the vault or
// to ~/.cairn is the vault or ~/.cairn (core/security/real-path.mjs).
const registeredAt = (vault, path) => loadBrains(vault).brains.find((brain) => brain.path && samePlace(brain.path, path));

// The Templates folder holds blueprints, not notes: the brain screen and the map leave it out, so the count does too.
const TEMPLATES_FOLDER = 'Templates';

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
        if (!SKIPPED_DIRECTORIES.has(entry.name) && !(top === null && entry.name === TEMPLATES_FOLDER)) walk(join(directory, entry.name), top ?? entry.name);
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

/** countFiles without blocking: one directory read at a time, so the hub keeps answering during a big walk. */
export async function countFilesAsync(root) {
  const byFolder = {};
  let total = 0;
  let capped = false;
  const walk = async (directory, top) => {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (total >= MAX_FILES_COUNTED) { capped = true; return; }
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name) && !(top === null && entry.name === TEMPLATES_FOLDER)) await walk(join(directory, entry.name), top ?? entry.name);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        total += 1;
        const key = top ?? '';
        byFolder[key] = (byFolder[key] ?? 0) + 1;
      }
    }
  };
  await walk(root, null);
  return { total, byFolder, capped };
}

function cardSummary(card, counts) {
  if (!card) return null;
  // A card read from the registry (the brain folder moved or unreadable) or written by hand may lack any
  // list: the screen must still list the brain, never fail on one card.
  const list = (value) => (Array.isArray(value) ? value : []);
  const vocabulary = list(card.vocabulary);
  return {
    scope: card.scope ?? null,
    topics: list(card.topics),
    languages: list(card.languages),
    vocabulary: vocabulary.length,
    vocabularyWords: vocabulary.slice(0, 200),
    privacyCeiling: card.privacyCeiling,
    encryption: card.encryption,
    template: card.template ?? null,
    zones: list(card.zones).map((zone) => ({
      folder: zone.folder,
      title: zone.title,
      purpose: zone.purpose,
      privacy: zone.defaults?.privacy ?? null,
      files: counts ? counts.byFolder[zone.folder] ?? 0 : null,
    })),
  };
}

const TOP_FOLDERS = 24;
function topFolders(byFolder = {}) {
  return Object.entries(byFolder)
    .filter(([name, count]) => name && count > 0 && !/^[._]/.test(name) && !/^(templates|attachments)$/i.test(name))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, TOP_FOLDERS)
    .map(([folder, files]) => ({ folder, files }));
}

function vaultName(path) {
  try {
    const config = loadVaultConfig(path);
    return config.display_name ?? config.vault_id ?? null;
  } catch {
    return null;
  }
}

// The brain's git state for the list (local only, no network), with what the person may do from here.
function gitViewOf(brain, read) {
  let state;
  try {
    state = read();
  } catch (error) {
    return { isRepo: false, summary: 'not-repo', error: String(error.message).split('\n')[0] };
  }
  const push = pushAllowed({ ...brain, encryption: brain.encryption ?? brain.card?.encryption });
  // A folder inside a repository is versioned by it, but saved only with that repository's own flow: say why.
  const refusal = push.ok && !state.isRepo && state.enclosing ? notRepoReason(state) : push.reason;
  return { ...state, summary: syncSummary(state), canPush: push.ok && state.isRepo && state.hasRemote, pushRefusal: refusal, canPull: !brain.managed && state.isRepo && Boolean(state.upstream) };
}

function gitView(brain) {
  return gitViewOf(brain, () => brainGitState(brain.path));
}

async function gitViewAsync(brain) {
  let state;
  try {
    state = await brainGitStateAsync(brain.path);
  } catch (error) {
    return gitViewOf(brain, () => { throw error; });
  }
  return gitViewOf(brain, () => state);
}

// One row of the list, from the brain, its file counts and its git view (both null when not read).
function brainRow(brain, activeId, counts, git, home = null) {
  const reachable = brain.state.reachable;
  const ceiling = brain.privacyCeiling ?? brain.card?.privacyCeiling ?? 'orange';
  return {
    id: brain.id,
    own: Boolean(brain.own),
    name: reachable && brain.path ? vaultName(brain.path) : null,
    kind: brain.kind,
    access: brain.access,
    location: brain.location,
    encryption: brain.encryption ?? brain.card?.encryption ?? 'none',
    privateNotes: brain.privateNotes ?? brain.card?.privateNotes ?? 'auto',
    collaboration: reachable && brain.path && brain.format !== 'foreign' ? collaborationOf(brain.path) : 'solo',
    sharesHere: Boolean(home && brain.path) && sharedHere(home, brain.path) && readMaintenanceConfig(home).jobs['brains-share'].enabled,
    canShare: reachable && Boolean(brain.path) && sharedRefusal(brain) === null,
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
    // Notes per top-level folder: the Brains screen draws them when the card describes no zones (a card
    // written by hand or by an agent often has none), so no brain shows as empty for want of a card.
    folders: counts ? topFolders(counts.byFolder) : null,
    format: brain.format ?? 'cairn',
    foreign: brain.format === 'foreign',
    ...(brain.format === 'foreign' ? { foreignNotice: FOREIGN_NOTICE, classification: foreignProfile(brain).classification, adaptation: normalizeAdaptation(brain.adaptation) } : {}),
    managed: Boolean(brain.managed),
    vaultId: brain.vaultId ?? null,
    ref: brain.ref ?? null,
    commit: brain.commit ?? null,
    cardSource: brain.cardSource,
    cardProblems: brain.cardProblems ?? [],
    cardFix: brain.cardProblems?.length ? cardFix(brain) : null,
    ...(brain.own ? { registry: brain.registry ?? null } : {}),
    // A brain that can take the main vault's place (its folder is here, in Cairn's format, Cairn may write it).
    canBeMain: !brain.own && reachable && Boolean(brain.path) && !brain.url && !brain.managed && brain.format !== 'foreign',
    card: cardSummary(brain.card, counts),
    git,
    active: brain.own ? activeId === null : brain.id === activeId,
  };
}

const local = (brain) => brain.state.reachable && brain.path;
const withGit = (brain) => local(brain) && !brain.url;

/**
 * Every brain the hub knows, own vault first, with its card (from the brain itself when it can be
 * read, else the registry's copy) and a file count per zone. Paths are shown: the hub is local and
 * for the owner of this machine; nothing here is sent to a model.
 */
export function brainsView(vault, activeId, { roots = [], home = null } = {}) {
  return withMoved(knownBrains(vault).map((brain) => brainRow(brain, activeId, local(brain) ? countFiles(brain.path) : null, withGit(brain) ? gitView(brain) : null, home)), vault, roots);
}

// A brain whose folder is gone gets where it may be now (relocate.mjs), so the screen can offer "Link it there".
function withMoved(rows, vault, roots) {
  if (!rows.some((row) => !row.own && row.state === 'missing')) return rows;
  const taken = takenFolders(vault, rows.filter((row) => !row.own));
  const places = [...roots, vault ? dirname(resolve(vault)) : null].filter(Boolean);
  return rows.map((row) => (row.own || row.state !== 'missing' ? row
    : { ...row, movedTo: findMovedBrain({ path: row.path, url: row.url, managed: row.managed, repo: row.repo, vaultId: row.vaultId }, { roots: places, taken }).slice(0, 5) }));
}

// How many brains are read at once by brainsViewAsync (each read starts a few git processes).
export const BRAINS_VIEW_CONCURRENCY = 6;

/**
 * brainsView for the hub: the same rows, but files are counted and git is asked without blocking
 * the server, a few brains at a time. With dozens of brains the synchronous version kept the hub
 * from answering anything for seconds (an empty window in the app); see scripts/hub-stress.mjs.
 */
export async function brainsViewAsync(vault, activeId, { concurrency = BRAINS_VIEW_CONCURRENCY, roots = [], home = null } = {}) {
  const brains = knownBrains(vault);
  const rows = new Array(brains.length);
  let next = 0;
  const worker = async () => {
    while (next < brains.length) {
      const index = next++;
      const brain = brains[index];
      const [counts, git] = await Promise.all([
        local(brain) ? countFilesAsync(brain.path) : null,
        withGit(brain) ? gitViewAsync(brain) : null,
      ]);
      rows[index] = brainRow(brain, activeId, counts, git, home);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, brains.length) }, worker));
  return withMoved(rows, vault, roots);
}

/** The brain templates a new brain can start from: shipped ones, then those enabled packs offer (a folder template is a CLI step). */
export function brainTemplatesView({ home } = {}) {
  const fromPacks = new Map(packTemplates({ home }).map((found) => [found.ref, found.pack]));
  return availableTemplateIds({ home }).map((id) => {
    const composed = composeTemplate(id, { home });
    const described = describeTemplate(composed);
    let ceiling = 'orange';
    try {
      ceiling = buildCard(composed).privacyCeiling;
    } catch {
      ceiling = 'orange';
    }
    return {
      id,
      pack: fromPacks.get(id) ?? null,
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
  if (!isAbsolute(given)) bad('not_absolute', `Use the full path, for example ${exampleFolder('Documents/life-brain')} (got "${given}")`);
  return resolve(given);
}

const looksLikeBrain = (path) => existsSync(join(path, '_brain', 'config.json')) || existsSync(join(path, '.obsidian'));
const FORMATS = ['auto', 'cairn', 'foreign'];
const SOURCES = ['folder', 'git'];

// What a new registration of `path` is: a Cairn brain, or a foreign one (read-only, limited support).
function formatOf(path, asked) {
  if (asked === 'cairn' || asked === 'foreign') return { format: asked, reason: null };
  if (existsSync(join(path, '_brain', 'config.json'))) return { format: 'cairn', reason: null };
  const detected = detectBrainFormat(path);
  return { format: detected.format, reason: detected.reason };
}

// Privacy, classification and access a foreign brain is registered with: what was asked, else fail closed.
function foreignNotes(id, profile) {
  return [
    `${id} is a foreign brain. ${FOREIGN_NOTICE} Cairn never writes into it; its card stays in the registry.`,
    ...(foreignIsClosed(profile) ? [`Its pages carry no labels Cairn trusts, so they count as ${profile.privacy} and ${profile.classification} (fail closed): no agent reads it until you declare less (privacy orange or green, classification internal or public).`] : []),
  ];
}

/**
 * Check a brain-add request and say what it would do, without writing anything.
 *   id                          required, as every registered id
 *   source                      folder (default) or git
 *   path                        with source folder: absolute; ignored for git (Cairn clones into ~/.cairn/brains/<id>)
 *   url, ref                    with source git: owner/name (GitHub), an https address (no credentials) or an SSH
 *                               address (cloned over https), and an optional tag, branch or commit. id defaults to
 *                               the repository name. access read (default): a pinned read-only clone in
 *                               ~/.cairn/brains/<id>. access write: a working copy you edit, in ~/Cairn/brains/<id>
 *                               (or `into`/<id>), pulled fast-forward only and pushed only when you ask
 *   template                    optional: create the brain from this shipped template (empty or new folder)
 *   format                      auto (default), cairn or foreign: a foreign brain is read-only, best effort
 *   classification              a foreign brain's default classification (default confidential: fail closed)
 *   kind, access                default own + write for a new brain, own + read for an existing folder
 *   policy, privacyCeiling, location, encryption, repo   the registry's optional fields
 *   git                         with template: start a git repository in the new folder (git init)
 */
export function brainAddPlan(body, { vault, home, userHome } = {}) {
  let id = typeof body.id === 'string' ? body.id.trim() : '';
  if (!id && body.source === 'git' && typeof body.url === 'string' && body.url.trim()) {
    try { id = parseRepoInput(body.url).id; } catch { /* the url check below says why */ }
  }
  if (!id || !BRAIN_ID_PATTERN.test(id) || id.length > 64) bad('invalid_arguments', 'id is required: letters, numbers, dots, underscores and dashes (64 at most), for example life or finance');
  if (id === OWN_BRAIN) bad('invalid_arguments', '"own" names your main vault; pick another id');
  if (loadBrains(vault).brains.some((brain) => brain.id === id)) {
    throw new HubError(409, 'exists', `A brain named ${id} is already registered. Remove it first, or pick another id.`);
  }
  const source = choice(body, 'source', SOURCES, 'folder');
  const askedFormat = choice(body, 'format', FORMATS, 'auto');
  const classificationAsked = body.classification === undefined || body.classification === null || body.classification === '' ? null : choice(body, 'classification', CLASSIFICATIONS, null);
  const templateId = body.template === undefined || body.template === null || body.template === '' ? null : String(body.template);
  const create = templateId !== null;
  const clone = source === 'git';
  // A git brain you edit: a normal working copy outside the Cairn home, not Cairn's pinned read-only clone.
  const editable = clone && body.access === 'write';
  const notes = [];
  let template = null;
  let card = null;
  let folderKind;
  let format = askedFormat;
  let url = null;
  let ref = null;
  let path;
  if (clone) {
    if (create) bad('invalid_arguments', 'template applies to a new brain in a folder, not to one cloned from git');
    if (body.git) bad('invalid_arguments', 'git applies only to a new brain made from a template');
    if (body.repo) bad('invalid_arguments', 'with source git, the repository is url');
    if (typeof body.url !== 'string' || !body.url.trim() || body.url.length > 1024) bad('invalid_arguments', 'url is required: the https address of the brain repository');
    try {
      url = parseBrainRepo(body.url);
    } catch (error) {
      bad('refused', error.message);
    }
    if (body.ref !== undefined && body.ref !== null && body.ref !== '') {
      if (typeof body.ref !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/+-]{0,199}$/.test(body.ref) || body.ref.includes('..')) bad('invalid_arguments', 'ref must be a tag, branch or commit name');
      ref = body.ref;
    }
    if (body.into !== undefined && body.into !== null && body.into !== '' && !editable) bad('invalid_arguments', 'into applies to a brain you edit (access write); a read-only clone lives in the Cairn home');
    if (editable) {
      const into = typeof body.into === 'string' && body.into.trim() ? body.into.trim().replace(/^"(.*)"$/, '$1') : null;
      if (into && !isAbsolute(into)) bad('not_absolute', `Use a full path for the folder to clone into (got "${into}")`);
      path = resolve(into ?? defaultCloneParent(userHome ? { home: userHome } : {}), id);
      if (overlaps(vault, path)) bad('refused', 'This folder is your main vault, inside it or around it: a second brain needs its own folder.');
      if (home && overlaps(home, path)) bad('refused', 'A brain you edit cannot live inside the Cairn home (~/.cairn). Pick another folder to clone into.');
      if (existsSync(path) && (!statSync(path).isDirectory() || readdirSync(path).length > 0)) throw new HubError(409, 'exists', `${path} already exists. If it is already a clone, choose "An existing folder" instead; else pick another name or folder.`);
      const other = registeredAt(vault, path);
      if (other) throw new HubError(409, 'exists', `This folder is already registered as ${other.id}.`);
      folderKind = 'working-copy';
      notes.push(`Cairn clones ${url}${ref ? ` (branch ${ref})` : ''} into ${path} as a normal git clone you edit. It is pulled fast-forward only ("Pull connected brains"), never over your changes, and pushed only when you ask (its Backup tab). Git signs in with your credential manager; Cairn never asks for or stores a password or token.`);
    } else {
      try {
        path = managedBrainPath(id, { home: home ?? undefined });
      } catch (error) {
        bad('refused', error.message);
      }
      if (existsSync(path)) throw new HubError(409, 'exists', `${path} already exists (an earlier clone). Remove that folder or pick another id.`);
      folderKind = 'clone';
      notes.push(`Cairn clones ${url}${ref ? ` at ${ref}` : ''} into ${path}, read-only: it never pushes and never edits it. Git signs in with your credential manager; Cairn never asks for or stores a password.`);
    }
    if (format === 'auto') notes.push('Its format is checked after the clone: a repository that does not follow Cairn\'s format is registered as a foreign brain (read-only, limited support).');
  } else {
    path = folderPath(body.path);
    if (overlaps(vault, path)) bad('refused', 'This folder is your main vault, inside it or around it: a second brain needs its own folder.');
    if (home && overlaps(home, path)) bad('refused', 'A brain cannot live inside the Cairn home (~/.cairn), nor contain it. Pick another folder.');
    const other = registeredAt(vault, path);
    if (other) throw new HubError(409, 'exists', `This folder is already registered as ${other.id}.`);
  }

  if (create) {
    if (format === 'foreign') bad('invalid_arguments', 'a brain made from a template is a Cairn brain; format foreign is for a folder that already exists');
    format = 'cairn';
    const available = availableTemplateIds({ home });
    if (!available.includes(templateId)) bad('invalid_arguments', `Unknown brain template ${templateId}; pick one of ${available.join(', ')}`);
    const composed = composeTemplate(templateId, { home });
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
  } else if (!clone) {
    if (body.git) bad('invalid_arguments', 'git applies only to a new brain made from a template');
    if (!existsSync(path)) bad('not_found', `No folder at ${path}. To start a new brain there, choose "A new brain from a template".`);
    if (!statSync(path).isDirectory()) bad('not_a_folder', `${path} is a file, not a folder.`);
    if (readdirSync(path).length === 0) bad('empty_folder', `${path} is empty. To start a new brain there, choose "A new brain from a template".`);
    const found = formatOf(path, askedFormat);
    format = found.format;
    if (format === 'cairn' && !looksLikeBrain(path)) {
      bad('not_a_vault', `${path} does not look like a brain: it has no _brain or .obsidian folder${askedFormat === 'cairn' ? '. Register it as a foreign brain (format foreign) to read it as it is.' : ' and no Markdown page.'}`);
    }
    if (format === 'foreign') {
      folderKind = 'foreign';
      if (found.reason) notes.push(`Registered as foreign because ${found.reason}.`);
    } else {
      folderKind = existsSync(join(path, '_brain', 'config.json')) ? 'cairn' : 'obsidian';
      const own = readCard(path);
      card = own.card;
      for (const problem of own.problems) notes.push(`its card: ${problem}`);
      if (!card) notes.push('This brain has no card (_brain/card.json): Cairn opens it only when you name it, or switch to it here. `cairn brain card --brain <id> --suggest` proposes one.');
    }
    if (existsSync(join(path, '.git'))) notes.push('This folder is a git clone: its location is recorded as git.');
  }

  const foreign = format === 'foreign';
  if (format !== 'foreign' && classificationAsked) bad('invalid_arguments', 'classification applies to a foreign brain only: a Cairn brain labels each note');
  const kind = choice(body, 'kind', KINDS, clone && !editable ? 'team' : 'own');
  const access = choice(body, 'access', ACCESS, create ? 'write' : 'read');
  if (access === 'write' && (foreign || (clone && !editable))) bad('refused', foreign ? 'A foreign brain (not Cairn-native) is read-only: Cairn never writes to it.' : 'A brain cloned by Cairn is read-only: edit it in its own repository.');
  const policy = choice(body, 'policy', POLICIES, 'auto');
  const privacyAsked = body.privacyCeiling === undefined || body.privacyCeiling === null || body.privacyCeiling === '' ? null : choice(body, 'privacyCeiling', PRIVACY_LEVELS, null);
  const privacyCeiling = privacyAsked ?? (foreign ? FOREIGN_DEFAULTS.privacy : card?.privacyCeiling ?? 'orange');
  const encryption = choice(body, 'encryption', ENCRYPTIONS, card?.encryption ?? 'none');
  let repo;
  if (!clone && body.repo !== undefined && body.repo !== null && body.repo !== '') {
    if (typeof body.repo !== 'string' || body.repo.length > 1024 || /\s/.test(body.repo.trim()) || !body.repo.trim()) bad('invalid_arguments', 'repo must be a repository address without spaces');
    repo = body.repo.trim();
    if (/^[a-z][a-z0-9+.-]*:\/\/[^/@\s]+:[^/@\s]+@/i.test(repo)) bad('refused', 'Refused: the repository address holds a password. Give it without credentials; git signs in with your credential manager.');
  }
  if (clone) repo = url;
  const git = create && body.git === true;
  const isGit = clone || git || Boolean(repo) || (!create && existsSync(join(path, '.git')));
  const location = choice(body, 'location', LOCATIONS.filter((l) => l !== 'remote'), encryption !== 'none' && isGit ? 'encrypted-git' : isGit ? 'git' : 'local');
  if (location === 'encrypted-git' && encryption === 'none') bad('invalid_arguments', 'An encrypted-git brain needs an encryption (git-crypt, sops, age or other).');
  const entry = {
    id, kind, access, path, location, policy, privacyCeiling, encryption, ...(repo ? { repo } : {}),
    ...(foreign ? { format: 'foreign', classification: classificationAsked ?? FOREIGN_DEFAULTS.classification } : {}),
    ...(clone && !editable ? { managed: true, ...(ref ? { ref } : {}) } : {}),
  };
  if (foreign) {
    notes.push(...foreignNotes(id, foreignProfile(entry)));
    if (!clone) {
      const described = { ...entry };
      const adaptation = describeForeignBrain(described, { adapt: featureOn('brain-adaptation', { home }) });
      card = described.card;
      if (adaptation) notes.push(adaptationSentence(adaptation));
    }
  }
  if (privacyCeiling === 'red' && policy === 'auto' && !foreign) notes.push('This brain may hold privacy-red notes: a model opens it only when it is named, whatever its policy.');
  if (location === 'git' && privacyCeiling === 'red' && encryption === 'none' && !foreign && (!clone || editable)) notes.push('Privacy-red notes in a git repository without encryption leave this machine in clear when you push.');

  let owner = typeof body.owner === 'string' && body.owner.trim() ? body.owner.trim().slice(0, 80) : null;
  if (!owner) {
    try {
      owner = loadVaultConfig(vault).owner ?? null;
    } catch {
      owner = null;
    }
  }
  owner = owner && owner !== 'unknown' ? owner : 'me';

  const q = (value) => `"${value}"`;
  const labels = `--kind ${kind} --access ${access} --policy ${policy}${privacyAsked || !clone ? ` --privacy-ceiling ${privacyCeiling}` : ''}${encryption !== 'none' ? ` --encryption ${encryption}` : ''}`;
  const formatFlags = foreign ? ` --format foreign --classification ${entry.classification}` : clone && askedFormat !== 'auto' ? ` --format ${askedFormat}` : '';
  const commands = clone
    ? [`cairn brain brains add ${id} --git ${url}${ref ? ` --ref ${ref}` : ''}${editable && body.into ? ` --into ${q(path.slice(0, -id.length - 1))}` : ''} ${labels}${formatFlags}`]
    : [
      ...(create ? [`cairn init --template ${templateId} --vault ${q(path)} --owner ${q(owner)}${git ? ' --git' : ''}`] : []),
      `cairn brain brains add ${id} --path ${q(path)} ${labels} --location ${location}${repo ? ` --repo ${repo}` : ''}${formatFlags}`,
    ];
  const writes = [
    ...(clone ? [`${path} (${editable ? 'a git clone you edit' : 'a read-only clone'} of ${url}${ref ? ` at ${ref}` : ''})`] : []),
    ...(create ? [`${path} (${template.files.size} files from the ${templateId} template${git ? ', and git init' : ''})`] : []),
    ...(git && repo ? [`${path}/.git/config (remote origin = ${repo})`] : []),
    `${brainsRegistryPath(vault)} (a line for ${id}${foreign ? ', with its card' : ''})`,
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
    mode: create ? 'create' : editable ? 'clone-edit' : clone ? 'clone' : 'register',
    folderKind,
    format: clone && askedFormat === 'auto' ? 'auto' : format,
    foreign,
    owner,
    template: template ? { id: template.id, ref: templateId, title: template.title, version: template.version, files: template.files.size, zones: card.zones?.length ?? 0 } : null,
    card: cardSummary(card, null),
    entry,
    git,
    ...(clone ? { url, ref, privacyAsked, classificationAsked } : {}),
    commands,
    command: commands.join(' && '),
    writes,
    next,
    notes,
  };
}

/** Do what brainAddPlan said: clone or create when asked, then register. */
export async function applyBrainAdd(plan, { vault, home, git: gitSeam } = {}) {
  const notes = [...plan.notes];
  const entry = { ...plan.entry };
  if (plan.mode === 'clone-edit') {
    let cloned;
    try {
      cloned = await cloneWorkingCopy({ url: plan.url, ref: plan.ref ?? null, path: plan.path, ...(gitSeam ? { git: gitSeam } : {}) });
    } catch (error) {
      throw new HubError(error.code === 'repo-auth' || error.code === 'repo-network' ? 502 : 409, 'clone_failed', String(error.message), error.hint ? { hint: error.hint } : {});
    }
    if (plan.format === 'auto') {
      const detected = formatOf(cloned.path, 'auto');
      if (detected.format === 'foreign') {
        // Pages Cairn does not know how to label: read-only and fail closed, like any foreign brain.
        Object.assign(entry, { format: 'foreign', access: 'read', classification: plan.classificationAsked ?? FOREIGN_DEFAULTS.classification, privacyCeiling: plan.privacyAsked ?? FOREIGN_DEFAULTS.privacy });
        notes.push(`Registered as foreign, read-only, because ${detected.reason}. The clone stays a normal git clone you can edit yourself.`, ...foreignNotes(plan.id, foreignProfile(entry)));
      } else if (!plan.privacyAsked) {
        entry.privacyCeiling = readCard(cloned.path).card?.privacyCeiling ?? entry.privacyCeiling;
      }
    }
  }
  if (plan.mode === 'clone') {
    let cloned;
    try {
      cloned = cloneBrain({ id: plan.id, url: plan.url, ref: plan.ref ?? undefined, ...(home ? { home } : {}), ...(gitSeam ? { git: gitSeam } : {}) });
    } catch (error) {
      throw new HubError(409, 'clone_failed', String(error.message));
    }
    entry.path = cloned.path;
    entry.commit = cloned.commit;
    if (plan.format === 'auto') {
      const detected = formatOf(cloned.path, 'auto');
      if (detected.format === 'foreign') {
        entry.format = 'foreign';
        entry.classification = plan.classificationAsked ?? FOREIGN_DEFAULTS.classification;
        entry.privacyCeiling = plan.privacyAsked ?? FOREIGN_DEFAULTS.privacy;
        notes.push(`Registered as foreign because ${detected.reason}.`, ...foreignNotes(plan.id, foreignProfile(entry)));
      } else if (!plan.privacyAsked) {
        entry.privacyCeiling = readCard(cloned.path).card?.privacyCeiling ?? 'orange';
      }
    }
  }
  if (plan.mode === 'create') {
    const composed = composeTemplate(plan.template.ref ?? plan.template.id, { home });
    if (existsSync(plan.path) && readdirSync(plan.path).length > 0) throw new HubError(409, 'refused', 'Refused: the folder is no longer empty; preview again.');
    materializeTemplate(composed, plan.path, { owner: plan.owner, record: true });
    if (plan.git) {
      try {
        safeGit(null, ['init', '--quiet', '--', plan.path]);
        if (plan.entry.repo) safeGit(plan.path, ['remote', 'add', '--', 'origin', assertNotOption(plan.entry.repo, 'repository address')], { check: false });
      } catch (error) {
        notes.push(`git could not be set up in the new brain (${error.message.split('\n')[0]}); run git init there yourself`);
      }
    }
  }
  if (entry.format === 'foreign') {
    const adaptation = describeForeignBrain(entry, { adapt: featureOn('brain-adaptation', { home }) });
    if (adaptation && plan.mode !== 'register') notes.push(adaptationSentence(adaptation));
  }
  else {
    const { card } = readCard(entry.path);
    if (card) entry.card = card;
  }
  const { brain, file } = upsertBrain(entry, vault);
  return {
    result: {
      id: brain.id, path: brain.path, created: plan.mode === 'create', cloned: plan.mode === 'clone' || plan.mode === 'clone-edit', editable: plan.mode === 'clone-edit' && brain.access === 'write', ...(brain.commit ? { commit: brain.commit } : {}),
      format: brain.format ?? 'cairn', registry: file, next: plan.next,
    },
    notes,
  };
}

/** What unregistering a brain changes: one registry line, and the active brain when it was this one. */
export function brainRemovePlan(id, { vault, activeId }) {
  if (id === OWN_BRAIN) bad('refused', 'Your main vault cannot be removed from the hub; connect another one in Setup instead.');
  const brain = loadBrains(vault).brains.find((entry) => entry.id === id);
  if (!brain) throw new HubError(404, 'not_found', `Brain not registered: ${id}`);
  if (brain.kind === 'pack') bad('refused', `${id} comes with the pack ${brain.pack}: it leaves with the pack (cairn pack remove ${brain.pack}), or set it to open only when named in its Settings.`);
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

/* ---------- Brain settings: what a brain is about (its card) and how Cairn treats it (its registry line) ---------- */

const CARD_FIELDS = ['scope', 'topics', 'vocabulary', 'languages'];
const REGISTRY_FIELDS = ['policy', 'privacyCeiling', 'encryption', 'privateNotes', 'access', 'kind'];
const MAX_WORDS = 200;

function wordsOf(value, key) {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,\n]/) : null;
  if (!list) bad('invalid_arguments', `${key} must be a list of words or a comma-separated text`);
  const words = [...new Set(list.map((word) => String(word).trim()).filter(Boolean))];
  if (words.length > MAX_WORDS) bad('invalid_arguments', `${key} holds ${words.length} entries; ${MAX_WORDS} at most`);
  if (words.some((word) => word.length > 80)) bad('invalid_arguments', `each entry of ${key} is 80 characters at most`);
  return words;
}

/**
 * Check a brain-settings request and say what it would change, without writing anything.
 *   scope, topics, vocabulary, languages      the card: written into the brain (_brain/card.json) when Cairn may
 *                                             write there, else kept in the registry's copy (foreign, cloned, read-only)
 *   policy, privacyCeiling, encryption, privateNotes, access  the registry line (policy and access not for your
 *                                             main vault: it is always opened first; its other rules live in its card)
 */
export function brainSettingsPlan(body, { vault, home = null }) {
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  const brain = knownBrains(vault).find((entry) => entry.id === id);
  if (!brain) throw new HubError(404, 'not_found', `No brain named ${id || '(none)'}.`);
  const given = Object.keys(body).filter((key) => [...CARD_FIELDS, ...REGISTRY_FIELDS, 'collaboration', 'sharesHere'].includes(key) && body[key] !== undefined && body[key] !== null);
  if (!given.length) bad('invalid_arguments', `nothing to change: give one of ${[...CARD_FIELDS, ...REGISTRY_FIELDS, 'collaboration', 'sharesHere'].join(', ')}`);

  const registryChange = {};
  for (const key of REGISTRY_FIELDS.filter((k) => given.includes(k))) {
    if (brain.own && (key === 'policy' || key === 'access' || key === 'kind')) bad('refused', `Your main vault has no ${key} to set: Cairn always reads it first, with every note it holds.`);
    if (key === 'kind' && brain.kind === 'pack') bad('refused', 'A brain that comes with a pack keeps the kind pack: it goes away with its pack.');
    // kind: a word Cairn does not define ("sibling", written by a pack or an agent) is changed to one it does.
    const list = { policy: POLICIES, privacyCeiling: PRIVACY_LEVELS, encryption: ENCRYPTIONS, privateNotes: PRIVATE_NOTE_RULES, access: ACCESS, kind: KINDS }[key];
    registryChange[key] = choice(body, key, list, brain[key] ?? brain.card?.[key]);
  }
  if (registryChange.access === 'write' && (brain.managed || brain.format === 'foreign')) {
    bad('refused', brain.managed ? 'A brain cloned by Cairn is read-only: edit it in its own repository.' : 'A foreign brain (not Cairn-native) is read-only: Cairn never writes to it.');
  }

  const cardChange = {};
  if (given.includes('scope')) {
    if (typeof body.scope !== 'string' || body.scope.length > 400) bad('invalid_arguments', 'scope must be one or two sentences (400 characters at most)');
    cardChange.scope = body.scope.trim();
  }
  for (const key of ['topics', 'vocabulary', 'languages'].filter((k) => given.includes(k))) cardChange[key] = wordsOf(body[key], key);
  if (cardChange.languages && cardChange.languages.some((code) => !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/i.test(code))) bad('invalid_arguments', 'languages are codes such as fr, en or zh');

  const reachable = brain.state?.reachable && brain.path;
  const writable = brain.own || (reachable && brain.access === 'write' && !brain.managed && brain.format !== 'foreign');
  const before = brain.card ?? null;
  let cardTarget = null;
  let nextCard = null;
  const notes = [];
  if (Object.keys(cardChange).length || registryChange.privacyCeiling || registryChange.encryption || registryChange.privateNotes) {
    const base = before ?? (reachable ? suggestCard(brain.path, { foreign: brain.format === 'foreign' ? foreignProfile(brain) : null, name: brain.id }).card : { scope: '', topics: [], vocabulary: [], languages: [] });
    nextCard = {
      ...base, ...cardChange,
      ...(registryChange.privacyCeiling ? { privacyCeiling: registryChange.privacyCeiling } : {}),
      ...(registryChange.encryption ? { encryption: registryChange.encryption } : {}),
      ...(registryChange.privateNotes ? { privateNotes: registryChange.privateNotes } : {}),
    };
    cardTarget = writable && reachable ? 'brain' : 'registry';
    if (!before) notes.push('This brain had no card: the one written starts from what Cairn found in its notes, with your changes on top.');
    if (cardTarget === 'registry') notes.push(brain.managed || brain.format === 'foreign' ? 'Cairn never writes into this brain: its card is kept in the registry.' : 'This brain is read-only for Cairn: its card is kept in the registry, not written into the brain.');
  }
  if (registryChange.policy === 'auto' && (registryChange.privacyCeiling ?? brain.privacyCeiling) === 'red') notes.push('A brain that may hold privacy-red notes is opened by an agent only when named, whatever its policy.');
  const rule = registryChange.privateNotes ?? brain.privateNotes ?? brain.card?.privateNotes ?? 'auto';
  if ((registryChange.privacyCeiling ?? brain.privacyCeiling) === 'red' && (registryChange.encryption ?? brain.encryption ?? 'none') === 'none' && ['git', 'encrypted-git'].includes(brain.location)) {
    notes.push(rule === 'local' ? 'Privacy-red notes stay on this computer: a push leaves them out.'
      : rule === 'block' ? 'Privacy-red notes in a git brain without encryption are refused at push time: Commit and push will stop on them.'
        : 'Privacy-red notes are pushed only to a repository nobody else can read (checked at each push); otherwise you choose to keep them here.');
  }
  const diff = [];
  // How its people work on it lives in the brain (_brain/config.json); sending by itself is chosen on this
  // computer, for this brain. Choosing Shared chooses both.
  const sharing = { mode: null, here: null };
  if (given.includes('collaboration') || given.includes('sharesHere')) {
    const was = brain.path ? collaborationOf(brain.path) : 'solo';
    const wasHere = Boolean(home && brain.path) && sharedHere(home, brain.path) && readMaintenanceConfig(home).jobs['brains-share'].enabled;
    const wanted = given.includes('collaboration') ? choice(body, 'collaboration', COLLABORATIONS, was) : was;
    if (given.includes('sharesHere') && typeof body.sharesHere !== 'boolean') bad('invalid_arguments', 'sharesHere must be true or false');
    const here = wanted === 'shared' && (body.sharesHere ?? (wanted !== was ? true : wasHere));
    if (body.sharesHere && wanted !== 'shared') bad('refused', 'Only a brain set to Shared is sent by itself.');
    const refused = brain.state?.reachable ? sharedRefusal(brain) : 'it is not on this computer';
    if (refused && (wanted !== was || here !== wasHere)) bad('refused', `This brain cannot be changed here: ${refused}.`);
    if (wanted !== was) {
      sharing.mode = wanted;
      diff.push({ field: 'collaboration', before: was, after: wanted });
      notes.push(wanted === 'shared' ? 'Each person gets a journal of their own per day. The others turn sharing on themselves, on their computer.'
        : 'New entries go back to one journal per day, and nothing is sent by itself any more. The journals already written stay.');
    }
    if (here !== wasHere) {
      sharing.here = here;
      diff.push({ field: 'sharesHere', before: wasHere, after: here });
      if (here) {
        notes.push('Every hour, Cairn commits what is in this folder under your name, merges the notes of the others and pushes. Every file goes, pictures and PDFs included: Cairn looks for secrets in text only. Privacy-red notes and ignored files stay here.');
        const waiting = brainGitState(brain.path).changes?.map((change) => change.path) ?? [];
        if (waiting.length) notes.push(`Not saved yet, so sent by the first run (private notes excepted): ${waiting.slice(0, 8).join(', ')}${waiting.length > 8 ? `, and ${waiting.length - 8} more` : ''}.`);
      }
    }
  }
  for (const key of Object.keys(registryChange)) {
    const was = brain[key] ?? before?.[key] ?? null;
    if (registryChange[key] !== was) diff.push({ field: key, before: was, after: registryChange[key] });
  }
  for (const key of Object.keys(cardChange)) {
    const was = before ? before[key] : null;
    if (JSON.stringify(was) !== JSON.stringify(cardChange[key])) diff.push({ field: key, before: was ?? null, after: cardChange[key] });
  }
  const cardFile = cardTarget === 'brain' ? join(brain.path, '_brain', 'card.json') : null;
  const writes = [
    ...(sharing.mode ? [join(brain.path, '_brain', 'config.json')] : []),
    ...(cardFile && nextCard ? [cardFile] : []),
    ...(sharing.here !== null ? ['~/.cairn/hub/shared-brains.json (the brains this computer shares by itself)'] : []),
    ...(sharing.here ? ['~/.cairn/hub/maintenance.json (Share team brains: on)'] : []),
    ...(!brain.own && (Object.keys(registryChange).length || nextCard) ? [`${brainsRegistryPath(vault)} (the line for ${id})`] : []),
  ];
  return {
    id, own: Boolean(brain.own), path: brain.path ?? null, diff, unchanged: diff.length === 0,
    registry: registryChange, card: nextCard, cardTarget, cardFile, sharing, writes, notes,
    command: diff.length && diff.every((change) => ['collaboration', 'sharesHere'].includes(change.field))
      ? (sharing.mode || sharing.here ? `cairn brain sync${brain.own ? '' : ` --brain ${id}`} --mode ${sharing.mode ?? 'shared'}` : null)
      : brain.own ? `cairn brain card --write (edit _brain/card.json)` : `cairn brain card --brain ${id} --write`,
  };
}

/** Do what brainSettingsPlan said. */
export function applyBrainSettings(plan, { vault, home = null }) {
  if (plan.sharing.mode) setCollaboration(plan.path, plan.sharing.mode);
  if (plan.sharing.here !== null && home) {
    shareHere(home, plan.path, plan.sharing.here);
    if (plan.sharing.here) writeMaintenanceJob(home, 'brains-share', { enabled: true });
  }
  let card = plan.card;
  if (card && plan.cardTarget === 'brain') {
    try {
      card = writeCard(plan.path, card);
    } catch (error) {
      throw new HubError(409, 'refused', `The card was not written: ${error.message}`);
    }
  }
  if (!plan.own) {
    const entry = loadBrains(vault).brains.find((brain) => brain.id === plan.id);
    if (!entry) throw new HubError(409, 'refused', `Refused: ${plan.id} was removed meanwhile; preview again.`);
    try {
      upsertBrain({ ...entry, ...plan.registry, ...(card ? { card } : {}) }, vault);
    } catch (error) {
      throw new HubError(409, 'refused', `Refused: ${error.message}`);
    }
  }
  return { id: plan.id, changed: plan.diff.map((change) => change.field), cardTarget: plan.cardTarget };
}

/** GET /api/brain/route?q=: which brains an agent would open for this question, and why the others stay closed. */
export function brainRouteView(vault, question) {
  const q = String(question ?? '').trim().slice(0, 300);
  if (!q) return { question: '', selected: [], confirm: [], skipped: [], unreachable: [] };
  const { brains, missingRequired, unknown, ok, ...route } = routeQuestion(vault, q, { surface: 'mcp' });
  return { question: q, ...route };
}

/**
 * brain-relink: point a registered brain whose folder moved at its new folder. Registration only: the
 * folder and its notes are not touched. `path` is the new folder (absolute); it must not be another brain.
 */
export function brainRelinkPlan(body, { vault, home = null }) {
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  if (!BRAIN_ID_PATTERN.test(id)) bad('invalid_arguments', 'id must be a registered brain id');
  if (typeof body.path !== 'string' || !body.path.trim() || body.path.length > MAX_PATH || body.path.includes('\0')) bad('invalid_arguments', 'path must be the full path of the brain’s new folder');
  const given = body.path.trim().replace(/^"(.*)"$/, '$1');
  if (!isAbsolute(given)) bad('not_absolute', `Use the full path (got "${given}")`);
  const to = resolve(given);
  if (!existsSync(to) || !statSync(to).isDirectory()) bad('not_found', `No folder at ${to}.`);
  // Same answer (409 refused) as relinkBrain gives, checked here on real paths first.
  if (overlaps(vault, to)) throw new HubError(409, 'refused', 'Refused: this folder is your main vault, inside it or around it: a brain needs its own folder.');
  if (home && overlaps(home, to)) throw new HubError(409, 'refused', 'Refused: a brain cannot live inside the Cairn home (~/.cairn), nor contain it. Pick another folder.');
  const elsewhere = loadBrains(vault).brains.find((brain) => brain.id !== id && brain.path && samePlace(brain.path, to));
  if (elsewhere) throw new HubError(409, 'exists', `This folder is already registered as ${elsewhere.id}.`);
  const entry = loadBrains(vault).brains.find((brain) => brain.id === id);
  if (!entry) throw new HubError(404, 'not_found', `No brain named ${id}.`);
  if (entry.url || entry.managed) bad('refused', `${id} is ${entry.url ? 'URL-backed' : 'a clone Cairn manages (update it instead)'}: it is not linked to a folder you move.`);
  const match = findMovedBrain(entry, { roots: [dirname(to)], evenIfPresent: true, taken: takenFolders(vault, loadBrains(vault).brains.filter((b) => b.id !== id)) })
    .find((candidate) => relative(candidate.path, to) === '');
  const notes = [];
  if (entry.path && existsSync(entry.path)) notes.push(`${entry.path} is still there: after this, Cairn reads ${to} instead.`);
  if (!match) notes.push('Cairn cannot tell that this folder is the same brain (no matching vault_id, repository or name): check it is the right one.');
  else if (!match.strong) notes.push('Same folder name only: check it is the right brain.');
  return {
    id, from: entry.path ?? null, to, match: match?.match ?? null,
    writes: [`${brainsRegistryPath(vault)} (the line for ${id})`], notes,
    command: `cairn brain brains relink ${id} --path "${to}" --apply`,
  };
}

export function applyBrainRelink(plan, { vault }) {
  try {
    return relinkBrain(vault, plan.id, plan.to);
  } catch (error) {
    throw new HubError(409, 'refused', `Refused: ${error.message}`);
  }
}

/**
 * brain-adopt: a registered brain that does not follow Cairn's format becomes a Cairn brain in place
 * (core/brain/adopt.mjs): two files in its _brain folder, no note changed. `privacyCeiling` and
 * `classification` are the floor for its older notes (red and confidential when not given).
 */
export function brainAdoptPlan(body, { vault }) {
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  const entry = loadBrains(vault).brains.find((brain) => brain.id === id);
  if (!entry) throw new HubError(404, 'not_found', `No brain named ${id || '(none)'}.`);
  if (entry.managed || entry.url) bad('refused', `${id} is ${entry.managed ? 'a read-only clone Cairn keeps in step with its repository: adopt it in that repository' : 'URL-backed'}.`);
  if (!entry.path || !existsSync(entry.path)) bad('refused', `${id} is not on this computer.`);
  const privacy = choice(body, 'privacyCeiling', PRIVACY_LEVELS, entry.privacyCeiling ?? null);
  const classification = choice(body, 'classification', CLASSIFICATIONS, entry.classification ?? null);
  let owner = 'unknown';
  try { owner = loadVaultConfig(vault).owner; } catch { owner = 'unknown'; }
  let plan;
  try {
    plan = adoptPlan(entry.path, { id, owner, privacy, classification, adaptation: entry.adaptation ?? null });
  } catch (error) {
    bad('refused', error.message);
  }
  return { ...plan, id, writes: [...plan.writes, `${brainsRegistryPath(vault)} (the line for ${id})`], command: `cairn brain brains adopt ${id}${privacy ? ` --privacy-ceiling ${privacy}` : ''}${classification ? ` --classification ${classification}` : ''} --apply` };
}

export function applyBrainAdopt(plan, { vault }) {
  let result;
  try {
    result = applyAdopt(plan);
  } catch (error) {
    throw new HubError(409, 'refused', `Refused: ${error.message}`);
  }
  const entry = loadBrains(vault).brains.find((brain) => brain.id === plan.id);
  if (entry) {
    const { format: _format, adaptation: _adaptation, ...rest } = entry;
    upsertBrain({ ...rest, privacyCeiling: plan.legacy.privacy, classification: plan.legacy.classification, card: result.card }, vault);
  }
  return { id: plan.id, vaultId: result.vaultId, written: result.written };
}

/**
 * brain-adaptation: which fields of a foreign brain Cairn reads. One line of the brains registry, nothing in the
 * brain. `now` is how Cairn would read it with what is kept, `after` with the asked fields on top.
 */
export function brainAdaptationPlan(id, map, { before, now, after, vault }) {
  const kept = normalizeAdaptation(before.adaptation)?.fields ?? {};
  const wanted = after.card.stored.fields;
  const percent = (card, role) => (card.pages.measured ? Math.round((card.read[role] / card.pages.measured) * 100) : 0);
  const diff = ADAPTED_ROLES.filter((role) => (kept[role] ?? null) !== (wanted[role] ?? null))
    .map((role) => ({ role, before: kept[role] ?? null, after: wanted[role] ?? null }));
  const flags = Object.entries(map).map(([role, field]) => ` --map ${role}=${field ?? ''}`).join('');
  return {
    id, diff, unchanged: !after.changed,
    read: ADAPTED_ROLES.map((role) => ({ role, before: percent(now, role), after: percent(after.card, role) })),
    limits: after.card.limits.filter(({ id: limit }) => limit.startsWith('empty-')).map(({ text }) => text),
    writes: after.changed ? [`${brainsRegistryPath(vault)} (the line for ${id})`] : [],
    notes: ['Nothing is written into the brain itself.', ...(after.changed ? ['Its card (what it holds, its words) is suggested again from these fields, unless somebody edited it.'] : [])],
    command: `cairn brain adaptation ${id}${flags} --write`,
  };
}

export function applyBrainAdaptation(id, card, { vault }) {
  try {
    return keepAdaptation(vault, id, card);
  } catch (error) {
    throw new HubError(409, 'refused', `Refused: ${error.message}`);
  }
}
