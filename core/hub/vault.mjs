import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { applyCarry, carryPlan, loadBrains } from '../brain/brains.mjs';
import { readUserConfig, userConfigPath, withUserConfigLock } from '../config/user-config.mjs';
import { writeFileAtomic } from '../fs/atomic.mjs';
import { HubError } from './util.mjs';
import { isInside } from '../security/real-path.mjs';
import { git as safeGit } from '../security/git.mjs';

const MAX_PATH = 1024;
const bad = (code, message) => { throw new HubError(400, code, message); };

const inside = (root, path) => isInside(root, path, { allowEqual: true });

/**
 * Check a folder the person wants as their brain. Returns { path, kind, notes } where kind is
 * 'cairn' (has _brain/config.json), 'obsidian' (has .obsidian) or 'empty'. Anything else is refused:
 * a folder that does not exist, a file, a relative path, the Cairn home itself, or a folder with other content.
 */
export function inspectVaultFolder(raw, { home } = {}) {
  if (typeof raw !== 'string' || !raw.trim()) bad('invalid_arguments', 'path is required: the full path of your Obsidian vault or of an empty folder');
  const given = raw.trim().replace(/^"(.*)"$/, '$1');
  if (given.length > MAX_PATH) bad('invalid_arguments', `path is limited to ${MAX_PATH} characters`);
  if (given.includes('\0')) bad('invalid_arguments', 'path contains a NUL character');
  if (!isAbsolute(given)) bad('not_absolute', `Use the full path, for example ${process.platform === 'win32' ? 'C:\\Users\\you\\Documents\\brain' : process.platform === 'darwin' ? '/Users/you/Documents/brain' : '/home/you/Documents/brain'} (got "${given}")`);
  const path = resolve(given);
  if (!existsSync(path)) bad('not_found', `No folder at ${path}. Create it first, or check the spelling.`);
  if (!statSync(path).isDirectory()) bad('not_a_folder', `${path} is a file, not a folder.`);
  if (home && (inside(resolve(home), path) || inside(path, resolve(home)))) bad('refused', 'The brain cannot live inside the Cairn home (~/.cairn), nor contain it. Pick another folder.');
  const entries = readdirSync(path);
  if (existsSync(join(path, '_brain', 'config.json'))) return { path, kind: 'cairn', notes: [] };
  if (existsSync(join(path, '.obsidian'))) return { path, kind: 'obsidian', notes: ['This Obsidian vault has no Cairn layout yet: the team adds _brain/ and its folders when it writes its first note.'] };
  if (entries.length === 0) return { path, kind: 'empty', notes: ['The folder is empty: the team will write its first notes there. Open it as a vault in Obsidian to read them.'] };
  return bad('not_a_vault', `${path} does not look like a brain: it has no .obsidian or _brain folder and is not empty. Pick your Obsidian vault, or an empty folder.`);
}

