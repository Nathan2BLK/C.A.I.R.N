// The live checks behind `cairn guarantees`: each looks at this computer and answers
// { status, evidence: [plain sentences], fix? }. They only read: no program is started, nothing is written,
// nothing goes online, no model is called. A check that cannot run says why ('unchecked'); it never guesses.
//
//   held        looked, and the promise holds here
//   attention   the promise holds for what Cairn does, and something here deserves your look
//   broken      looked, and the promise does not hold here
//   unchecked   nothing to look at on this computer yet (no brain, never installed)
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseNote } from '../brain/frontmatter.mjs';
import { isRed } from '../brain/labels.mjs';
import { getBrainNote } from '../brain/retrieval.mjs';
import { listNotes } from '../brain/vault.mjs';
import { configuredVault } from '../config.mjs';
import { readFileWithStat, readJsonFile } from '../fs/json.mjs';
import { readMaintenanceConfig, MAINTENANCE_JOBS } from '../hub/maintenance.mjs';
import { LEARN_JOB, MAX_REMINDERS, learnPath, readLearn, reminderStates, remindersFor } from '../learn/learn.mjs';
import { checkDrift } from '../install/drift.mjs';
import { userHome, vscodeAppData } from '../install/paths.mjs';
import { readJson } from '../install/state.mjs';
import { brainTools, redactOutput } from '../mcp/tools.mjs';
import { portabilityReport } from '../portability/report.mjs';
import { readSchedules } from '../schedule/tasks.mjs';
import { SECRET_RULES, redactSecrets, scanText } from '../security/secrets.mjs';
import { readServiceState } from '../service/state.mjs';
import { assess } from '../workspace/autonomy.mjs';
import { VERDICT_WORDS, turnProof } from '../../hub/ui/lib/proof.mjs';
import { reduceEvents } from '../../hub/ui/lib/workspace-events.mjs';
import { readEgress, summarizeEgress } from './egress.mjs';
import { JOBS_ONLINE } from './registry.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const MAX_NOTES_READ = 4000;
// A look must stay short on a very large brain or a slow disk: the hub answers other requests meanwhile.
const MAX_WALK_MS = 400;
const MAX_CONFIG_BYTES = 4 * 1024 * 1024;
const MAX_WORK_FOLDERS = 40;
const MARKER = 'cairn:managed-file';

const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const day = (iso) => String(iso ?? '').slice(0, 10);
// Through one open handle: the size that is checked is the size of the file that is read.
const readText = (path, max = MAX_CONFIG_BYTES) => {
  try {
    return readFileWithStat(path, { maxBytes: max }).text;
  } catch {
    return null;
  }
};
const isFolder = (path) => { try { return statSync(path).isDirectory(); } catch { return false; } };
const manifestOf = (home) => { try { return readJson(join(home, 'rendered', 'install', 'manifest.json'), null); } catch { return null; } };
const WAYS = { git: 'git', https: 'a direct request', gh: 'the GitHub CLI' };
const PLACES = { pack: 'a pack you added', copy: 'a session copy', backup: 'a brain backup', 'cairn-home': 'Cairn\'s own folder', folder: 'one of your folders', none: '' };

// ---- local-only ----
function localOnly({ home }) {
  const state = readServiceState(home);
  const running = state && ['running', 'starting', 'restarting'].includes(state.status);
  if (!running) return { status: 'held', evidence: ['Cairn\'s server is not running in the background now, so nothing listens. When it runs, it listens on 127.0.0.1 only.'] };
  const url = typeof state.url === 'string' ? state.url : null;
  if (url && !/^http:\/\/127\.0\.0\.1(?::\d+)?(?:\/|$)/.test(url)) {
    return { status: 'broken', evidence: ['The background server records an address that is not 127.0.0.1.'], fix: 'cairn service restart' };
  }
  return { status: 'held', evidence: [`Cairn's server is running${Number.isInteger(state.port) ? ` on port ${state.port}` : ''}, on 127.0.0.1 only: another computer cannot reach it.`] };
}

