import { compatReport, formatCompat } from '../../core/compat.mjs';
import { findVault } from '../../core/brain/config.mjs';

const USAGE = 'Usage: cairn compat [--for <version>] [--json] [--home <dir>]';

// `cairn compat`: what becomes of your packs and brains with this Cairn, or with another version before you take
// it (core/compat.mjs). Read-only. Exit 1 when something is blocked.
export function runCompat(args) {
  let home;
  let target;
  let json = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--json') json = true;
    else if (argument === '--home' || argument === '--for') {
      const value = args[index += 1];
      if (!value || value.startsWith('--')) { console.error(`${argument} requires a value`); return 1; }
      if (argument === '--home') home = value; else target = value.replace(/^v(?=\d)/, '');
    } else { console.error(`Unknown compat option: ${argument}\n${USAGE}`); return 1; }
  }
  const report = compatReport({ home, vault: findVault(), ...(target ? { target } : {}) });
  console.log(json ? JSON.stringify(report, null, 2) : formatCompat(report).join('\n'));
  return report.summary.blocked ? 1 : 0;
}
