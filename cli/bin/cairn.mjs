#!/usr/bin/env node

import { INSTALL_ADAPTERS } from '../../adapters/index.mjs';
import { runDoctor, runDoctorReport } from '../commands/doctor.mjs';
import { runBrain } from '../commands/brain.mjs';
import { runMcp } from '../commands/mcp.mjs';
import { initBackup, runBackup } from '../../core/install/backup.mjs';
import { rollback, runInstall } from '../../core/install/install.mjs';
import { applyUpdate, checkUpdate, installInFreshProcess } from '../../core/install/update.mjs';
import { cairnHome } from '../../core/install/state.mjs';
import { withPacksHome } from '../../core/packs.mjs';
import { currentVersion } from '../../core/version.mjs';
import { runUsage } from '../commands/usage.mjs';
import { runConfig } from '../commands/config.mjs';
import { runInit } from '../commands/init.mjs';
import { runHook } from '../commands/hook.mjs';
import { runBrand } from '../commands/brand.mjs';
import { runPack } from '../commands/pack.mjs';
import { runNew } from '../commands/new.mjs';
import { runPreset } from '../commands/preset.mjs';
import { runPolicy } from '../commands/policy.mjs';
import { runCompat } from '../commands/compat.mjs';
import { runGuarantees } from '../commands/guarantees.mjs';
import { runRecipeCommand } from '../commands/recipe.mjs';
import { runTeam } from '../commands/team.mjs';
import { runSecurity } from '../commands/security.mjs';
import { runLint } from '../commands/lint.mjs';
import { runBudget, runCheck } from '../commands/check.mjs';
import { runEval } from '../commands/eval.mjs';
import { runAuditCommand } from '../commands/audit.mjs';
import { runPropose } from '../commands/propose.mjs';
import { runHub } from '../commands/hub.mjs';
import { runService } from '../commands/service.mjs';
import { runUninstallCommand } from '../commands/uninstall.mjs';
import { runVerify } from '../commands/verify.mjs';
import { runPortability } from '../commands/portability.mjs';
import { runBackupCommand } from '../commands/backup.mjs';
import { runBrief } from '../commands/brief.mjs';
import { runChangelog } from '../commands/changelog.mjs';
import { runStatusline } from '../commands/statusline.mjs';
import { runWorkspace } from '../commands/workspace.mjs';
import { runDemo } from '../commands/demo.mjs';
import { runSetup } from '../commands/setup.mjs';
import { runShowcase } from '../commands/showcase.mjs';
import { isEntry } from '../../core/entry.mjs';
import { runLogs } from '../commands/logs.mjs';
import { errorInfo, logEvent } from '../../core/log/events.mjs';

// Every command `run()` dispatches. The global help, `cairn <command> --help`, `cairn help <command>` and
// scripts/docs-check.mjs (every command is in docs/USER-GUIDE.md) read this list.
export const COMMANDS = Object.freeze([
  'setup', 'init', 'config', 'doctor', 'brief', 'changelog', 'security', 'lint', 'budget', 'check', 'eval', 'audit',
  'propose', 'hub', 'service', 'statusline', 'demo', 'showcase', 'install', 'verify', 'portability', 'update', 'backup', 'rollback',
  'uninstall', 'brain', 'usage', 'mcp', 'brand', 'new', 'pack', 'recipe', 'preset', 'policy', 'compat', 'guarantees', 'team', 'hook', 'logs',
]);