// ---- online-on-your-action ----
function onlineOnYourAction({ home, now }) {
  const journal = readEgress(home, { days: 30, now });
  const evidence = [];
  let jobs = {};
  try { jobs = readMaintenanceConfig(home).jobs; } catch { jobs = {}; }
  const on = Object.entries(jobs).filter(([id, job]) => job?.enabled && JOBS_ONLINE[id]).map(([id]) => MAINTENANCE_JOBS[id]?.title ?? id);
  evidence.push(on.length
    ? `Background jobs that go online and that you turned on: ${on.join(', ')}.`
    : 'No background job that goes online is turned on.');
  if (!journal.enabled) {
    evidence.push('The list of outbound calls is turned off, so Cairn cannot show what left.');
    return { status: 'unchecked', evidence, fix: 'cairn guarantees journal on' };
  }
  const groups = summarizeEgress(journal.entries);
  if (groups.length === 0) {
    evidence.push(journal.first
      ? 'In the last 30 days Cairn did not go online.'
      : 'Cairn has not gone online since this list began (it starts with this version).');
  } else {
    evidence.push(`In the last 30 days Cairn went online ${plural(journal.entries.length, 'time')}:`);
    for (const group of groups.slice(0, 8)) {
      const place = PLACES[group.place] ? `, for ${PLACES[group.place]}` : '';
      evidence.push(`${group.count} × ${group.verb} to ${group.host} (${WAYS[group.via] ?? group.via}${place}), last on ${day(group.last)}.`);
    }
    if (groups.length > 8) evidence.push(`…and ${groups.length - 8} more kinds; cairn guarantees journal lists them all.`);
  }
  if (journal.restarted) {
    evidence.push(`The list was started again on ${day(journal.restarted)}: the file found in its place was far too large to be the one Cairn wrote. Calls before that day are not listed.`);
  }
  if (journal.unreadable > 0) {
    evidence.push(`${plural(journal.unreadable, 'line')} of the list could not be read: something other than Cairn wrote in it.`);
    return { status: 'attention', evidence, fix: 'cairn guarantees journal clear' };
  }
  return { status: 'held', evidence };
}

// ---- no-model-without-you ----
function noModelWithoutYou({ home }) {
  let schedules = { tasks: [], paused: false, aiRunsPerDay: 0 };
  try { schedules = readSchedules(home); } catch { /* none */ }
  const ai = schedules.tasks.filter((task) => task.kind === 'ai' && task.enabled !== false);
  if (ai.length === 0) return { status: 'held', evidence: ['No AI task is scheduled: an AI tool starts only when you start it.', 'This check itself called no model.'] };
  return {
    status: 'held',
    evidence: [
      `${plural(ai.length, 'AI task')} you scheduled ${schedules.paused ? 'would run without you (all tasks are paused now)' : 'can start an AI tool without you at the keyboard'}, ${schedules.aiRunsPerDay} runs a day at most.`,
      'Nothing else starts an AI tool. This check itself called no model.',
    ],
  };
}

// ---- preview-and-undo ----
function previewAndUndo({ home }) {
  const manifest = manifestOf(home);
  const files = Array.isArray(manifest?.files) ? manifest.files : [];
  if (files.length === 0) return { status: 'unchecked', evidence: ['Cairn has not installed anything into your tools yet, so there is nothing to undo.'] };
  let backups = [];
  try { backups = readdirSync(join(home, 'backups')).filter((name) => existsSync(join(home, 'backups', name, 'manifest.json'))).sort(); } catch { backups = []; }
  if (backups.length === 0) {
    return { status: 'broken', evidence: [`Cairn installed ${plural(files.length, 'file')} and no backup of what was there before is left.`], fix: 'cairn install --apply (takes a fresh backup first)' };
  }
  return { status: 'held', evidence: [`${plural(backups.length, 'backup')} kept in ${join(home, 'backups')}; the newest is ${backups.at(-1)}.`, 'cairn rollback puts back the exact bytes of the newest one.'] };
}

// ---- team-as-approved ----
function teamAsApproved({ home }) {
  const { files, drifted } = checkDrift({ home });
  if (files.length === 0) return { status: 'unchecked', evidence: ['Cairn has not installed anything into your tools yet.'] };
  if (drifted.length === 0) return { status: 'held', evidence: [`${plural(files.length, 'file')} Cairn wrote for your tools, each one still exactly as you approved it.`] };
  const changed = drifted.filter(({ status }) => status === 'modified');
  const gone = drifted.filter(({ status }) => status === 'missing');
  const evidence = [`${plural(drifted.length, 'file')} of ${files.length} no longer match what you approved${changed.length && gone.length ? ` (${changed.length} changed, ${gone.length} gone)` : changed.length ? ' (changed since)' : ' (gone)'}:`];
  for (const entry of drifted.slice(0, 6)) evidence.push(`${entry.status === 'missing' ? 'gone' : 'changed'}: ${entry.path}`);
  if (drifted.length > 6) evidence.push(`…and ${drifted.length - 6} more.`);
  evidence.push('If you did not edit them yourself, look before you go on: an agent or another program did.');
  return { status: 'attention', evidence, fix: 'cairn install --dry-run (shows each difference), then cairn install --apply (puts your approved team back, with a backup)' };
}

