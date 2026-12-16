import { findVault } from '../../core/brain/config.mjs';
import { noVaultError } from '../../core/config.mjs';
import {
  guardStatus, installGuard, runGuard, uninstallGuard,
} from '../../core/brain/guard.mjs';

const USAGE = 'Usage: cairn brain guard <install [--strict] [--no-chain]|uninstall|status|run [--strict]> [--vault <dir>] [--json]';

function parse(args) {
  const [action, ...rest] = args;
  const options = { action, vault: null, strict: false, chain: true, json: false };
  for (let index = 0; index < rest.length; index += 1) {
    const option = rest[index];
    if (option === '--json') options.json = true;
    else if (option === '--strict' && ['install', 'run'].includes(action)) options.strict = true;
    else if (option === '--no-chain' && action === 'install') options.chain = false;
    else if (option === '--vault') {
      options.vault = rest[++index];
      if (!options.vault || options.vault.startsWith('--')) throw new Error('--vault requires a folder');
    } else throw new Error(`Unknown brain guard option: ${option}`);
  }
  if (!['install', 'uninstall', 'status', 'run'].includes(action)) throw new Error(`Unknown brain guard command: ${action ?? ''}`);
  return options;
}

function out(line) {
  process.stdout.write(`${line}\n`);
}

function printStatus(status) {
  if (!status.installed) {
    out(`Guard: not installed${status.foreignHook ? ` (${status.hook} is another tool's hook; install keeps it and runs it first)` : ''}.`);
  } else {
    out(`Guard: installed in ${status.hook}${status.strict ? ', strict (lint findings block)' : ' (secrets block, lint findings warn)'}${status.chained ? ', runs your earlier hook first' : ''}.`);
    if (!status.launcher.found) out(`Cairn is no longer at ${status.launcher.cli}: commits are blocked until you run cairn brain guard install again.`);
  }
}

function printRun(report) {
  const err = (line) => process.stderr.write(`${line}\n`);
  for (const item of report.secrets) err(`secret  ${item.message}`);
  for (const item of report.lint) err(`lint    ${item.file}: ${item.code} (${item.field})`);
  for (const item of report.skipped) err(`skipped ${item.file}: ${item.reason}`);
  if (report.secrets.length) {
    err(`Commit blocked by cairn brain guard: ${report.secrets.length} staged line(s) or file(s) look like a secret. Remove them (git restore --staged <file> to unstage) and commit again.`);
  } else if (report.lint.length && report.strict) {
    err(`Commit blocked by cairn brain guard (strict): ${report.lint.length} lint finding(s) on staged notes. Fix them (cairn brain lint) and commit again.`);
  } else if (report.lint.length) {
    err(`cairn brain guard: ${report.lint.length} lint finding(s) on staged notes (warning only; commit continues).`);
  }
}

export function runBrainGuard(args = []) {
  let options;
  try {
    options = parse(args);
  } catch (error) {
    process.stderr.write(`${error.message}\n${USAGE}\n`);
    return 1;
  }
  try {
    const vault = options.vault ?? findVault();
    if (!vault) throw noVaultError('Pass --vault <dir>, set CAIRN_BRAIN or run inside a vault.');
    if (options.action === 'run') {
      const report = runGuard(vault, { strict: options.strict });
      if (options.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      printRun(report);
      return report.blocked ? 1 : 0;
    }
    const result = options.action === 'install' ? installGuard(vault, { strict: options.strict, chain: options.chain })
      : options.action === 'uninstall' ? uninstallGuard(vault) : guardStatus(vault);
    if (options.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    else {
      for (const action of result.actions ?? []) out(`${action[0].toUpperCase()}${action.slice(1)}.`);
      if (options.action === 'status') printStatus(result);
    }
    return 0;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}
