import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { findVault } from '../../core/brain/config.mjs';
import { serveMcp } from '../../core/mcp/server.mjs';

export async function runMcp(args = []) {
  if (args[0] !== 'serve') {
    process.stderr.write('Usage: cairn mcp serve [--vault <dir>]\n');
    return 1;
  }
  let vault;
  for (let index = 1; index < args.length; index += 1) {
    const option = args[index];
    if (option !== '--vault') {
      process.stderr.write(`Unknown mcp option: ${option}\n`);
      return 1;
    }
    const value = args[++index];
    if (!value || value.startsWith('--')) {
      process.stderr.write('The --vault option requires a directory.\n');
      return 1;
    }
    if (vault) {
      process.stderr.write('The --vault option may only be supplied once.\n');
      return 1;
    }
    vault = resolve(value);
  }
  vault ??= findVault();
  if (!vault || !existsSync(vault)) {
    process.stderr.write('No vault found. Set --vault, CAIRN_BRAIN, or run inside a v2 vault.\n');
    return 1;
  }
  try {
    await serveMcp({ vault });
    return 0;
  } catch (cause) {
    process.stderr.write(`${cause.message}\n`);
    return 1;
  }
}