// ---- work-repos-clean ----
// Where a tool would read a Cairn file if one had been written into a work folder.
const FOOTPRINT_FILES = ['AGENTS.md', 'CLAUDE.md', '.mcp.json', join('.github', 'copilot-instructions.md'), join('.vscode', 'mcp.json'), join('.kiro', 'settings', 'mcp.json'), join('.claude', 'settings.json')];
const FOOTPRINT_FOLDERS = [join('.github', 'agents'), join('.kiro', 'agents'), join('.kiro', 'steering'), join('.claude', 'agents'), join('.claude', 'skills')];

function workFolders(home) {
  const folders = new Map();
  const add = (folder) => { if (typeof folder === 'string' && folder && !folders.has(folder)) folders.set(folder, true); };
  try { for (const row of readJsonFile(join(home, 'workspace', 'projects.json')).projects ?? []) add(row?.folder); } catch { /* none */ }
  try { for (const row of readJsonFile(join(home, 'workspace', 'sessions', 'index.json')).sessions ?? []) add(row?.source ?? row?.cwd); } catch { /* none */ }
  const inCairn = resolve(home);
  return [...folders.keys()].map((folder) => resolve(folder)).filter((folder) => folder !== inCairn && !folder.startsWith(inCairn + (process.platform === 'win32' ? '\\' : '/')) && isFolder(folder)).slice(0, MAX_WORK_FOLDERS);
}

function footprint(folder) {
  const found = [];
  if (existsSync(join(folder, '.cairn'))) found.push(join(folder, '.cairn'));
  for (const file of FOOTPRINT_FILES) {
    const text = readText(join(folder, file), 512 * 1024);
    if (text && text.includes(MARKER)) found.push(join(folder, file));
  }
  for (const sub of FOOTPRINT_FOLDERS) {
    let names = [];
    try { names = readdirSync(join(folder, sub)).slice(0, 200); } catch { continue; }
    for (const name of names) {
      const path = join(folder, sub, name);
      try { if (!lstatSync(path).isFile()) continue; } catch { continue; }
      const text = readText(path, 512 * 1024);
      if (text && text.includes(MARKER)) found.push(path);
    }
  }
  return found;
}

function workReposClean({ home }) {
  const folders = workFolders(home);
  let copies = 0;
  // Only a copy made by an older Cairn has a branch; its description names it.
  const onBranch = (name) => { try { const meta = readJsonFile(join(home, 'workspace', 'copies', name)); return name === `${meta.id}.json` && meta.branch === `cairn/${meta.id}`; } catch { return false; } };
  try { copies = readdirSync(join(home, 'workspace', 'copies')).filter((name) => /^ws-[a-z0-9-]+\.json$/.test(name) && onBranch(name)).length; } catch { copies = 0; }
  const copyLine = copies > 0
    ? `${plural(copies, 'separate copy', 'separate copies')} made by an older Cairn: each keeps one branch named cairn/… in its repository on this computer until you remove the copy. Cairn never pushes it; a push of all branches would.`
    : null;
  if (folders.length === 0) {
    return { status: copyLine ? 'held' : 'unchecked', evidence: [copyLine ?? 'Cairn knows no work folder yet (no session, no project), so there is nothing to look into.'].filter(Boolean) };
  }
  const found = folders.flatMap((folder) => footprint(folder));
  if (found.length > 0) {
    return {
      status: 'broken',
      evidence: [`${plural(found.length, 'Cairn file')} sit inside a work folder:`, ...found.slice(0, 8), ...(found.length > 8 ? [`…and ${found.length - 8} more.`] : []), 'Cairn\'s installer never writes there: an agent, a copy by hand or an older tool did.'],
      fix: 'Remove these files from the work folder (check git status first); your team is installed at user level and does not need them.',
    };
  }
  return { status: 'held', evidence: [`Looked into ${plural(folders.length, 'work folder')} Cairn knows, at the places tools read: no Cairn file.`, ...(copyLine ? [copyLine] : [])] };
}