function readConfig(home, env) {
  let config;
  try {
    config = readUserConfig({ home, env });
  } catch (error) {
    throw new HubError(409, 'config_unreadable', `The Cairn config ${userConfigPath(home, env)} cannot be read (${error.reason ?? error.message}); fix or remove it, then try again.`);
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new HubError(409, 'config_unreadable', `The Cairn config ${userConfigPath(home, env)} is not a JSON object; fix or remove it, then try again.`);
  return config;
}

/** What connecting `path` changes in the Cairn config, without writing anything. */
export function vaultPlan(raw, { home, env = process.env } = {}) {
  const folder = inspectVaultFolder(raw, { home });
  const configFile = userConfigPath(home, env);
  const config = readConfig(home, env);
  const before = typeof config.vault === 'string' ? config.vault : null;
  const notes = [...folder.notes];
  if (env.CAIRN_BRAIN) notes.push(`CAIRN_BRAIN is set (${env.CAIRN_BRAIN}); it wins over the config when the hub or the CLI starts. Remove it to use this folder everywhere.`);
  const carry = carryPlan({ from: before, to: folder.path, env });
  notes.push(...carryNotes(carry, before));
  return { path: folder.path, kind: folder.kind, configFile, before, after: folder.path, unchanged: before !== null && resolve(before) === folder.path, carry: carrySummary(carry), notes };
}

/** What a change of main vault does to the other brains, in a sentence or two. */
export function carryNotes(carry, before) {
  if (carry.problem) return [`Your other brains are not carried over: ${carry.problem}.`];
  const others = carry.carry.filter((entry) => entry !== carry.previous).length;
  const out = [];
  if (others) out.push(`${others === 1 ? '1 brain' : `${others} brains`} you had connected stay${others === 1 ? 's' : ''} connected${carry.source === 'copy' ? ' (from this computer’s copy of the list: the old main vault cannot be read)' : ''}.`);
  if (carry.previous) out.push(`${before} stays in your brains as “${carry.previous.id}”${existsSync(before) ? '' : ' (not found now: it comes back when its folder does)'}.`);
  return out;
}

const carrySummary = (carry) => ({ brains: carry.carry.map(({ id }) => id), previous: carry.previous?.id ?? null, source: carry.source, problem: carry.problem ?? null });

/**
 * Write config.vault safely: every other key is kept as it is, under config.json's lock (the CLI and the MCP
 * server write it too), through a temporary file renamed over the old one (never half-written), and the
 * previous value is returned for undo.
 */
export function writeVaultConfig(path, { home, env = process.env } = {}) {
  const configFile = userConfigPath(home, env);
  return withUserConfigLock({ home, env }, () => {
    const config = readConfig(home, env);
    const before = typeof config.vault === 'string' ? config.vault : null;
    // The other brains follow: the list moves to the new main vault (see carryPlan), before the switch.
    let carried = null;
    if (!before || resolve(before) !== resolve(path)) {
      try { carried = applyCarry(carryPlan({ from: before, to: path, env }), path, { env }); } catch { carried = null; }
    }
    // A brain shown before that is now the main vault (or gone from the list) is no longer "the brain shown".
    let listed = null;
    try { listed = new Set(loadBrains(path).brains.map(({ id }) => id)); } catch { listed = null; }
    const keepActive = Boolean(config.activeBrain) && !carried?.dropped?.includes(config.activeBrain) && (listed === null || listed.has(config.activeBrain));
    const next = { ...config, vault: path, ...(config.activeBrain && !keepActive ? { activeBrain: null } : {}) };
    writeFileAtomic(configFile, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    return { configFile, before, after: path, carried: carried ? carrySummary(carried) : null };
  });
}

// ---- The main brain from a git repository (Setup step 3 with "owner/name" or a URL instead of a folder) ----

const repoHubError = (error) => {
  if (error instanceof HubError) return error;
  const code = String(error.code ?? 'repo-failed').replace(/-/g, '_');
  const status = ['repo_auth', 'repo_network', 'repo_failed'].includes(code) ? 502 : code === 'ref_missing' ? 404 : 400;
  return new HubError(status, code, String(error.message ?? error), error.hint ? { hint: error.hint } : {});
};

/**
 * What connecting the brain kept in `body.repo` changes, without writing anything: where it is cloned
 * (`body.into`, default ~/Cairn/brains/<name>), whether this account can read it (git ls-remote, nothing
 * downloaded), the config line, and the "Pull connected brains" job when `keepPulled` (default true).
 * Refusals are HubErrors in plain words: a missing sign-in is repo_auth (502) with what to do.
 */
export async function vaultRepoPlan(body, { home, env = process.env, git, userHome, checkAccess = true } = {}) {
  const { checkRef, checkRepoAccess, cloneTarget, parseRepoInput } = await import('../brain/github-brain.mjs');
  if (body.keepPulled !== undefined && typeof body.keepPulled !== 'boolean') bad('invalid_arguments', 'keepPulled must be true or false');
  const keepPulled = body.keepPulled !== false;
  let repo;
  let ref;
  let target;
  let access = null;
  const seam = git ? { git } : {};
  try {
    repo = parseRepoInput(body.repo);
    ref = checkRef(body.ref) ?? repo.ref;
    target = await cloneTarget(repo, { ...(body.into ? { into: body.into } : {}), ...seam, ...(userHome ? { home: userHome } : {}) });
  } catch (error) {
    throw repoHubError(error);
  }
  if (home && (inside(resolve(home), target.path) || inside(target.path, resolve(home)))) bad('refused', 'The brain cannot live inside the Cairn home (~/.cairn), nor contain it. Pick another folder to clone into.');
  if (checkAccess && !target.reuse) {
    try {
      access = await checkRepoAccess({ url: repo.url, ref, ...seam });
    } catch (error) {
      throw repoHubError(error);
    }
  }
  const configFile = userConfigPath(home, env);
  const config = readConfig(home, env);
  const before = typeof config.vault === 'string' ? config.vault : null;
  const notes = [];
  if (target.reuse) notes.push(`${target.path} is already a clone of ${repo.path}: Cairn connects it and brings it up to date (fast-forward only, never over your changes).`);
  else notes.push(`Cairn clones ${repo.path}${ref ? ` (branch ${ref})` : access?.defaultBranch ? ` (branch ${access.defaultBranch})` : ''} into ${target.path}. It is a normal git clone: open it in Obsidian, edit it, and push from Brains › Backup when you choose. Cairn never pushes on its own.`);
  if (access?.empty) notes.push('The repository is empty: the team writes the first notes, and you push them when you choose.');
  if (repo.fromSsh) notes.push('The SSH address was turned into its https form: git signs in with your credential manager, not an SSH key.');
  notes.push('Git signs in with the account already set up on this computer (your git credential manager). Cairn never asks for, reads or stores a password or token.');
  if (keepPulled) notes.push('"Pull connected brains" is turned on (every 6 hours): it fast-forwards the brain, never when it has changes you have not pushed. Turn it off in Settings › Background jobs.');
  if (env.CAIRN_BRAIN) notes.push(`CAIRN_BRAIN is set (${env.CAIRN_BRAIN}); it wins over the config when the hub or the CLI starts. Remove it to use this brain everywhere.`);
  const writes = [
    ...(target.reuse ? [] : [`${target.path} (a git clone of ${repo.url})`]),
    `${configFile} (vault = ${target.path})`,
    ...(keepPulled ? [`${home ? join(home, 'hub', 'maintenance.json') : '~/.cairn/hub/maintenance.json'} (Pull connected brains on)`] : []),
  ];
  const quote = (value) => (/^[\w@%+=:,./~-]+$/.test(value) ? value : `"${value}"`);
  return {
    mode: 'clone', repo: { url: repo.url, path: repo.path, host: repo.host }, ref: ref ?? null, defaultBranch: access?.defaultBranch ?? null,
    path: target.path, reuse: target.reuse, kind: 'clone', keepPulled,
    configFile, before, after: target.path, unchanged: before !== null && resolve(before) === target.path,
    command: `cairn brain connect ${repo.host === 'github.com' ? repo.path : repo.url}${ref ? ` --ref ${quote(ref)}` : ''}${body.into ? ` --into ${quote(String(body.into))}` : ''}${keepPulled ? '' : ' --no-pull'}`,
    writes, notes,
  };
}

/** Do what vaultRepoPlan said: clone (or reuse and fast-forward), check it holds notes, connect it, keep it pulled. */
export async function applyVaultRepo(plan, { home, env = process.env, git } = {}) {
  const { brainContent, cloneWorkingCopy } = await import('../brain/github-brain.mjs');
  const notes = [];
  let commit = null;
  let branch = null;
  let cloned = false;
  if (!plan.reuse) {
    try {
      ({ commit, branch } = await cloneWorkingCopy({ url: plan.repo.url, ref: plan.ref, path: plan.path, ...(git ? { git } : {}) }));
      cloned = true;
    } catch (error) {
      throw repoHubError(error);
    }
  } else {
    const { fastForward } = await import('./maintenance-work.mjs');
    const pulled = fastForward(plan.path);
    notes.push(pulled.status === 'updated' ? 'Brought up to date from its repository.' : pulled.status === 'unchanged' ? 'Already up to date.' : `Not updated now: ${pulled.reason}.`);
  }
  const content = brainContent(plan.path);
  if (!content) {
    if (cloned) rmSync(plan.path, { recursive: true, force: true });
    throw new HubError(409, 'not_a_vault', `${plan.repo.path} holds no notes (no Markdown page, no _brain or .obsidian folder), so it is not a brain. Check the repository, or add it as a team brain in Brains › Add.`);
  }
  if (content === 'obsidian') notes.push('This Obsidian vault has no Cairn layout yet: the team adds _brain/ and its folders when it writes its first note.');
  if (content === 'markdown') notes.push('These Markdown pages have no Cairn layout yet: the team adds _brain/ when it writes its first note. `cairn brain lint` shows what to fix.');
  const written = writeVaultConfig(plan.path, { home, env });
  if (plan.keepPulled && home) {
    const { writeMaintenanceJob } = await import('./maintenance.mjs');
    writeMaintenanceJob(home, 'brains-pull', { enabled: true });
  }
  return { result: { ...written, kind: content, cloned, repo: plan.repo.url, ...(commit ? { commit } : {}), ...(branch ? { branch } : {}), keepPulled: plan.keepPulled }, notes };
}

// ---- A first brain made here, from a shipped template (the guided setup's "I have no brain yet") ----

const BRAIN_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const DEFAULT_BRAIN_NAME = 'my-brain';

/** `git init` with a `main` branch (older gits have no --initial-branch: the plain form is the fallback). */
export function initBrainRepo(path, { git = safeGit } = {}) {
  try {
    git(null, ['init', '--quiet', '--initial-branch=main', '--', path]);
  } catch (error) {
    if (error.code === 'ENOENT') throw error;
    git(null, ['init', '--quiet', '--', path]);
  }
}

/**
 * What making a new brain from `body.template` and connecting it as the main brain changes, without writing
 * anything: the folder (`body.into`, default ~/Cairn/brains, then `body.name`, default my-brain), the files of
 * the template, a git repository in it (history, and what a backup needs), and the config line. Refused: an
 * unknown template, a name that is not a plain folder name, a folder that already holds something.
 */
export async function vaultCreatePlan(body, { home, env = process.env, userHome } = {}) {
  const { composeTemplate } = await import('../brain/templates/compose.mjs');
  const { availableTemplateIds } = await import('../brain/templates/registry.mjs');
  const { describeTemplate } = await import('../brain/templates/validate.mjs');
  const { defaultCloneParent } = await import('../brain/github-brain.mjs');
  const available = availableTemplateIds({ home });
  if (typeof body.template !== 'string' || !available.includes(body.template)) bad('invalid_arguments', `template must be one of ${available.join(', ')}`);
  const name = body.name === undefined || body.name === null || body.name === '' ? DEFAULT_BRAIN_NAME : body.name;
  if (typeof name !== 'string' || !BRAIN_NAME.test(name)) bad('invalid_arguments', 'name is the folder of the new brain: lowercase letters, digits and dashes, 40 at most (for example my-brain)');
  if (body.owner !== undefined && body.owner !== null && (typeof body.owner !== 'string' || body.owner.length > 80 || /[\u0000-\u001f]/.test(body.owner))) bad('invalid_arguments', 'owner is a short name (80 characters at most)');
  const owner = typeof body.owner === 'string' && body.owner.trim() ? body.owner.trim() : 'me';
  let parent = defaultCloneParent(userHome ? { home: userHome } : {});
  if (body.into !== undefined && body.into !== null && body.into !== '') {
    if (typeof body.into !== 'string' || body.into.length > MAX_PATH || body.into.includes('\0')) bad('invalid_arguments', `into is the folder the new brain is made in (${MAX_PATH} characters at most)`);
    const given = body.into.trim().replace(/^"(.*)"$/, '$1');
    if (!isAbsolute(given)) bad('not_absolute', `Use a full path for the folder to make the brain in (got "${given}").`);
    parent = resolve(given);
  }
  const path = join(parent, name);
  if (home && (inside(resolve(home), path) || inside(path, resolve(home)))) bad('refused', 'The brain cannot live inside the Cairn home (~/.cairn), nor contain it. Pick another folder.');
  if (existsSync(path)) {
    if (!statSync(path).isDirectory()) bad('not_a_folder', `${path} is a file: pick another name.`);
    if (readdirSync(path).length > 0) throw new HubError(409, 'target_taken', `${path} already holds files. Pick another name, or connect that folder if it is your brain.`);
  }
  const composed = composeTemplate(body.template, { home });
  if (composed.findings.length > 0) throw new HubError(409, 'template_unusable', `The brain template ${body.template} is not usable: ${composed.findings.map(({ message }) => message).join('; ')}`);
  const described = describeTemplate(composed);
  const configFile = userConfigPath(home, env);
  const config = readConfig(home, env);
  const before = typeof config.vault === 'string' ? config.vault : null;
  const notes = [
    `Cairn makes ${path} from the “${described.title}” template: ${composed.files.size} files, ${composed.zones.length} folders for your notes. They are plain Markdown files you own; open the folder as a vault in Obsidian to read them.`,
    'The folder becomes a git repository, so every change has a history. Nothing leaves this computer until you back it up yourself.',
  ];
  if (env.CAIRN_BRAIN) notes.push(`CAIRN_BRAIN is set (${env.CAIRN_BRAIN}); it wins over the config when the hub or the CLI starts. Remove it to use this brain everywhere.`);
  notes.push(...carryNotes(carryPlan({ from: before, to: path, env }), before));
  const quote = (value) => (/^[\w@%+=:,./~\\-]+$/.test(value) ? value : `"${value}"`);
  return {
    mode: 'create', path, kind: 'cairn', name, owner,
    template: { id: body.template, title: described.title, version: described.version, files: composed.files.size, zones: composed.zones.map(({ folder }) => folder) },
    configFile, before, after: path, unchanged: false,
    command: `cairn init --template ${body.template} --vault ${quote(path)} --owner ${quote(owner)} --git`,
    writes: [`${path} (a new brain: ${composed.files.size} files and a git repository)`, `${configFile} (vault = ${path})`],
    notes,
  };
}

/** Do what vaultCreatePlan said: write the template, start its history, connect it. */
export async function applyVaultCreate(plan, { home, env = process.env, git } = {}) {
  const { composeTemplate } = await import('../brain/templates/compose.mjs');
  const { materializeTemplate } = await import('../brain/templates/materialize.mjs');
  if (existsSync(plan.path) && readdirSync(plan.path).length > 0) throw new HubError(409, 'target_taken', 'Refused: the folder is no longer empty; preview again.');
  const composed = composeTemplate(plan.template.id, { home });
  if (composed.findings.length > 0) throw new HubError(409, 'template_unusable', `The brain template ${plan.template.id} is not usable any more; preview again.`);
  materializeTemplate(composed, plan.path, { owner: plan.owner, record: true });
  const notes = [];
  let repository = true;
  try {
    initBrainRepo(plan.path, git ? { git } : {});
  } catch (error) {
    repository = false;
    notes.push(`The brain is made, without a history: ${error.code === 'ENOENT' ? 'git was not found on this computer' : String(error.stderr || error.message).trim().split(/\r?\n/)[0]}. Install git, then run: git init "${plan.path}"`);
  }
  const written = writeVaultConfig(plan.path, { home, env });
  return { result: { ...written, kind: 'cairn', created: true, template: plan.template.id, files: plan.template.files, repository }, notes };
}
