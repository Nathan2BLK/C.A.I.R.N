#!/usr/bin/env node

import { INSTALL_ADAPTERS } from '../../adapters/index.mjs';
import { runDoctor, runDoctorReport } from '../commands/doctor.mjs';
import { runBrain } from '../commands/brain.mjs';
import { runMcp } from '../commands/mcp.mjs';
import { initBackup, runBackup } from '../../core/install/backup.mjs';
import { rollback, runInstall } from '../../core/install/install.mjs';
import { applyUpdate, checkUpdate } from '../../core/install/update.mjs';
import { cairnHome } from '../../core/install/state.mjs';
import { withPacksHome } from '../../core/packs.mjs';
import { currentVersion } from '../../core/version.mjs';
import { runUsage } from '../commands/usage.mjs';
import { runConfig } from '../commands/config.mjs';
import { runInit } from '../commands/init.mjs';
import { runHook } from '../commands/hook.mjs';
import { runBrand } from '../commands/brand.mjs';
import { runPack } from '../commands/pack.mjs';
import { runPreset } from '../commands/preset.mjs';
import { runPolicy } from '../commands/policy.mjs';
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
import { runBackupCommand } from '../commands/backup.mjs';
import { runBrief } from '../commands/brief.mjs';
import { runChangelog } from '../commands/changelog.mjs';
import { runStatusline } from '../commands/statusline.mjs';
import { runWorkspace } from '../commands/workspace.mjs';
import { runDemo } from '../commands/demo.mjs';
import { runSetup } from '../commands/setup.mjs';
import { runShowcase } from '../commands/showcase.mjs';
import { isEntry } from '../../core/entry.mjs';