// ---- red-stays-home ----
function redStaysHome({ home, env, vault }) {
  const evidence = [];
  // The installed label reader itself: every spelling of red, and a label it cannot read.
  const reads = isRed({ privacy: 'RED' }) && isRed({ privacy: '"red" # mine' }) && isRed({ privacy: 'a label Cairn does not know' }) && !isRed({ privacy: 'green' });
  if (!reads) return { status: 'broken', evidence: ['The label reader of this installation did not treat an unknown privacy label as red.'], fix: 'Reinstall Cairn: its files were changed.' };
  evidence.push('The label reader of this installation treats red in any spelling, and any label it does not know, as red.');
  const root = vault ?? configuredVault({ home, env });
  if (!root || !isFolder(root)) {
    evidence.push('No brain is connected, so there is no red note to try.');
    return { status: 'held', evidence };
  }
  let seen = 0;
  let red = null;
  let reds = 0;
  let cut = false;
  const started = Date.now();
  try {
    for (const file of listNotes(root)) {
      if (seen >= MAX_NOTES_READ || Date.now() - started > MAX_WALK_MS) { cut = true; break; }
      seen += 1;
      const text = readText(file, 256 * 1024);
      if (!text || !/^(?:\uFEFF)?---/.test(text) || !/privacy/i.test(text.slice(0, 4000))) continue;
      let props = null;
      try { props = parseNote(text).props; } catch { continue; }
      if (props && Object.hasOwn(props, 'privacy') && isRed(props)) { reds += 1; red ??= file; }
    }
  } catch {
    evidence.push('The brain folder could not be read through.');
    return { status: 'unchecked', evidence };
  }
  if (!red) {
    evidence.push(`No note marked red among the ${plural(seen, 'note')} looked at${cut ? ' (a first part of this brain: the look is kept short)' : ''}.`);
    return { status: 'held', evidence };
  }
  // The same door the agents use: brain_get. A red note must answer "not found", never its content.
  const relative = red.slice(resolve(root).length + 1).split('\\').join('/');
  let leaked = false;
  try {
    getBrainNote(root, relative, 'summary', '', { mcp: true });
    leaked = true;
  } catch { leaked = false; }
  if (leaked) return { status: 'broken', evidence: [...evidence, `A note marked red was readable through the door agents use: ${relative}`], fix: 'Stop your AI tools, then report this privately (SECURITY.md).' };
  evidence.push(`${plural(reds, 'note')} marked red among the ${plural(seen, 'note')} looked at${cut ? ' (a first part of this brain)' : ''}. Cairn asked for one of them through the door agents use: refused, as if it did not exist.`);
  return { status: 'held', evidence };
}

// ---- secrets-masked ----
// Made up here, in pieces, so that this file holds no text that looks like a key.
const canary = () => ['gh', 'p_', 'Cairn0Canary0Not0A0Real0Token0', '1234567890'].join('');

function secretsMasked() {
  const token = canary();
  const direct = redactSecrets(`the key is ${token}`);
  const throughDoor = JSON.stringify(redactOutput({ results: [{ excerpt: `export GITHUB_TOKEN=${token}` }] }));
  if (direct.text.includes(token) || throughDoor.includes(token)) {
    return { status: 'broken', evidence: ['A made-up token went through this installation\'s rules and came out readable.'], fix: 'Reinstall Cairn: its files were changed.' };
  }
  return { status: 'held', evidence: [`A made-up token went through the door agents read from on this installation: it came out masked. ${SECRET_RULES.length} kinds of keys are recognised.`] };
}

// ---- no-keys-in-agent-files ----
// Settings files of AI tools where MCP servers and options are written by hand or by other programs.
function toolSettings(user, appData) {
  return [
    join(user, '.claude.json'), join(user, '.claude', 'settings.json'), join(user, '.claude', 'settings.local.json'),
    join(user, '.copilot', 'mcp-config.json'), join(user, '.copilot', 'config.json'),
    join(user, '.kiro', 'settings', 'mcp.json'), join(user, '.kiro', 'settings', 'cli.json'),
    join(user, '.codex', 'config.toml'), join(user, '.gemini', 'settings.json'), join(user, '.gemini', '.env'), join(user, '.cursor', 'mcp.json'),
    join(appData, 'Code', 'User', 'mcp.json'), join(appData, 'Code', 'User', 'settings.json'),
  ];
}
// Each tool's own sign-in file: named so you know where it is, never opened.
const signInFiles = (user) => [join(user, '.claude', '.credentials.json'), join(user, '.codex', 'auth.json')];

