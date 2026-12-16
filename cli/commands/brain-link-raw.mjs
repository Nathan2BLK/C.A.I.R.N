import { resolve } from 'node:path';
import { findVault } from '../../core/brain/config.mjs';
import { noVaultError } from '../../core/config.mjs';
import {
  applyLinkRaw, BACKUP_NOTE, formatPlan, planLinkRaw,
} from '../../core/brain/link-raw.mjs';

const USAGE = 'Usage: cairn brain link-raw [--vault <dir>] [--write] [--json] [--exclude <path-prefix>]... [--no-obsidian-ignore]';

/** `cairn brain link-raw`: dry run by default; --write edits the ticket and workstream hub notes. */
export function runBrainLinkRaw(args = []) {
  try {
    let vault;
    let write = false;
    let json = false;
    let obsidianIgnore = true;
    const exclude = [];
    for (let index = 0; index < args.length; index += 1) {
      const argument = args[index];
      if (argument === '--write') write = true;
      else if (argument === '--json') json = true;
      else if (argument === '--no-obsidian-ignore') obsidianIgnore = false;
      else if (argument === '--exclude' || argument.startsWith('--exclude=')) {
        const value = argument.includes('=') ? argument.slice('--exclude='.length) : args[++index];
        if (!value || value.startsWith('--')) throw new Error(`The --exclude option requires a path prefix. ${USAGE}`);
        exclude.push(value);
      } else if (argument === '--vault' || argument.startsWith('--vault=')) {
        const value = argument.includes('=') ? argument.slice('--vault='.length) : args[++index];
        if (!value || value.startsWith('--')) throw new Error(`The --vault option requires a folder. ${USAGE}`);
        vault = resolve(value);
      } else throw new Error(`Unknown option: ${argument}. ${USAGE}`);
    }
    vault ??= findVault();
    if (!vault) throw noVaultError('Pass --vault <dir>, set CAIRN_BRAIN or run inside a v2 vault.');

    const plan = planLinkRaw(vault, { exclude, obsidianIgnore });
    let result = null;
    if (write) {
      process.stderr.write(`${BACKUP_NOTE}\n`);
      result = applyLinkRaw(plan);
    }
    if (json) {
      const hubs = plan.hubs.map(({ before, after, ...hub }) => hub);
      process.stdout.write(`${JSON.stringify({ schemaVersion: 1, dryRun: !write, ...plan, hubs, written: result?.written ?? 0 }, null, 2)}\n`);
    } else {
      process.stdout.write(formatPlan(plan, { write }));
      if (write) {
        process.stdout.write(`Wrote ${result.written} hub note(s).\n`);
        if (result.index?.status === 'failed') process.stderr.write(`Warning: search index not updated (${result.index.reason}); the next search refreshes it.\n`);
      }
    }
    return plan.totals.errors > 0 && write ? 2 : 0;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}