function printHelp() {
  console.log(`Cairn ${currentVersion()}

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
  cairn security scan [--path <dir>] [--json]
  cairn lint [definitions] [--strict] [--json] [--rendered <dir>] [--root <packs dir>] [--personal <dir>] [--leak-guard]
  cairn budget [--json] [--home <dir>]
  cairn check [--strict] [--json] [--home <dir>]
  cairn eval replay [--scenario <id>] [--since YYYY-MM-DD] [--sessions <dir>] [--kiro-sessions <dir>] [--claude-sessions <dir>] [--scenarios <dir>] [--json] [--out <file>] [--no-write] [--home <dir>] [--strict]
  cairn eval compare <old.json> <new.json> [--json]
  cairn eval baseline (--before <from>..<to> --after <from>..<to> | --split <date>) [--min-sessions N] [--sessions <dir>] [--kiro-sessions <dir>] [--claude-sessions <dir>] [--scenarios <dir>] [--ledger <file>]   [--json] [--out <file>] [--home <dir>] [--strict] [--no-collect]
    cairn audit [--days N] [--json] [--home <dir>] [--no-collect]
  cairn propose new --from-audit <finding-id> --kind <instruction-add|skill-add|note> --file <draft.md> [--home <dir>]
  cairn propose <list|show <id>|accept <id>|reject <id> [--reason <text>]|revert <id>> [--json] [--home <dir>]
  cairn hub [--port 4777] [--no-open] [--foreground] [--home <dir>] [--vault <dir>]
  cairn service <install|uninstall|start|stop|restart|status|open|run|autostart on|off> [--home <dir>] [--json]
  cairn statusline [--json] [--home <dir>] | cairn statusline --print-config [--home <dir>]
  cairn workspace <tools|list|run --tool <id> --cwd <dir> [--level ask|edits|plan] [--agent <name>] "<message>"> [--json] [--home <dir>]
  cairn demo [--dir <folder>] [--open] [--json]
  cairn showcase [--out <folder>] [--days N] [--json] [--home <dir>] [--vault <dir>]
  cairn install [--dry-run|--apply] [--home <dir>]
  cairn verify [copilot|vscode|kiro|claude-code] [--json] [--home <dir>]
  cairn verify --live claude-code [--yes] [--timeout <seconds>] [--json] [--home <dir>]
  cairn update [--check|--apply] [--manifest <file>] [--home <dir>]
  cairn backup <init|run> [--remote <url>] [--home <dir>] [--vault <dir>]
  cairn backup status [--vault <dir>] [--json] [--home <dir>]
  cairn backup restore --to <empty dir> [--from <remote>] [--json] [--home <dir>]
  cairn brand <list|show <pack>|check <pack|folder>|tokens <pack|folder> --css> [--json] [--home <dir>]
  cairn pack <list|enable|disable|info> [name] [--dry-run] [--force (enable only)] [--home <dir>]
  cairn pack new <id> [--dir <folder>] [--title <text>] [--description <text>] [--kinds skills,agents,instructions,branding]
  cairn pack validate [<folder>] [--strict] [--json] [--org]
  cairn pack add <git https URL | folder> [--ref <tag|commit>] [--sha256 <hash>] [--org] [--strict] [--dry-run] [--home <dir>]
  cairn pack update <name> [<folder>] [--ref <tag|commit>] [--sha256 <hash>] [--strict] [--dry-run] [--home <dir>]
  cairn pack update --all [--strict] [--dry-run] [--home <dir>]
  cairn pack outdated [<name>...] [--json] [--home <dir>]
  cairn pack search [terms] [--index <file|https URL>] [--json]
  cairn pack sync [--dry-run] [--home <dir>]
  cairn pack remove <name> [--dry-run] [--home <dir>]
  cairn preset <list|show <id>> [--json] [--home <dir>]
  cairn preset apply <id> [--apply] [--json] [--home <dir>]
  cairn preset revert [--dry-run] [--json] [--home <dir>]
  cairn policy [--json] [--home <dir>]
  cairn team model <list|set-tier|set-model|preset|save-preset|delete-preset|apply> [options] [--home <dir>]
  cairn team graph [--format mermaid|dot|json] [--home <dir>]
  cairn rollback [--to <timestamp>] [--home <dir>]
  cairn uninstall [--dry-run|--apply] [--tool <id>] [--force] [--json] [--home <dir>]
  cairn usage <collect|report> [options]
  cairn usage savings [--days N] [--json]
  cairn usage whatif [--days N] [--tier light|standard|deep | --model <id>] [--json] [--home <dir>]
  cairn usage agents [--since 30d] [--json]
  cairn usage probe <snapshot|diff [<before>] [<after>|now]> [--surface <name>|all] [--days N] [--json]
  cairn brain <info|lint|doctor|migrate|index|search|ask|query|usage|map|digest|capture|route|require|card|get|context|eval|new|set|append|link|log|curated|export|import|catalog|share|brains|use|add|list|garden|connect|sync|guard|timeline|handoff|import-memory> [options]
  cairn brain digest [--since YYYY-MM-DD|--days N] [--brain <id>|--all] [--budget TOKENS] [--json]
  cairn brain capture [text] [--type <t>] [--title <t>] [--summary <s>] [--source <s>] [--brain <id>] [--from-stdin] [--dry-run] [--json]
  cairn brain import-memory (--user | --project <dir> | --all-projects | --from <file>) [--brain <id>] [--max N] [--apply] [--json]
  cairn brain map [--brain <id>] [--format mermaid|dot|json] [--max N]
  cairn brain handoff ["<what was done>"|--from-stdin] [--title T] [--next "<step>"]... [--files a,b] [--branches x,y] [--machine NAME] [--dry-run] [--json]
  cairn brain handoff <--latest|--close> [--json]
  cairn brain template <list|show <id|folder>|validate <id|folder>|new <id> [--dir <folder>] [--extends <id>] [--zones "A,B"]> [--json]
  cairn help

Commands:
  doctor   Check Node, detected agent tools and the engines (Slidev, Pandoc...) enabled packs require; --engines checks every known engine; --report writes a redacted support bundle; --fix plans the safe fixes, --fix --apply runs them
  setup    Guided first run: checks, brain (configured, attached or new), preset, install preview then apply, verify, next steps; asks only in a terminal (no terminal and no --yes: prints the plan, exit 2)
  brief    Today's brief: setup health, brain changes, proposals, last verdicts, usage, updates, background jobs (no network)
  changelog  Release notes of this Cairn since the version you last marked as seen (--mark-seen); Why update and Compatibility first (no network)
  security Scan a directory for secret patterns
  lint     Check shipped agent, skill and pack definitions (warnings; --strict fails)
  budget   Show always-loaded word budgets per harness for the enabled packs
  check    Run lint, budgets and render determinism (warnings; --strict fails)
  eval     Replay recorded Copilot sessions against behavior scenarios; compare results; before/after baseline
  audit    Deterministic audit: budgets, unused agents/skills, duplicates, drift, replay, cost (no LLM)
  propose  Record, accept, reject or revert evidence-backed additions to your personal pack
  hub      Serve the local Cairn Hub (UI and JSON API) on 127.0.0.1; Ctrl+C stops it (opens the background hub when it runs)
  service  Run the hub in the background: start at sign-in, restart after updates, maintenance jobs
  statusline One line for Claude Code's status bar (brain, agent, model, tokens today, proposals); --print-config prints the setting
  workspace Drive Claude Code, Copilot CLI, Kiro CLI or Codex sessions from Cairn (the hub's Workspace from a terminal)
  demo     Create a sandbox Cairn home and sample brain to explore the hub safely; --open starts the hub on it
  showcase Write a folder for a presentation: key numbers with unit, source and date (README.md, numbers.json), team, brain map and timeline diagrams
  init     Create a new user-owned brain vault (--template: work by default, life, product, base, or a template folder)
  config   Read or update user Cairn configuration
  install  Preview or apply the user-level install
  verify   Prove each installed tool sees what Cairn installed: agents, coordinator dispatch list, MCP server, models, drift (static; exit 1 on fail). --live starts the tool and spends credits: shows the cost, runs only with --yes
  update   Check or apply updates from the git clone
  backup   Configure, run, check (status) or restore (into an empty folder) a private brain backup
  rollback Restore an install backup
  uninstall List (dry run) or remove what install wrote in each tool, after a backup; brains, config and packs stay
  brain    Inspect, migrate, lint, retrieve from and exchange a brain vault; map it as a diagram; list, show, validate or scaffold brain templates
  usage    Collect and report local tool usage; estimate brain savings; price Claude Code tokens with another model (whatif)
  mcp      Serve the brain over MCP (cairn mcp serve)
  brand    List, summarise and check the branding of packs; print a brand's design tokens as CSS variables
  pack     List, enable or disable packs; search the pack index; create, validate, add, update or remove an external pack
  preset   List, show, apply (a dry run unless --apply) or revert a starting profile: packs to add, model preset
  policy   Show the organisation policy of the installed org packs and every violation of the current config
  team     Show or set each agent's model tier and each tool's tier model, and apply (render); graph the team as a diagram
  hook     Process agent session lifecycle hooks
  help     Show this help`);
}