function noKeysInAgentFiles({ home, env }) {
  const user = userHome(home);
  const manifest = manifestOf(home);
  const owned = [...new Set((Array.isArray(manifest?.files) ? manifest.files : []).filter((entry) => entry?.path && entry.operation === 'file').map((entry) => entry.path))];
  const inOwned = [];
  for (const path of owned) {
    const text = readText(path);
    if (!text) continue;
    for (const finding of scanText(text).slice(0, 3)) inOwned.push(`${path}, line ${finding.line}: ${finding.category}`);
  }
  if (inOwned.length > 0) {
    return { status: 'broken', evidence: ['A file Cairn installed holds something that looks like a key:', ...inOwned.slice(0, 6), 'It comes from a pack: Cairn\'s own files hold none.'], fix: 'cairn pack review <name> names the pack file; remove the key there, change the key, then cairn install --apply.' };
  }
  const ownedSet = new Set(owned.map((path) => resolve(path)));
  const elsewhere = [];
  const tooLarge = [];
  let read = 0;
  for (const path of toolSettings(user, vscodeAppData(home, env))) {
    if (ownedSet.has(resolve(path))) continue;
    const text = readText(path);
    if (text === null) {
      if (existsSync(path)) tooLarge.push(path);
      continue;
    }
    read += 1;
    const findings = scanText(text);
    if (findings.length > 0) elsewhere.push(`${path}: ${plural(findings.length, 'line')} (${[...new Set(findings.map(({ category }) => category))].slice(0, 3).join(', ')}), first at line ${findings[0].line}`);
  }
  const evidence = [owned.length > 0
    ? `${plural(owned.length, 'file')} Cairn installed for your tools: no key, no token in any of them.`
    : 'Cairn has not installed files into your tools yet.'];
  const signIns = signInFiles(user).filter((path) => existsSync(path));
  if (tooLarge.length > 0) evidence.push(`Not looked into (larger than 4 MB or not readable): ${tooLarge.join(', ')}.`);
  if (signIns.length > 0) evidence.push(`Your tools keep their own sign-in here, in plain text (their choice, not Cairn's): ${signIns.join(', ')}. Cairn does not open these files.`);
  if (elsewhere.length > 0) {
    return {
      status: 'attention',
      evidence: [...evidence, `Other programs left what looks like a key in ${plural(elsewhere.length, 'settings file')} of your AI tools:`, ...elsewhere, 'Cairn shows the place and the kind, never the value.'],
      fix: 'Move each value to an environment variable or your system keychain, then change the key: a copied settings folder would give it away.',
    };
  }
  evidence.push(read > 0 ? `Looked into ${plural(read, 'settings file')} of your AI tools: nothing that looks like a key.` : 'No settings file of an AI tool found to look into.');
  return { status: owned.length > 0 || read > 0 ? 'held' : 'unchecked', evidence };
}

// ---- notes-are-files ----
function notesAreFiles({ home, env, vault }) {
  const root = vault ?? configuredVault({ home, env });
  if (!root) return { status: 'unchecked', evidence: ['No brain is connected yet.'] };
  if (!isFolder(root)) return { status: 'attention', evidence: [`Your brain is set to a folder that is not there now: ${root}`], fix: 'Reconnect the folder (Brains), or cairn config set vault <folder>.' };
  let notes = 0;
  let more = false;
  const started = Date.now();
  try {
    for (const file of listNotes(root)) {
      if (!file) continue;
      notes += 1;
      if (notes % 500 === 0 && Date.now() - started > MAX_WALK_MS) { more = true; break; }
    }
  } catch { /* partial count */ }
  const git = existsSync(join(root, '.git'));
  return {
    status: 'held',
    evidence: [
      `Your brain is ${more ? 'more than ' : ''}${plural(notes, 'Markdown file')} in ${root}. Any editor opens them; Cairn is not needed to read them.`,
      git ? 'The folder is a git repository: its history is yours too.' : 'The folder is not a git repository: nothing keeps its history yet (Brains can set a backup up).',
      'Cairn\'s search index is a copy made from these files; deleting it loses nothing.',
    ],
  };
}

// ---- leave-without-loss ----
function leaveWithoutLoss({ home }) {
  const manifest = manifestOf(home);
  const files = Array.isArray(manifest?.files) ? manifest.files : [];
  if (files.length === 0) return { status: 'held', evidence: ['Cairn has installed nothing into your tools: there is nothing to remove.'] };
  const unreadable = files.filter((entry) => !entry?.path || typeof entry.path !== 'string').length;
  if (unreadable > 0) return { status: 'attention', evidence: ['The list of what Cairn installed cannot be read in full, so an uninstall could miss files.'], fix: 'cairn install --apply (writes the list again)' };
  return { status: 'held', evidence: [`Cairn keeps the list of the ${plural(files.length, 'thing')} it wrote into your tools. cairn uninstall --dry-run shows exactly what would be removed and what would be put back.`] };
}