function helpText() {
  return `Cairn ${currentVersion()}

Usage:
  cairn --version
  cairn setup [--yes] [--brain <folder>] [--template work|life|base] [--preset <id>] [--tools <ids>] [--dry-run] [--json] [--home <dir>]
  cairn init [--vault <dir>] [--owner <name>] [--template <id|folder>] [--git]
  cairn config <get|set|list|path> [key] [value] [--home <dir>]
  cairn doctor [--json] [--home <dir>] [--vault <dir>] [--disable-user-layer] [--engines]
  cairn doctor --report [--out <file>] [--json] [--home <dir>] [--vault <dir>]
  cairn brief [--json] [--home <dir>] [--vault <dir>]
  cairn changelog [--since <version>|--last N] [--json] [--home <dir>] | cairn changelog --mark-seen [--home <dir>]
  cairn doctor --fix [--apply] [--json] [--home <dir>] [--vault <dir>]
  cairn logs [--since <30m|2h|7d>] [--level error|warn|info|debug] [--source <name>] [--limit N] [--follow] [--json] [--home <dir>]
  cairn logs <summary|status|on|off|detailed|path> [--days N] [--hours N] [--json] [--home <dir>]
  cairn security scan [--path <dir|file>] [--json]
  cairn lint [definitions] [--strict] [--json] [--rendered <dir>] [--root <packs dir>] [--personal <dir>] [--leak-guard]
  cairn budget [--json] [--home <dir>]
  cairn check [--strict] [--json] [--home <dir>]
  cairn eval replay [--scenario <id>] [--since YYYY-MM-DD] [--sessions <dir>] [--kiro-sessions <dir>] [--claude-sessions <dir>] [--scenarios <dir>] [--json] [--out <file>] [--no-write] [--home <dir>] [--strict]
  cairn eval compare <old.json> <new.json> [--json]
  cairn eval baseline (--before <from>..<to> --after <from>..<to> | --split <date>) [--min-sessions N] [--sessions <dir>] [--kiro-sessions <dir>] [--claude-sessions <dir>] [--scenarios <dir>] [--ledger <file>]   [--json] [--out <file>] [--home <dir>] [--strict] [--no-collect]
  cairn eval run --suite <dir> --tool <id> --arms <a,b> [--candidate <path>] [--reps N] [--model <id>] [--cap 5usd | --max-sessions N] [--seed S] [--split tune|heldout|all] [--task <id,..>] [--dry-run] [--yes] [--json] [--home <dir>] [--brain-fixture <dir>] [--pass-env <NAME>] [--profile <arm>=<dir> --profile-env <NAME>]
  cairn eval profile --tool <copilot|claude-code|kiro> [--json] [--home <dir>]
  cairn eval check --tool <copilot|claude-code|kiro> [--live] [--json] [--home <dir>]
  cairn audit [--days N] [--json] [--home <dir>] [--no-collect]
  cairn propose new --from-audit <finding-id> --kind <instruction-add|skill-add|note> --file <draft.md> [--home <dir>]
  cairn propose <list|show <id>|accept <id>|reject <id> [--reason <text>]|revert <id>> [--json] [--home <dir>]
  cairn hub [--port 4777] [--no-open] [--foreground] [--home <dir>] [--vault <dir>]
  cairn service <install|uninstall|start|stop|restart|status|open|run|autostart on|off> [--home <dir>] [--json]
  cairn statusline [--json] [--home <dir>] | cairn statusline --print-config [--home <dir>]
  cairn workspace <tools|list|run --tool <id> --cwd <dir> [--level ask|edits|plan] [--agent <name>] "<message>"> [--json] [--home <dir>]
  cairn workspace proof <session id> [--turn <n>] [--json] [--home <dir>]
  cairn demo [--dir <folder>] [--open] [--json]
  cairn showcase [--out <folder>] [--days N] [--json] [--home <dir>] [--vault <dir>]
  cairn install [--dry-run|--apply] [--force] [--json] [--home <dir>]
  cairn verify [copilot|vscode|kiro|claude-code|codex] [--json] [--home <dir>]
  cairn verify --live claude-code [--yes] [--timeout <seconds>] [--json] [--home <dir>]
  cairn portability [copilot|vscode|kiro|claude-code|codex] [--all] [--json] [--home <dir>]
  cairn portability check [copilot|claude-code|codex] [--timeout <seconds>] [--json] [--home <dir>]
  cairn update [--check|--apply] [--manifest <file>] [--home <dir>]
  cairn backup init --remote <url> [--json] [--home <dir>]
  cairn backup run [--vault <dir>] [--json] [--home <dir>]
  cairn backup status [--vault <dir>] [--json] [--home <dir>]
  cairn backup restore --to <empty dir> [--from <remote>] [--json] [--home <dir>]
  cairn brand <list|show <pack>|check <pack|folder>|tokens <pack|folder> --css> [--json] [--home <dir>]
  cairn new [<skill|agent|mode|rule|brain-template|pack> [<name>]] [--pack <id> | --dir <pack folder> | --personal] [--<field> <value>]... [--from <draft.json>] [--edit <name>] [--check] [--dry-run] [--no-publish] [--yes] [--json] [--home <dir>]
  cairn new list [--json] [--home <dir>]
  cairn new remove <skill|agent|mode|rule|brain-template> <name> [--pack <id> | --personal] [--dry-run] [--home <dir>]
  cairn new guide [<kind>] [--json]
  cairn pack <list|enable|disable|info> [name] [--dry-run] [--force (enable only)] [--json] [--home <dir>]
  cairn pack new <id> [--dir <folder>] [--title <text>] [--description <text>] [--kinds skills,agents,instructions,branding,recipes]
  cairn pack validate [<folder>] [--strict] [--json] [--org]
  cairn pack card <name | folder> [--check] [--json] [--org] [--home <dir>]
  cairn pack review <name | folder> [--json] [--home <dir>]
  cairn pack migrate <folder> [--write] [--json]
  cairn pack add <git https URL | folder> [--ref <tag|commit>] [--sha256 <hash>] [--org] [--strict] [--dry-run] [--home <dir>]
  cairn pack update <name> [<folder>] [--ref <tag|commit>] [--sha256 <hash>] [--strict] [--dry-run] [--home <dir>]
  cairn pack update --all [--strict] [--dry-run] [--home <dir>]
  cairn pack outdated [<name>...] [--json] [--home <dir>]
  cairn pack search [terms] [--index <file|https URL>] [--json]
  cairn pack sync [--dry-run] [--home <dir>]
  cairn pack remove <name> [--dry-run] [--home <dir>]
  cairn recipe list [--pack <folder>] [--json] [--home <dir>]
  cairn recipe show <name> [--pack <folder>] [--json] [--home <dir>]
  cairn recipe run <name> [<input>=<value>]... [--folder <dir>] [--pack <folder>] [--json] [--home <dir>]
  cairn recipe test [<name>] [--pack <folder>] [--json] [--home <dir>]
  cairn preset <list|show <id>> [--json] [--home <dir>]
  cairn preset apply <id> [--apply] [--json] [--home <dir>]
  cairn preset revert [--dry-run] [--json] [--home <dir>]
  cairn compat [--for <version>] [--json] [--home <dir>]
  cairn policy [--json] [--home <dir>]
  cairn guarantees [<id>] [--json] [--home <dir>] [--vault <dir>]
  cairn guarantees journal [on|off|clear] [--days N] [--json] [--home <dir>]
  cairn team model <list|set-tier|set-model|preset|save-preset|delete-preset|apply> [options] [--home <dir>]
  cairn team graph [--format mermaid|dot|json] [--home <dir>]
  cairn rollback [--to <timestamp>] [--json] [--home <dir>]
  cairn mcp serve [--vault <dir>]
  cairn hook <session-start|session-stop|post-edit> [--harness <id>]
  cairn uninstall [--dry-run|--apply] [--tool <id>] [--force] [--json] [--home <dir>]
  cairn usage <collect|report> [options]
  cairn usage savings [--days N] [--json]
  cairn usage whatif [--days N] [--tier light|standard|deep | --model <id>] [--json] [--home <dir>]
  cairn usage agents [--since 30d] [--explain] [--json]
  cairn usage probe <snapshot|diff [<before>] [<after>|now]> [--surface <name>|all] [--days N] [--json]
  cairn brain <info|lint|doctor|migrate|index|search|ask|query|usage|map|digest|capture|route|require|card|get|context|eval|new|set|append|link|log|curated|export|import|catalog|share|brains|use|add|list|garden|tend|adaptation|connect|sync|guard|timeline|handoff|import-memory> [options]
  cairn brain digest [--since YYYY-MM-DD|--days N] [--brain <id>|--all] [--budget TOKENS] [--json]
  cairn brain capture [text] [--type <t>] [--title <t>] [--summary <s>] [--source <s>] [--brain <id>] [--from-stdin] [--dry-run] [--json]
  cairn brain import-memory (--user | --project <dir> | --all-projects | --from <file>) [--brain <id>] [--max N] [--apply] [--json]
  cairn brain adaptation <id | folder> [--map <title|summary|type|tags|updated>=<field>]... [--write] [--json]
  cairn brain map [--brain <id>] [--format mermaid|dot|json] [--max N]
  cairn brain handoff ["<what was done>"|--from-stdin] [--title T] [--next "<step>"]... [--files a,b] [--branches x,y] [--machine NAME] [--dry-run] [--json]
  cairn brain handoff <--latest|--close> [--json]
  cairn brain template <list|show <id|folder>|validate <id|folder>|new <id> [--dir <folder>] [--extends <id>] [--zones "A,B"]> [--json]
  cairn help [<command>] | cairn <command> --help

Global options: --home <dir> (the Cairn home, default ~/.cairn), --vault <dir> and --json go after the command, or before it; --name=value is the same as --name value.

Commands:
  doctor   Check Node, detected agent tools and the engines (Slidev, Pandoc...) enabled packs require; --engines checks every known engine; --report writes a redacted support bundle; --fix plans the safe fixes, --fix --apply runs them; exit 2 when a finding is an error
  logs     Read the local diagnostic journal (event codes, timings and versions only, never notes, paths or messages); summary lists problems as LOG-xx findings; on, off, detailed (for 24 h) control it
  setup    Guided first run: checks, brain (configured, attached or new), preset, install preview then apply, verify, next steps; asks only in a terminal (no terminal and no --yes: prints the plan, exit 2)
  brief    Today's brief: setup health, brain changes, proposals, last verdicts, usage, updates, background jobs (no network)
  changelog  Release notes of this Cairn since the version you last marked as seen (--mark-seen); Why update and Compatibility first (no network)
  security Scan a directory or a file for secret patterns (exit 2 on findings, 1 when the scan cannot run)
  lint     Check shipped agent, skill and pack definitions (warnings; --strict fails)
  budget   Show always-loaded word budgets per harness for the enabled packs
  check    Run lint, budgets and render determinism (warnings; --strict fails)
  eval     Replay recorded Copilot sessions against behavior scenarios; compare results; before/after baseline; run a controlled A/B experiment (eval run)
  audit    Deterministic audit: budgets, unused agents/skills, duplicates, drift, replay, cost (no LLM)
  propose  Record, accept, reject or revert evidence-backed additions to your personal pack
  hub      Serve the local Cairn Hub (UI and JSON API) on 127.0.0.1; Ctrl+C stops it (opens the background hub when it runs)
  service  Run the hub in the background: start at sign-in, restart after updates, maintenance jobs
  statusline One line for Claude Code's status bar (brain, agent, model, tokens today, proposals); --print-config prints the setting
  workspace Drive Claude Code, Copilot CLI, Kiro CLI or Codex sessions from Cairn (the hub's Workspace from a terminal)
  demo     Create a sandbox Cairn home and sample brain to explore the hub safely; --open starts the hub on it
  showcase Write a folder for a presentation: key numbers with unit, source and date (README.md, numbers.json), team, brain map and timeline diagrams
  init     Create a new user-owned brain vault (default folder: Documents/cairn-brain, else ~/cairn-brain, as setup; --template: work by default, life, product, base, or a template folder)
  config   Read or update user Cairn configuration
  install  Preview or apply the user-level install into every supported tool (setup writes only into the detected ones)
  verify   Prove each installed tool sees what Cairn installed: agents, coordinator dispatch list, MCP server, models, drift (static; exit 1 on fail). --live starts the tool and spends credits: shows the cost, runs only with --yes
  portability  What each AI tool applies by itself, what is only asked of the model and what is missing. check starts the installed tool for real on a stand-in model, in a temporary home: no account, no credits; run it again after a tool update (exit 1 when something no longer holds)
  update   Check or apply updates from the git clone
  backup   Configure, run, check (status) or restore (into an empty folder) a private brain backup
  rollback Restore an install backup
  uninstall List (dry run) or remove what install wrote in each tool, after a backup; brains, config and packs stay
  brain    Inspect, migrate, lint, retrieve from and exchange a brain vault; map it as a diagram; list, show, validate or scaffold brain templates
  usage    Collect and report local tool usage; estimate brain savings; price Claude Code tokens with another model (whatif)
  mcp      Serve the brain over MCP (cairn mcp serve)
  brand    List, summarise and check the branding of packs; print a brand's design tokens as CSS variables
  new      Create an agent, skill, mode, rule, brain template or pack with Cairn's checks as you go (asks in a terminal); list, change or remove what you made
  pack     List, enable or disable packs; search the pack index; create, validate, add, update or remove an external pack
  preset   List, show, apply (a dry run unless --apply) or revert a starting profile: packs to add, model preset
  compat   Say what becomes of your packs and brains with this Cairn, or with another version before you take it (read-only)
  policy   Show the organisation policy of the installed org packs and every violation of the current config
  guarantees  What Cairn promises, each one checked on this computer (read-only, offline, no model; exit 1 when a promise is broken). <id> shows why, the limits and the tests behind one; journal lists every time Cairn itself went online
  team     Show or set each agent's model tier and each tool's tier model, and apply (render); graph the team as a diagram
  hook     Process agent session lifecycle hooks (run by the agent tools; never fails)
  help     Show this help, or one command's usage`;
}

