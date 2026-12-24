// `cairn portability`: what holds in each tool of this computer. Starts nothing: it joins the documented table
// (promises.mjs) with the last real check of each tool (check.mjs), and says when that check is out of date
// because the tool changed since. That is how an update that breaks something gets noticed: the program is no
// longer the one that was checked, and checking again compares promise by promise.
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from '../fs/atomic.mjs';
import { parseJson, readFileWithStat } from '../fs/json.mjs';
import { isRealProfile, userHome } from '../install/paths.mjs';
import { cairnHome } from '../install/state.mjs';
import { toolPresent } from '../mcp/status.mjs';
import { readIgnoredTools } from '../tools/ignored.mjs';
import { detectTools } from '../tools/presence.mjs';
import { resolveLaunch } from '../workspace/launch.mjs';
import { CHECKS, UNCHECKABLE } from './check.mjs';
import { LEVELS, PORTABLE_TOOLS, PROMISES, START, TOOL_TITLE } from './promises.mjs';

const RANK = { missing: 0, asked: 1, applied: 2 };
const SCHEMA = 'cairn.portability-checks/1';
const MAX_FILE = 512 * 1024;
export const checksFile = (home) => join(home, 'portability', 'checks.json');

/** The saved checks, by tool: `{ [tool]: { current, previous } }`. A file that cannot be read counts as none. */
export function readChecks(home) {
  try {
    const { text } = readFileWithStat(checksFile(home), { maxBytes: MAX_FILE });
    const value = parseJson(text);
    if (value?.schema !== SCHEMA || !value.tools || typeof value.tools !== 'object') return {};
    return Object.fromEntries(Object.entries(value.tools).filter(([tool, saved]) => PORTABLE_TOOLS.includes(tool) && validCheck(saved?.current)));
  } catch { return {}; }
}

const validCheck = (check) => !!check && typeof check.at === 'string' && !!check.evidence && typeof check.evidence === 'object'
  && Object.values(check.evidence).every((item) => LEVELS.includes(item?.level) && typeof item?.note === 'string');

/** Keeps a finished check, and the one before it to compare with. A failed check replaces nothing. */
export function saveCheck(home, result, program) {
  if (result.status !== 'checked') return null;
  const tools = readChecks(home);
  const { tool, version, at, evidence } = result;
  const previous = tools[tool]?.current ?? null;
  tools[tool] = { current: { version, at, program, evidence }, previous };
  writeFileAtomic(checksFile(home), `${JSON.stringify({ schema: SCHEMA, tools }, null, 2)}\n`);
  return previous;
}

/** The promises that hold less, or more, than in an earlier check. */
export function compareChecks(before, after) {
  return PROMISES.flatMap(({ id, title }) => {
    const from = before?.evidence?.[id]?.level;
    const to = after?.evidence?.[id]?.level;
    return from && to && from !== to ? [{ id, title, from, to, worse: RANK[to] < RANK[from], note: after.evidence[id].note }] : [];
  });
}

/**
 * Which program a tool's command is, without starting it: the real file, its size and date, and the version of
 * the npm package it belongs to. Null when the command is not on this computer.
 */
export function programOf(tool, { env = process.env, platform = process.platform } = {}) {
  const spec = CHECKS[tool];
  if (!spec) return null;
  const launch = resolveLaunch(spec.command, { env, platform });
  if (!launch.ok) return null;
  try {
    const file = realpathSync(launch.prefix[0] ?? launch.file);
    const { size, mtimeMs } = statSync(file);
    return { file, size, modified: Math.round(mtimeMs), package: packageVersion(file) };
  } catch { return null; }
}

function packageVersion(file) {
  let folder = dirname(file);
  for (let up = 0; up < 5 && dirname(folder) !== folder; up += 1, folder = dirname(folder)) {
    const path = join(folder, 'package.json');
    if (!existsSync(path)) continue;
    try { const { version } = parseJson(readFileSync(path, 'utf8')); if (typeof version === 'string') return version; } catch { return null; }
  }
  return null;
}

const sameProgram = (left, right) => !!left && !!right && left.file === right.file && left.size === right.size
  && left.modified === right.modified && left.package === right.package;

// The variable that moves a tool's folder. Cairn installs in the default one, so a tool started with it set
// elsewhere reads nothing of the team, and says nothing.
const FOLDER_VARIABLE = { 'claude-code': ['CLAUDE_CONFIG_DIR', '.claude'], codex: ['CODEX_HOME', '.codex'], copilot: ['COPILOT_HOME', '.copilot'], vscode: ['COPILOT_HOME', '.copilot'], kiro: ['KIRO_HOME', '.kiro'] };
const real = (path) => { try { return realpathSync(path); } catch { return path; } };