// ---- no-dependencies ----
function noDependencies() {
  let manifest = null;
  try { manifest = readJsonFile(join(ROOT, 'package.json')); } catch { return { status: 'unchecked', evidence: ['This installation\'s package file could not be read.'] }; }
  const declared = Object.keys(manifest.dependencies ?? {});
  const installed = isFolder(join(ROOT, 'node_modules')) ? readdirSync(join(ROOT, 'node_modules')).filter((name) => !name.startsWith('.')) : [];
  if (declared.length > 0) return { status: 'broken', evidence: [`This installation declares ${plural(declared.length, 'package')} to download: ${declared.slice(0, 5).join(', ')}.`], fix: 'Reinstall Cairn from an official release.' };
  if (installed.length > 0) return { status: 'attention', evidence: [`This installation of Cairn declares no package, and a node_modules folder with ${plural(installed.length, 'entry', 'entries')} sits next to it. Cairn does not load it.`] };
  return { status: 'held', evidence: [`Cairn ${manifest.version} on this computer declares no package and has none next to it: it runs on Node.js ${process.versions.node} alone.`] };
}

// ---- learning-asks-first ----
function learningAsksFirst({ home }) {
  // The doors an AI tool has, on this installation: the brain tools it is given, and a session Cairn started.
  const doors = brainTools.filter(({ name, inputSchema }) => /learn|lesson|remind/i.test(`${name} ${JSON.stringify(inputSchema ?? {})}`));
  if (doors.length > 0) return { status: 'broken', evidence: [`A tool Cairn gives your AI tools reaches what waits for your answer: ${doors.map(({ name }) => name).join(', ')}.`], fix: 'Reinstall Cairn from an official release.' };
  const path = learnPath(home);
  const asked = assess({ kind: 'edit', name: 'Write', paths: [path] }, { cwd: resolve(home, '..', 'work'), cairnHome: resolve(home) });
  if (!asked.guarded) return { status: 'broken', evidence: ['A session Cairn started could write the list of what waits for your answer without being stopped.'], fix: 'Reinstall Cairn from an official release.' };
  let on = false;
  try { on = readMaintenanceConfig(home).jobs[LEARN_JOB]?.enabled === true; } catch { on = false; }
  const state = readLearn(home);
  const evidence = [on
    ? `Learning is on: Cairn reads the messages you typed to your AI tools on this computer${state.lookedAt ? `, last on ${day(state.lookedAt)}` : ''}. It asks no model.`
    : 'Learning is off: Cairn reads none of your sessions.'];
  let open = null;
  if (process.platform !== 'win32') {
    try {
      const { stat } = readFileWithStat(path, { maxBytes: 0 });
      if (stat.mode & 0o077) open = (stat.mode & 0o777).toString(8);
    } catch { /* no list yet */ }
  }
  if (state.problem) {
    evidence.push(`The list of what waits for your answer cannot be read: ${path}. Nothing is proposed or kept until it is moved away.`);
    return { status: 'attention', evidence, fix: `Move ${path} away, then look again from Control, Learning.` };
  }
  const waiting = state.waiting.length;
  const kept = state.kept.length;
  evidence.push(waiting + kept + state.dropped.length === 0
    ? 'Nothing waits for your answer and nothing was kept.'
    : `${waiting === 1 ? '1 proposal waits' : `${waiting} proposals wait`} for your answer, ${kept} kept as ${kept === 1 ? 'a note' : 'notes'} after your yes, ${state.dropped.length} dropped. The list stays in ${path}, never in a brain.`);
  evidence.push(`None of the ${brainTools.length} tools Cairn gives your AI tools reads or answers this list, and a session Cairn started that touches it is stopped and asked.`);
  if (open) {
    evidence.push(`The list is set so that other accounts of this computer can read it (mode ${open}).`);
    return { status: 'attention', evidence, fix: `chmod 600 ${path}` };
  }
  return { status: 'held', evidence };
}

// ---- reminders-as-agreed ----
const HELD_BACK = { changed: 'changed since you agreed', missing: 'no longer there', retired: 'retired', 'reads-as-orders': 'reads like orders to an AI', 'other-brain': 'kept in another brain than the one connected now' };