function printHelp() {
  console.log(helpText());
}

/** The usage lines and the description of one command, from the global help. */
export function commandHelp(command) {
  const text = helpText();
  const usage = text.split('\n').filter((line) => new RegExp(`^\\s*cairn ${command}(\\s|$)`).test(line)
    || line.includes(`| cairn ${command} `));
  const description = text.split('\n').find((line) => new RegExp(`^  ${command}\\s{2,}`).test(line));
  const lines = ['Usage:', ...usage.map((line) => `  ${line.trim()}`)];
  if (description) lines.push('', `${command}: ${description.replace(new RegExp(`^  ${command}\\s+`), '')}`);
  lines.push('', 'Global options: --home <dir>, --vault <dir>, --json (where the command takes them); --name=value works too.');
  return lines.join('\n');
}

// Options every command takes may also come before the command: `cairn --home X doctor`.
const LEADING_OPTIONS = new Map([['--home', true], ['--vault', true], ['--json', false]]);

/** `--name=value` becomes `--name value`, and leading global options move after the command. */
export function normalizeArgs(args) {
  const out = [];
  let passthrough = false;
  for (const argument of args) {
    if (passthrough || typeof argument !== 'string') { out.push(argument); continue; }
    if (argument === '--') { passthrough = true; out.push(argument); continue; }
    const match = /^(--[A-Za-z][\w-]*)=([\s\S]*)$/.exec(argument);
    if (match) out.push(match[1], match[2]);
    else out.push(argument);
  }
  const leading = [];
  while (out.length && LEADING_OPTIONS.has(out[0])) {
    const takesValue = LEADING_OPTIONS.get(out[0]);
    if (takesValue && (out[1] === undefined || out[1].startsWith('-'))) break;
    leading.push(...out.splice(0, takesValue ? 2 : 1));
  }
  if (!out.length) return [];
  if (!leading.length) return out;
  return [out[0], ...out.slice(1), ...leading];
}

