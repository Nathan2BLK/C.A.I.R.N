// What Codex allows before Cairn is asked: commands already allowed in the person's own rules, hooks that answer for
// them, connected tools approved in advance, and a `.codex` folder that comes with the project, which Codex follows
// because its adapter trusts the session folder. Cairn cannot switch these off, so the session says it at its start.
// Only read here, never changed.
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { readFileWithStat } from '../fs/json.mjs';
import { realPathOf } from '../security/real-path.mjs';

const MAX_RULE_FILE = 1024 * 1024;

/** The lines of a small file that count, comments aside; empty when there is none to read. */
function settingsOf(file) {
  try { return (readFileWithStat(file, { maxBytes: MAX_RULE_FILE }).text ?? '').replace(/^[ \t]*#.*$/gm, ''); } catch { return ''; }
}

function ruleFiles(folder) {
  try { return readdirSync(join(folder, 'rules')).filter((name) => name.endsWith('.rules')).map((name) => join(folder, 'rules', name)); } catch { return []; }
}

/** True when a rules file may allow something. A rule without a decision allows; a file Cairn cannot read may too. */
export function mayAllow(text) {
  const code = text.split('\n').map((line) => line.replace(/^\s*#.*$/, '')).join('\n');
  const rules = code.match(/\b(?:prefix_rule|network_rule)\s*\(/g)?.length ?? 0;
  const strict = code.match(/\bdecision\s*=\s*["'](?:prompt|forbidden|deny)["']/g)?.length ?? 0;
  return rules > strict;
}

function allows(file) {
  try { const { text } = readFileWithStat(file, { maxBytes: MAX_RULE_FILE }); return text === null || mayAllow(text); } catch { return true; }
}

/** The `.codex` folders of the project: from the session folder up to the git project it is in, never the person's own. */
function projectFolders(cwd, own) {
  const seen = [];
  for (let at = cwd; ; at = dirname(at)) {
    seen.push(join(at, '.codex'));
    if (existsSync(join(at, '.git'))) break;
    if (dirname(at) === at) { seen.length = 1; break; } // not a git project: Codex reads the session folder alone
  }
  const mine = realPathOf(own) ?? own;
  return seen.filter((folder) => existsSync(folder) && (realPathOf(folder) ?? folder) !== mine);
}

/**
 * On a separate copy (a git worktree) that has a `.codex` folder, Codex takes the hooks of the same folder in the
 * main checkout, committed or not. The ones there that hold some.
 */
function mainFolderHooks(cwd) {
  let root = cwd;
  while (!existsSync(join(root, '.git'))) { if (dirname(root) === root) return []; root = dirname(root); }
  const link = /^gitdir: (.+)$/m.exec(settingsOf(join(root, '.git')))?.[1].trim();
  const main = link && /^(.+)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/.exec(resolve(root, link))?.[1];
  if (!main) return [];
  const out = [];
  for (let at = cwd; ; at = dirname(at)) {
    const folder = join(main, relative(root, at), '.codex');
    if (existsSync(join(at, '.codex')) && (existsSync(join(folder, 'hooks.json')) || /\bhooks\b/.test(settingsOf(join(folder, 'config.toml'))))) out.push(folder);
    if (at === root) return out;
  }
}

/** The warnings to show when a Codex session starts in `cwd`; empty when Codex has no such settings. */
export function codexSettingsWarnings({ cwd, env = process.env, home = homedir() }) {
  const own = env.CODEX_HOME || join(home, '.codex');
  const out = [];
  if (ruleFiles(own).some(allows)) {
    out.push(`Codex already allows some commands in its own rules (${join(own, 'rules')}). It runs them without asking Cairn, even at Plan only. To be asked again, remove them there.`);
  }
  const config = settingsOf(join(own, 'config.toml'));
  if (/\bPermissionRequest\b/.test(config + settingsOf(join(own, 'hooks.json')))) {
    out.push(`One of your own Codex hooks can answer Codex's questions for you (PermissionRequest, in ${own}). What it allows does not come to Cairn, even at Plan only.`);
  }
  if (/approval_mode["']?\s*=\s*["']approve["']/.test(config)) {
    out.push(`Your Codex settings approve some connected tools in advance (${join(own, 'config.toml')}). Codex uses them without asking Cairn, even at Plan only.`);
  }
  const brought = [...projectFolders(cwd, own).filter((folder) => ['config.toml', 'hooks.json'].some((name) => existsSync(join(folder, name))) || ruleFiles(folder).length), ...mainFolderHooks(cwd)];
  if (brought.length) {
    out.push(`This project has its own Codex settings (${brought.join(', ')}). Codex follows them, and what they allow or start does not come to Cairn, even at Plan only. If you did not write them, read them before you go on.`);
  }
  return out;
}