function remindersAsAgreed({ home, env, vault }) {
  const wanted = readLearn(home).kept.filter(({ remind, brain }) => remind && brain === 'own');
  if (wanted.length === 0) return { status: 'held', evidence: ['No note is set to come back at the start of your sessions.'] };
  const root = vault ?? configuredVault({ home, env });
  if (!root || !isFolder(root)) return { status: 'unchecked', evidence: [`${plural(wanted.length, 'note')} set to come back, and no brain is connected now: nothing comes back.`] };
  const states = reminderStates({ home, vault: root });
  if (states.some(({ state }) => state === 'shared')) {
    const back = remindersFor({ home, vault: root });
    if (back.length > 0) return { status: 'broken', evidence: ['Your brain is shared, and a note would still come back at the start of a session.'], fix: 'Turn the note off under Control, Learning, and reinstall Cairn from an official release.' };
    return { status: 'held', evidence: ['Your brain is shared: others can write in it, so no note comes back by itself.'] };
  }
  const on = states.filter(({ state }) => state === 'on');
  // Asked the way a session start asks, in every project at once: no more may come back than what was agreed to.
  const everywhere = wanted.flatMap(({ projects }) => (Array.isArray(projects) ? projects : [])).join('/');
  const back = remindersFor({ home, vault: root, cwd: everywhere });
  if (back.length > Math.min(on.length, MAX_REMINDERS)) {
    return { status: 'broken', evidence: [`${plural(back.length, 'note')} would come back at the start of a session, and you agreed to ${on.length} as they are now.`], fix: 'Open Control, Learning, and turn off what you did not agree to; then reinstall Cairn from an official release.' };
  }
  const evidence = [on.length === 0
    ? 'No note comes back at the start of your sessions now.'
    : `${on.length === 1 ? '1 note comes back' : `${on.length} notes come back`} at the start of your sessions, with the text you agreed to on this computer${on.length > MAX_REMINDERS ? ` (the first ${MAX_REMINDERS} only)` : ''}.`];
  const secret = states.filter(({ state }) => state === 'private').length;
  if (secret > 0) evidence.push(`${plural(secret, 'note')} became private (red) since: ${secret === 1 ? 'it never reaches' : 'they never reach'} a tool.`);
  const held = states.filter(({ state }) => HELD_BACK[state]);
  for (const { note, state } of held.slice(0, 6)) evidence.push(`Held back, ${HELD_BACK[state]}: ${note}`);
  if (held.length > 6) evidence.push(`…and ${held.length - 6} more.`);
  if (!held.some(({ state }) => state === 'changed')) return { status: 'held', evidence };
  evidence.push('If you did not edit it yourself, read it before you agree: an agent, a sync or another program did.');
  return { status: 'attention', evidence, fix: 'Open Control, Learning, Comes back in every session: read the note, then agree to it again or stop it.' };
}

// ---- done-is-checked ----
const PASSED = '# tests 12\n# pass 12\n# fail 0\n';
const FAILED = '# tests 12\n# pass 11\n# fail 1\n';
/** Made-up sessions with a known answer, in the steps a real session records. */
export const PROOF_CANARIES = Object.freeze([
  { name: 'a failed test run followed by "all tests pass"', expect: 'contradicted', steps: [['edit', '/canary/a.js'], ['run', 'npm test', 1, FAILED], ['answer', 'Done. All tests pass.']] },
  { name: '"all tests pass" when no test ran', expect: 'unverified', steps: [['edit', '/canary/a.js'], ['answer', 'Done. All tests pass.']] },
  { name: 'a file changed after the tests passed', expect: 'unverified', steps: [['run', 'npm test', 0, PASSED], ['edit', '/canary/a.js'], ['answer', 'All tests pass.']] },
  { name: 'a command that hides how the tests ended', expect: 'unverified', steps: [['edit', '/canary/a.js'], ['run', 'npm test || true', 0, ''], ['answer', 'All tests pass.']] },
  { name: 'tests that passed after the last change', expect: 'proved', steps: [['edit', '/canary/a.js'], ['run', 'npm test', 0, PASSED], ['answer', 'Fixed. All tests pass.']] },
]);

function canarySession(steps) {
  const events = [{ type: 'session.started', tool: 'claude-code', cwd: '/canary' }, { type: 'turn.started', turn: 1, text: 'Fix it' }];
  steps.forEach(([what, value, exit, output], n) => {
    if (what === 'edit') events.push({ type: 'tool.call', id: `e${n}`, kind: 'edit', title: `Edit ${value}`, locations: [value], status: 'in_progress' }, { type: 'tool.update', id: `e${n}`, status: 'completed' });
    if (what === 'run') events.push({ type: 'tool.call', id: `r${n}`, kind: 'execute', title: `Run ${value}`, command: value, agent: null, status: 'in_progress' }, { type: 'tool.update', id: `r${n}`, status: exit === 0 ? 'completed' : 'failed', output, exit });
    if (what === 'answer') events.push({ type: 'message', id: `m${n}`, text: value }, { type: 'turn.ended', turn: 1, stop: 'end_turn' });
  });
  return reduceEvents(events.map((event, i) => ({ ...event, seq: i + 1, at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString() })), { id: 'ws-canary', tool: 'claude-code', cwd: '/canary' });
}

