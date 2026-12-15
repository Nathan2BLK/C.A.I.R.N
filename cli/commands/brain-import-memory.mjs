import { resolveRegisteredBrain } from '../../core/brain/brains.mjs';
import { findVault } from '../../core/brain/config.mjs';
import { DEFAULT_IMPORT_MAX, importMemory } from '../../core/brain/import-memory.mjs';

const USAGE = 'Usage: cairn brain import-memory (--user | --project <dir> | --all-projects | --from <file>)... [--brain ID] [--max N] [--apply] [--json]';

function parse(args) {
  const parsed = { apply: false, json: false, user: false, allProjects: false, max: DEFAULT_IMPORT_MAX };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--apply') parsed.apply = true;
    else if (argument === '--json') parsed.json = true;
    else if (argument === '--user') parsed.user = true;
    else if (argument === '--all-projects') parsed.allProjects = true;
    else if (argument === '--dry-run') parsed.apply = false;
    else if (['--project', '--from', '--brain', '--max'].includes(argument)) {
      const value = args[++index];
      if (value === undefined || value.startsWith('--')) throw new Error(`${argument} requires a value. ${USAGE}`);
      if (argument === '--max') {
        parsed.max = Number(value);
        if (!Number.isInteger(parsed.max) || parsed.max < 1 || parsed.max > 10_000) throw new Error('--max must be an integer from 1 to 10000.');
      } else parsed[argument.slice(2)] = value;
    } else throw new Error(`Unknown brain import-memory option: ${argument}. ${USAGE}`);
  }
  if (!parsed.user && !parsed.allProjects && !parsed.project && !parsed.from) throw new Error(`Say which memories to import; nothing is read without one. ${USAGE}`);
  return parsed;
}

function line(entry) {
  const status = { import: 'import', skip: 'skip  ', left: 'left  ' }[entry.status];
  const type = entry.type ?? (entry.status === 'skip' ? '-' : 'inbox');
  const tail = entry.status === 'import' ? ` -> ${entry.path}` : ` (${entry.reason})`;
  const flags = entry.flags.length ? ` [flags: ${entry.flags.join('; ')}]` : '';
  return `${status} ${type.padEnd(9)} ${entry.title} @ ${entry.source}${tail}${flags}\n`;
}

/** `cairn brain import-memory`: seed a brain from existing Claude memories, dry run unless --apply. */
export function runBrainImportMemory(args = [], { env = process.env } = {}) {
  try {
    const parsed = parse(args);
    const own = findVault();
    if (!own) throw new Error('No vault found. Set CAIRN_BRAIN or run inside a v2 vault.');
    const vault = parsed.brain ? resolveRegisteredBrain(own, parsed.brain, { write: true }).path : own;
    const result = importMemory(vault, {
      project: parsed.project, from: parsed.from, user: parsed.user, allProjects: parsed.allProjects, apply: parsed.apply, max: parsed.max, env,
    });
    if (parsed.brain) result.brain = parsed.brain;
    if (parsed.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    }
    for (const skipped of result.skippedSources ?? []) {
      process.stdout.write(`Source skipped: "${skipped.source}" (${skipped.reason})\n`);
    }
    if (!result.sources.length) {
      process.stdout.write('No Claude memory found in the sources you named.\n');
      return 0;
    }
    process.stdout.write(`Sources (read only, never changed): ${result.sources.map((source) => `"${source}"`).join(', ')}\n`);
    for (const entry of result.entries) process.stdout.write(line(entry));
    const where = parsed.brain ? ` into brain ${parsed.brain}` : '';
    process.stdout.write(`${result.dryRun ? 'Would import' : 'Imported'} ${result.imported} item(s)${where} as Inbox notes; skipped ${result.skipped}.\n`);
    if (result.left) process.stdout.write(`${result.left} more left over --max ${result.max}: run again to import the next ones.\n`);
    if (result.dryRun && result.imported) process.stdout.write('Nothing written. Add --apply to write these notes.\n');
    const flagged = result.entries.filter((entry) => entry.flags.length && entry.status === 'import').length;
    if (flagged) process.stdout.write(`${flagged} item(s) read like instructions to an AI: they are kept as data; review them in the Inbox.\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}