function wantsHelp(rest) {
  const end = rest.indexOf('--');
  return (end === -1 ? rest : rest.slice(0, end)).some((argument) => argument === '--help' || argument === '-h');
}

// External packs are read from the Cairn home of the running command: `--home <dir>` when given.
export async function main(rawArgs) {
  const args = normalizeArgs(rawArgs);
  const at = args.indexOf('--home');
  const home = at >= 0 && args[at + 1] && !args[at + 1].startsWith('--') ? args[at + 1] : undefined;
  const json = wantsJson(args);
  const watch = json ? watchOutput() : null;
  const started = performance.now();
  let code;
  let failure = null;
  // Last line of defence: a user sees one line saying what went wrong, never a stack trace
  // (CAIRN_DEBUG=1 prints it for a bug report).
  try {
    code = home === undefined ? await run(args) : await withPacksHome(cairnHome(home), () => run(args));
  } catch (error) {
    if (process.env.CAIRN_DEBUG) console.error(error?.stack ?? error);
    else console.error(`cairn: ${error?.message ?? error}`);
    code = 1;
    failure = error;
  } finally {
    watch?.restore();
  }
  logCommand(args, { home, code, failure, json, ms: performance.now() - started });
  // With --json, a failure that printed nothing on stdout still gives JSON there: {"error":{"message"}}.
  if (watch && code !== 0 && !watch.stdout) {
    const message = watch.stderr.trim().replace(/^cairn: /, '') || `cairn exited with code ${code}`;
    process.stdout.write(`${JSON.stringify({ schema: 'cairn.error/1', error: { message, exitCode: code } }, null, 2)}\n`);
  }
  return code;
}