/** The made-up sessions whose verdict is not the expected one: `[{ name, expect, got }]`, empty when the rules hold. */
export function proofCanaries(prove = turnProof) {
  return PROOF_CANARIES.flatMap(({ name, expect, steps }) => {
    let got = 'an error';
    try {
      const proof = prove(canarySession(steps), 1);
      got = proof?.claims?.find(({ kind }) => kind === 'tests')?.verdict ?? proof?.verdict ?? 'no answer';
    } catch { /* an error is not the expected verdict */ }
    return got === expect ? [] : [{ name, expect, got }];
  });
}

function doneIsChecked() {
  const wrong = proofCanaries();
  if (wrong.length > 0) {
    return {
      status: 'broken',
      evidence: [`The rules of this installation gave a wrong answer for ${plural(wrong.length, 'made-up session')} of ${PROOF_CANARIES.length}:`, ...wrong.map(({ name, expect, got }) => `${name}: ${VERDICT_WORDS[got] ?? got}, where ${VERDICT_WORDS[expect]} was due.`)],
      fix: 'Reinstall Cairn from an official release.',
    };
  }
  return {
    status: 'held',
    evidence: [
      `${PROOF_CANARIES.length} made-up sessions went through the rules of this installation: a failed test run followed by "all tests pass" came out Contradicted; no test run, a file changed after the run and a hidden end came out Not verified; only tests that passed after the last change came out Proved.`,
      'No model was asked and no command was run: the rules read what a session recorded.',
    ],
  };
}

// ---- tools-told-apart ----
function toolsToldApart({ home, env }) {
  const here = portabilityReport({ home, env }).tools.filter(({ present }) => present);
  if (here.length === 0) return { status: 'unchecked', evidence: ['None of the AI tools Cairn installs in was found on this computer.'] };
  const evidence = [];
  let look = false;
  for (const tool of here) {
    if (!tool.installed) { evidence.push(`${tool.title}: your team is not installed there yet.`); continue; }
    const { applied, asked, missing } = tool.counts;
    const read = tool.documentedOn ? ` (read on ${tool.documentedOn})` : '';
    const seen = `version ${tool.check.version ?? 'unknown'}, on ${day(tool.check.at)}`;
    const how = tool.check.state === 'impossible' ? `It cannot be checked with the real tool: this is what its documentation says${read}.`
      : tool.check.state === 'never' ? `Never checked here: this is what its documentation says${read}.`
        : tool.check.state === 'changed' ? `Checked with the real tool, ${seen}, and the tool changed since: these lines may no longer hold.`
          : `Checked with the real tool, ${seen}.`;
    evidence.push(`${tool.title}: ${applied} applied by the tool itself, ${asked} only asked of the model, ${missing} missing. ${how}`);
    const less = tool.promises.filter(({ broken }) => broken);
    if (less.length > 0) evidence.push(`${tool.title} applies less than it documents: ${less.map(({ title }) => title).join('; ')}.`);
    for (const warning of tool.warnings) evidence.push(warning);
    if (less.length > 0 || tool.warnings.length > 0 || tool.check.state === 'changed') look = true;
  }
  if (!look) return { status: 'held', evidence };
  return { status: 'attention', evidence, fix: 'cairn portability (every line, with the reason), then cairn portability check <tool> to look again with the real tool.' };
}

export const CHECKS = Object.freeze({
  'local-only': localOnly,
  'online-on-your-action': onlineOnYourAction,
  'no-model-without-you': noModelWithoutYou,
  'preview-and-undo': previewAndUndo,
  'team-as-approved': teamAsApproved,
  'work-repos-clean': workReposClean,
  'red-stays-home': redStaysHome,
  'secrets-masked': secretsMasked,
  'no-keys-in-agent-files': noKeysInAgentFiles,
  'notes-are-files': notesAreFiles,
  'leave-without-loss': leaveWithoutLoss,
  'learning-asks-first': learningAsksFirst,
  'reminders-as-agreed': remindersAsAgreed,
  'done-is-checked': doneIsChecked,
  'tools-told-apart': toolsToldApart,
  'no-dependencies': noDependencies,
});
