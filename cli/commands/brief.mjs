import { buildBrief, formatBrief } from '../../core/brief.mjs';

const USAGE = 'Usage: cairn brief [--json] [--home <dir>] [--vault <dir>]';

/** `cairn brief`: what to look at today, one line per section, each with the command that shows more. */
export function runBrief(args = []) {
  let json = false;
  let home;
  let vault;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--json') { json = true; continue; }
    if (argument !== '--home' && argument !== '--vault') {
      process.stderr.write(`Unknown brief option: ${argument}. ${USAGE}\n`);
      return 1;
    }
    const value = args[++index];
    if (!value || value.startsWith('--')) {
      process.stderr.write(`${argument} requires a value. ${USAGE}\n`);
      return 1;
    }
    if (argument === '--home') home = value;
    else vault = value;
  }
  const brief = buildBrief({ home, vault });
  process.stdout.write(json ? `${JSON.stringify(brief, null, 2)}\n` : formatBrief(brief));
  return 0;
}