// Called by tools many times a minute: in the journal only when they fail, or in detailed mode.
const FREQUENT = new Set(['hook', 'statusline', 'mcp']);

/**
 * One line per command in the diagnostic journal (core/log/events.mjs): the command, its subcommand when
 * the help names it, the exit code and the time it took. Never the other arguments: they may be paths,
 * note titles or text a person typed.
 */
export function commandEvent(args, { code, failure = null, json = false, ms }) {
  const [command, rest0] = args;
  const known = COMMANDS.includes(command) ? command : 'unknown';
  let sub;
  if (known !== 'unknown' && typeof rest0 === 'string' && /^[a-z][a-z-]{0,31}$/.test(rest0)) {
    if (subcommandsOf(known).has(rest0)) sub = rest0;
  }
  // The desktop app asks `service status` every 15 seconds: like hooks, a line only when it fails.
  const frequent = FREQUENT.has(known) || known === 'logs' || (known === 'service' && sub === 'status');
  const level = failure ? 'error' : code !== 0 ? 'warn' : frequent ? 'debug' : 'info';
  return { level, fields: { command: known, sub, exit: code, ms, json, ...(failure ? errorInfo(failure) : {}) } };
}

const subcommands = new Map();
/** The subcommand words the help names for a command: `cairn brain <info|lint|…>`, `cairn backup run`. */
export function subcommandsOf(command) {
  if (!subcommands.has(command)) {
    const words = new Set();
    for (const line of helpText().split('\n')) {
      const match = new RegExp(`cairn ${command} (<[^>]+>|[a-z][a-z-]*)`).exec(line);
      if (!match) continue;
      for (const choice of match[1].replace(/[<>]/g, '').split('|')) {
        const word = choice.trim().split(/\s+/)[0];
        if (/^[a-z][a-z-]*$/.test(word)) words.add(word);
      }
    }
    subcommands.set(command, words);
  }
  return subcommands.get(command);
}