function warningsFor(tool, { user, env, installed }) {
  const warnings = [];
  const [variable, folder] = FOLDER_VARIABLE[tool];
  const moved = env[variable];
  if (moved && real(moved) !== real(join(user, folder))) {
    warnings.push(`${variable} is set to ${moved}, but Cairn installs in ${join(user, folder)}: ${TOOL_TITLE[tool]} does not see your team. Unset it, or keep both folders the same.`);
  }
  if (tool === 'codex' && isFile(join(user, '.codex', 'AGENTS.override.md'))) {
    warnings.push(`${join(user, '.codex', 'AGENTS.override.md')} replaces AGENTS.md, so your Cairn rules are not read. Move its text into AGENTS.md and delete it.`);
  }
  if (!installed) {
    // The one tool Cairn skips until its own folder exists.
    const skipped = tool === 'codex' && !existsSync(join(user, '.codex'));
    warnings.push(skipped ? 'Codex was never started here, so Cairn installed nothing in it. Start it once, then run `cairn install --apply`.' : 'The team is not installed here yet. Run `cairn install --apply`.');
  }
  return warnings;
}

const isFile = (path) => { try { return lstatSync(path).isFile(); } catch { return false; } };
const INSTALLED = {
  'claude-code': ['.claude', 'skills', 'cairn', '.claude-plugin', 'plugin.json'], codex: ['.codex', 'cairn.config.toml'],
  copilot: ['.copilot', 'agents', 'coordinator.agent.md'], vscode: ['.copilot', 'agents', 'coordinator.agent.md'], kiro: ['.kiro', 'agents', 'cairn-coordinator.json'],
};

const record = (tool) => {
  try { return parseJson(readFileSync(fileURLToPath(new URL(`../../adapters/${tool}/capabilities.json`, import.meta.url)), 'utf8')); } catch { return null; }
};

/**
 * @param {{ home?: string, tool?: string, env?: object, platform?: string, checks?: object, programs?: (tool: string) => object | null, detect?: Function }} options
 *   `checks`, `programs` and `detect` are test seams.
 */
export function portabilityReport({ home, tool, env = process.env, platform = process.platform, checks, programs, detect = detectTools } = {}) {
  const root = cairnHome(home, env);
  const user = userHome(root);
  const saved = checks ?? readChecks(root);
  const program = programs ?? ((id) => programOf(id, { env, platform }));
  // A tool is here when its folder is, or its program (never started yet), as Setup and doctor find it. Without the
  // Windows list of installed programs, which takes starting `reg`: this report starts nothing.
  let detected = {};
  try { detected = detect({ home: user, env, platform, realProfile: isRealProfile(root, env), uninstallNames: [] }) ?? {}; } catch { /* the folders still say */ }
  const leftAlone = readIgnoredTools({ home: root, env });
  const tools = (tool ? [tool] : PORTABLE_TOOLS).map((id) => {
    const ignored = leftAlone.includes(id);
    const present = !ignored && (toolPresent(root, id, env) || detected[id]?.present === true);
    const installed = isFile(join(user, ...INSTALLED[id]));
    const check = saved[id]?.current ?? null;
    const now = CHECKS[id] ? program(id) : null;
    const state = UNCHECKABLE[id] ? 'impossible' : !check ? 'never' : !now || sameProgram(now, check.program) ? 'current' : 'changed';
    const promises = PROMISES.map(({ id: key, title, tools: documented }) => {
      const claim = documented[id];
      const seen = check?.evidence?.[key];
      const level = seen?.level ?? claim.level;
      return {
        id: key, title, level, note: seen && seen.level !== claim.level ? seen.note : claim.note,
        basis: seen ? (state === 'changed' ? 'seen-before-update' : 'seen') : 'documented',
        ...(seen ? { seen: seen.note } : {}),
        // Less than the tool documents, seen on this computer: an update or a setting broke it.
        ...(seen && RANK[seen.level] < RANK[claim.level] ? { broken: true, expected: claim.level } : {}),
      };
    });
    const { verified = null } = record(id) ?? {};
    return {
      id, title: TOOL_TITLE[id], present, ignored, installed, start: START[id],
      check: { state, ...(check ? { version: check.version, at: check.at } : {}), ...(now?.package ? { installedVersion: now.package } : {}), ...(UNCHECKABLE[id] ? { reason: UNCHECKABLE[id] } : {}) },
      documentedOn: verified,
      counts: Object.fromEntries(LEVELS.map((level) => [level, promises.filter((item) => item.level === level).length])),
      warnings: present ? warningsFor(id, { user, env, installed }) : [],
      promises,
    };
  });
  return { schema: 'cairn.portability/1', tools };
}

