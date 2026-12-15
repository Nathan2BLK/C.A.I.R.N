// `cairn showcase`: a folder for a presentation, with the key numbers and three diagrams.
import { join } from 'node:path';
import { DEFAULT_DAYS, buildShowcase, writeShowcase } from '../../core/showcase/showcase.mjs';

const USAGE = 'Usage: cairn showcase [--out <folder>] [--days N] [--json] [--home <dir>] [--vault <dir>]';

export function runShowcase(args = [], { cwd = process.cwd(), now = new Date(), env = process.env } = {}) {
  const options = { json: false, days: DEFAULT_DAYS };
  try {
    for (let index = 0; index < args.length; index += 1) {
      const argument = args[index];
      if (argument === '--json') { options.json = true; continue; }
      if (!['--out', '--days', '--home', '--vault'].includes(argument)) throw new Error(`Unknown showcase option: ${argument}`);
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error(`${argument} requires a value`);
      if (argument === '--days') options.days = Number(value);
      else options[argument.slice(2)] = value;
    }
    const showcase = buildShowcase({ home: options.home, vault: options.vault, days: options.days, now, env });
    const { dir, written } = writeShowcase(showcase, options.out ?? join(cwd, `cairn-showcase-${showcase.day}`));
    const { files, ...result } = showcase;
    if (options.json) process.stdout.write(`${JSON.stringify({ ...result, out: dir, written }, null, 2)}\n`);
    else {
      const missing = result.numbers.filter(({ value }) => value === null).length;
      process.stdout.write(`Showcase written to ${dir}: ${written.length} files, ${result.numbers.length - missing} number(s), ${missing} without data.\n`);
      for (const note of result.notes) process.stdout.write(`note: ${note}\n`);
    }
    return 0;
  } catch (error) {
    process.stderr.write(`${error.message}\n${USAGE}\n`);
    return 1;
  }
}