function logCommand(args, { home, ...result }) {
  // The hub and the background service write their own start and stop lines.
  if (args[0] === undefined || ['--version', '-v', 'version', 'help', '--help', '-h'].includes(args[0])) return;
  const { level, fields } = commandEvent(args, result);
  logEvent('cli.command', fields, { home, level });
}

function wantsJson(args) {
  const end = args.indexOf('--');
  return (end === -1 ? args : args.slice(0, end)).includes('--json');
}

// Notes whether anything went to stdout and keeps what went to stderr (still printed as usual).
function watchOutput() {
  const state = { stdout: false, stderr: '' };
  const out = process.stdout.write;
  const err = process.stderr.write;
  process.stdout.write = function write(chunk, ...rest) {
    if (chunk && chunk.length) state.stdout = true;
    return out.call(this, chunk, ...rest);
  };
  process.stderr.write = function write(chunk, ...rest) {
    if (state.stderr.length < 8192) state.stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return err.call(this, chunk, ...rest);
  };
  state.restore = () => {
    process.stdout.write = out;
    process.stderr.write = err;
  };
  return state;
}

async function run(args) {
  const [command, ...rest] = args;

  if (command === '--version' || command === '-v' || command === 'version') {
    console.log(currentVersion());
    return 0;
  }

  // `cairn <command> --help`, `cairn <command> -h` and `cairn help <command>`: that command's usage, exit 0.
  if (command === 'help' && COMMANDS.includes(rest[0])) {
    console.log(commandHelp(rest[0]));
    return 0;
  }
  if (COMMANDS.includes(command) && wantsHelp(rest)) {
    console.log(commandHelp(command));
    return 0;
  }

  if (command === 'doctor') {
    let home;
    let vault;
    let disableUserLayer = false;
    let allEngines = false;
    let report = false;
    let out;
    let fix = false;
    let apply = false;
    for (let index = 0; index < rest.length; index += 1) {
      const argument = rest[index];
      if (argument === '--json') continue;
      if (argument === '--fix') { fix = true; continue; }
      if (argument === '--apply') { apply = true; continue; }
      if (argument === '--disable-user-layer') { disableUserLayer = true; continue; }
      if (argument === '--engines') { allEngines = true; continue; }
      if (argument === '--report') { report = true; continue; }
      if (argument !== '--home' && argument !== '--vault' && argument !== '--out') {
        console.error(`Unknown doctor option: ${argument}`);
        return 1;
      }
      const value = rest[++index];
      if (!value || value.startsWith('--')) {
        console.error(`${argument} requires a value`);
        return 1;
      }
      if (argument === '--home') home = value;
      else if (argument === '--out') out = value;
      else vault = value;
    }
    if (out !== undefined && !report) {
      console.error('--out goes with --report');
      return 1;
    }
    if (report) return runDoctorReport({ json: rest.includes('--json'), home, vault, out });
    if (apply && !fix) {
      console.error('doctor --apply goes with --fix: cairn doctor --fix shows the plan, --fix --apply runs it');
      return 1;
    }
    return await runDoctor({ json: rest.includes('--json'), home, vault, disableUserLayer, allEngines, fix, apply });
  }

  if (command === 'brain') return await runBrain(rest);
  if (command === 'logs') return await runLogs(rest);
  if (command === 'brief') return runBrief(rest);
  if (command === 'changelog') return runChangelog(rest);
  if (command === 'init') return await runInit(rest);
  if (command === 'config') return await runConfig(rest);
  if (command === 'usage') return await runUsage(rest);
  if (command === 'mcp') return await runMcp(rest);
  if (command === 'brand') return runBrand(rest);
  if (command === 'new') return await runNew(rest);
  if (command === 'pack') return await runPack(rest);
  if (command === 'preset') return await runPreset(rest);
  if (command === 'policy') return runPolicy(rest);
  if (command === 'compat') return runCompat(rest);
  if (command === 'guarantees') return runGuarantees(rest);
  if (command === 'recipe') return runRecipeCommand(rest);
  if (command === 'team') return await runTeam(rest);
  if (command === 'hook') return await runHook(rest);
  if (command === 'lint') return runLint(rest);
  if (command === 'budget') return await runBudget(rest);
  if (command === 'check') return await runCheck(rest);
  if (command === 'eval') return await runEval(rest);
  if (command === 'audit') return await runAuditCommand(rest);
  if (command === 'propose') return runPropose(rest);
  if (command === 'hub') return await runHub(rest);
  if (command === 'service') return await runService(rest);
  if (command === 'uninstall') return await runUninstallCommand(rest);
  if (command === 'verify') return await runVerify(rest);
  if (command === 'portability') return await runPortability(rest);
  if (command === 'statusline') return await runStatusline(rest);
  if (command === 'workspace') return await runWorkspace(rest);
  if (command === 'demo') return await runDemo(rest);
  if (command === 'setup') return await runSetup(rest);
  if (command === 'showcase') return runShowcase(rest);
  if (command === 'security') {
    try {
      return await runSecurity(rest);
    } catch (error) {
      console.error(error.message);
      return 1;
    }
  }
  if (command === 'backup' && (rest[0] === 'status' || rest[0] === 'restore')) return await runBackupCommand(rest[0], rest.slice(1));
  if (command === 'install' || command === 'rollback' || command === 'backup' || command === 'update') {
    return await runInstallCommand(command, rest);
  }

  if (command === undefined || command === 'help' || command === '--help' || command === '-h') {
    printHelp();
    return 0;
  }

  async function runInstallCommand(command, args) {
    try {
      let home;
      let to;
      let remote;
      let manifest;
      let vault;
      let apply = false;
      let dryRun = false;
      let force = false;
      let check = false;
      const subcommand = command === 'backup' ? args[0] : null;
      const start = subcommand ? 1 : 0;
      for (let index = start; index < args.length; index += 1) {
        const argument = args[index];
        const value = () => {
          const next = args[++index];
          if (!next || next.startsWith('--')) throw new Error(`${argument} requires a value`);
          return next;
        };
        if (argument === '--home') home = value();
        // The output is JSON already: --json is accepted for scripts that always pass it.
        else if (argument === '--json') continue;
        else if (command === 'rollback' && argument === '--to') to = value();
        else if (command === 'backup' && subcommand === 'init' && argument === '--remote') remote = value();
        else if (command === 'update' && argument === '--manifest') manifest = value();
        else if (command === 'backup' && subcommand === 'run' && argument === '--vault') vault = value();
        else if (command === 'install' && argument === '--apply') apply = true;
        else if (command === 'install' && argument === '--dry-run') dryRun = true;
        else if (command === 'install' && argument === '--force') force = true;
        else if (command === 'update' && argument === '--check') {
          check = true;
        } else if (command === 'update' && argument === '--apply') {
          apply = true;
        } else throw new Error(`Unknown ${command} option: ${argument}`);
      }
      let result;
      if (command === 'install') {
        if (apply && dryRun) throw new Error('install cannot use --apply and --dry-run together');
        result = runInstall({ home, apply, force, adapters: [...INSTALL_ADAPTERS] });
      } else if (command === 'rollback') {
        result = rollback({ home, to });
      } else if (command === 'update') {
        if (check && apply) throw new Error('update cannot use --check and --apply together');
        if (manifest && !check) throw new Error('update --manifest requires --check');
        result = apply
          ? applyUpdate({
            manifest,
            // In a new process: this one still runs the code it loaded before the pull.
            install: () => installInFreshProcess({ home }),
          })
          : checkUpdate({ manifest });
      } else if (subcommand === 'init') result = initBackup({ home, remote });
      else if (subcommand === 'run') result = runBackup({ home, vault });
      else throw new Error('backup requires init, run, status or restore');
      const output = await result;
      // Each answer names its schema (docs/STABILITY.md, "--json outputs"); a result's own `schema` wins.
      const schema = command === 'backup' ? `cairn.backup-${subcommand}/1` : `cairn.${command}/1`;
      console.log(JSON.stringify(output && typeof output === 'object' && !Array.isArray(output) ? { schema, ...output } : output, null, 2));
      if (subcommand === 'run' && output.skipped?.length) {
        const files = [...new Set(output.skipped.map(({ file }) => file))];
        console.error(`Note: ${files.length} private (privacy-red) note(s) kept on this computer, not in the backup: ${files.join(', ')}.`);
      }
      return 0;
    } catch (error) {
      console.error(error.message);
      return 1;
    }
  }

  console.error(`Unknown command: ${command}`);
  printHelp();
  return 1;
}

/**
 * `cairn brain search … | head -1` closes the pipe while Cairn is still writing: stop quietly, as Unix
 * tools do, instead of printing an EPIPE stack trace. Any other stream error is still thrown.
 */
export function quietOnBrokenPipe(stream, exit = (code) => process.exit(code)) {
  stream.on('error', (error) => {
    if (error?.code === 'EPIPE') exit(process.exitCode ?? 0);
    else throw error;
  });
}

if (isEntry(import.meta.url)) {
  quietOnBrokenPipe(process.stdout);
  // A crash that escapes main() (an error thrown in a callback) still leaves a line in the journal.
  process.on('uncaughtExceptionMonitor', (error) => {
    const at = process.argv.indexOf('--home');
    logEvent('cli.crash', { command: COMMANDS.includes(process.argv[2]) ? process.argv[2] : 'unknown', ...errorInfo(error) }, { home: at > 0 ? process.argv[at + 1] : undefined, level: 'error' });
  });
  process.exitCode = await main(process.argv.slice(2));
// The background hub (cairn service) reads the exit code to restart it: exit now, whatever handles remain.
if (process.argv[2] === 'hub' && process.argv.includes('--supervised')) process.exit(process.exitCode);
}