// External packs are read from the Cairn home of the running command: `--home <dir>` when given.
export async function main(args) {
  const at = args.indexOf('--home');
  const home = at >= 0 && args[at + 1] && !args[at + 1].startsWith('--') ? args[at + 1] : undefined;
  return home === undefined ? run(args) : withPacksHome(cairnHome(home), () => run(args));
}

async function run(args) {
  const [command, ...rest] = args;

  if (command === '--version' || command === '-v' || command === 'version') {
    console.log(currentVersion());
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
  if (command === 'brief') return runBrief(rest);
  if (command === 'changelog') return runChangelog(rest);
  if (command === 'init') return await runInit(rest);
  if (command === 'config') return await runConfig(rest);
  if (command === 'usage') return await runUsage(rest);
  if (command === 'mcp') return await runMcp(rest);
  if (command === 'brand') return runBrand(rest);
  if (command === 'pack') return await runPack(rest);
  if (command === 'preset') return await runPreset(rest);
  if (command === 'policy') return runPolicy(rest);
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
            install: () => runInstall({
              home, apply: true, adapters: [...INSTALL_ADAPTERS],
            }),
          })
          : checkUpdate({ manifest });
      } else if (subcommand === 'init') result = initBackup({ home, remote });
      else if (subcommand === 'run') result = runBackup({ home, vault });
      else throw new Error('backup requires init, run, status or restore');
      console.log(JSON.stringify(await result, null, 2));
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
  process.exitCode = await main(process.argv.slice(2));
// The background hub (cairn service) reads the exit code to restart it: exit now, whatever handles remain.
if (process.argv[2] === 'hub' && process.argv.includes('--supervised')) process.exit(process.exitCode);
}
