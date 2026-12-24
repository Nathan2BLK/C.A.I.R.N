// What Codex allows before Cairn is asked: commands already allowed in the person's own rules, and a `.codex` folder
// that comes with the project, which Codex follows because its adapter trusts the session folder. Cairn cannot switch
// these off, so the session says it at its start. Only read here, never changed.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { realPathOf } from '../security/real-path.mjs';

const MAX_RULE_FILE = 1024 * 1024;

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
  try { return statSync(file).size > MAX_RULE_FILE || mayAllow(readFileSync(file, 'utf8')); } catch { return true; }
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

/** The warnings to show when a Codex session starts in `cwd`; empty when Codex has no such settings. */
export function codexSettingsWarnings({ cwd, env = process.env, home = homedir() }) {
  const own = env.CODEX_HOME || join(home, '.codex');
  const out = [];
  if (ruleFiles(own).some(allows)) {
    out.push(`Codex already allows some commands in its own rules (${join(own, 'rules')}). It runs them without asking Cairn, even at Plan only. To be asked again, remove them there.`);
  }
  const brought = projectFolders(cwd, own).filter((folder) => ['config.toml', 'hooks.json'].some((name) => existsSync(join(folder, name))) || ruleFiles(folder).length);
  if (brought.length) {
    out.push(`This project has its own Codex settings (${brought.join(', ')}). Codex follows them, and what they allow or start does not come to Cairn, even at Plan only. If you did not write them, read them before you go on.`);
  }
  return out;
}
