#!/usr/bin/env node

import { runDoctor } from '../commands/doctor.mjs';
import { runBrain } from '../commands/brain.mjs';
import { runMcp } from '../commands/mcp.mjs';
import { initBackup, runBackup } from '../../core/install/backup.mjs';
import { rollback, runInstall } from '../../core/install/install.mjs';
import { checkUpdate } from '../../core/install/update.mjs';
import { runUsage } from '../commands/usage.mjs';
import { copilotAdapter } from '../../adapters/copilot/index.mjs';
import { kiroAdapter } from '../../adapters/kiro/index.mjs';
import { vscodeAdapter } from '../../adapters/vscode/index.mjs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const version = '0.3.0';

function printHelp() {
  console.log(`Cairn ${version}

Usage:
  cairn --version
  cairn doctor [--json] [--home <dir>] [--vault <dir>]
  cairn install [--dry-run|--apply] [--home <dir>]
  cairn update --check [--manifest <file>]
  cairn backup <init|run> [--remote <url>] [--home <dir>] [--vault <dir>]
  cairn rollback [--to <timestamp>] [--home <dir>]
  cairn usage <collect|report> [options]
  cairn brain <info|lint|migrate|index|search|get|context|new|set|append|link|log|curated|export|import|catalog|share|brains> [options]
  cairn help

Commands:
  doctor   Check Node and detected agent tools
  install  Preview or apply the user-level install
  update   Check a local update manifest
  backup   Configure or run a private brain backup
  rollback Restore an install backup
  brain    Inspect, migrate, lint, retrieve from and exchange a brain vault
  usage    Collect and report local tool usage
  mcp      Serve the brain over MCP (cairn mcp serve)
  help     Show this help`);
}

export async function main(args) {
  const [command, ...rest] = args;

  if (command === '--version' || command === '-v' || command === 'version') {
    console.log(version);
    return 0;
  }

  if (command === 'doctor') {
    let home;
    let vault;
    for (let index = 0; index < rest.length; index += 1) {
      const argument = rest[index];
      if (argument === '--json') continue;
      if (argument !== '--home' && argument !== '--vault') {
        console.error(`Unknown doctor option: ${argument}`);
        return 1;
      }
      const value = rest[++index];
      if (!value || value.startsWith('--')) {
        console.error(`${argument} requires a value`);
        return 1;
      }
      if (argument === '--home') home = value;
      else vault = value;
    }
    return runDoctor({ json: rest.includes('--json'), home, vault });
  }

  if (command === 'brain') return await runBrain(rest);
  if (command === 'usage') return await runUsage(rest);
  if (command === 'mcp') return await runMcp(rest);
  if (command === 'hook') return 0; // agent session hooks are accepted and intentionally silent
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
          // Checked after option parsing.
        } else throw new Error(`Unknown ${command} option: ${argument}`);
      }
      let result;
      if (command === 'install') {
        if (apply && dryRun) throw new Error('install cannot use --apply and --dry-run together');
        result = runInstall({ home, apply, force, adapters: [copilotAdapter, vscodeAdapter, kiroAdapter] });
      } else if (command === 'rollback') {
        result = rollback({ home, to });
      } else if (command === 'update') {
        if (!args.includes('--check')) throw new Error('update currently requires --check');
        result = checkUpdate({ manifest });
      } else if (subcommand === 'init') result = initBackup({ home, remote });
      else if (subcommand === 'run') result = runBackup({ home, vault });
      else throw new Error('backup requires init or run');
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

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