const day = (at) => String(at).slice(0, 10);
const MARK = { applied: 'yes', asked: 'asked', missing: 'no' };

function checkLine({ id, check, documentedOn }) {
  if (check.state === 'impossible') return `Not checked: ${check.reason} Read in its documentation on ${documentedOn}.`;
  if (check.state === 'never') return `Never checked here: what follows is what its documentation says (read on ${documentedOn}). Check it: cairn portability check ${id}`;
  const seen = `Checked with version ${check.version ?? 'unknown'} on ${day(check.at)}`;
  if (check.state === 'changed') return `${seen}, but the tool changed since${check.installedVersion && check.installedVersion !== check.version ? ` (now ${check.installedVersion})` : ''}. Check it again: cairn portability check ${id}`;
  return `${seen}.`;
}

export function formatReport({ tools }, { all = false } = {}) {
  const lines = ['What holds in each tool: yes = the tool applies it, asked = only written in the instructions, no = not there.', ''];
  const shown = tools.filter(({ present, ignored }) => present || (tools.length === 1 && !ignored));
  if (shown.length > 1) {
    const width = Math.max(...PROMISES.map(({ title }) => title.length));
    lines.push(`${''.padEnd(width)}  ${shown.map(({ title }) => title.padEnd(12)).join('')}`.trimEnd());
    for (const { id, title } of PROMISES) {
      lines.push(`${title.padEnd(width)}  ${shown.map(({ promises }) => {
        const item = promises.find((entry) => entry.id === id);
        return `${MARK[item.level]}${item.broken ? ' !' : ''}`.padEnd(12);
      }).join('')}`.trimEnd());
    }
    lines.push('');
  }
  for (const tool of shown) {
    lines.push(`${tool.title}: ${tool.counts.applied} applied, ${tool.counts.asked} asked, ${tool.counts.missing} missing`, `  ${checkLine(tool)}`, `  Start with: ${tool.start}`);
    for (const warning of tool.warnings) lines.push(`  ! ${warning}`);
    for (const item of tool.promises.filter(({ broken }) => broken)) lines.push(`  ! Broken: ${item.title}. ${item.note}`);
    for (const item of tool.promises.filter(({ level, broken }) => !broken && (all || level !== 'applied'))) lines.push(`  ${MARK[item.level].padEnd(5)} ${item.title}. ${item.note}`);
    lines.push('');
  }
  const names = (kept) => tools.filter((entry) => !shown.includes(entry) && kept(entry)).map(({ title }) => title);
  const absent = names(({ ignored }) => !ignored);
  const leftAlone = names(({ ignored }) => ignored);
  if (leftAlone.length) lines.push(`Left alone, as you asked: ${leftAlone.join(', ')}.`);
  if (absent.length) lines.push(`Not on this computer: ${absent.join(', ')}.`);
  if (shown.length === 0) lines.push('No AI tool was found on this computer.');
  return lines.join('\n').trimEnd();
}

/** What one check says, promise by promise, with what changed since the one before. */
export function formatCheck(result, { previous = null } = {}) {
  if (result.status !== 'checked') return `${TOOL_TITLE[result.tool]}: ${result.status === 'impossible' ? 'cannot be checked' : result.status === 'not-installed' ? 'not checked' : 'the check failed'}. ${result.reason}`;
  const lines = [`${TOOL_TITLE[result.tool]} ${result.version ?? '(unknown version)'}, started for real with a stand-in model: no account, no credit.`, ''];
  for (const { id, title, tools } of PROMISES) {
    const seen = result.evidence[id];
    if (!seen) continue;
    const broken = RANK[seen.level] < RANK[tools[result.tool].level];
    lines.push(`  ${(broken ? 'BROKEN' : MARK[seen.level]).padEnd(7)}${title}. ${seen.note}`);
  }
  const unseen = PROMISES.filter(({ id }) => !result.evidence[id]).map(({ title }) => title);
  if (unseen.length) lines.push('', `Not seen in this check, still what the documentation says: ${unseen.join('; ')}.`);
  const changes = compareChecks(previous, result);
  if (previous) lines.push('', changes.length ? `Since the check of ${day(previous.at)} (version ${previous.version ?? 'unknown'}):` : `Nothing changed since the check of ${day(previous.at)} (version ${previous.version ?? 'unknown'}).`);
  for (const change of changes) lines.push(`  ${change.worse ? 'worse ' : 'better'} ${change.title}: ${MARK[change.from]} -> ${MARK[change.to]}. ${change.note}`);
  return lines.join('\n');
}

/** True when a check found less than the tool documents. */
export const isBroken = (result) => result.status === 'checked' && PROMISES.some(({ id, tools }) => result.evidence[id] && RANK[result.evidence[id].level] < RANK[tools[result.tool].level]);
