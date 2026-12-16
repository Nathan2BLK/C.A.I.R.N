import { readFileSync } from 'node:fs';

import { resolveRegisteredBrain } from '../../core/brain/brains.mjs';
import { captureBrainNote } from '../../core/brain/capture.mjs';
import { findVault } from '../../core/brain/config.mjs';
import { noVaultError } from '../../core/config.mjs';

const USAGE = 'Usage: cairn brain capture [text] [--type T] [--title T] [--summary S] [--source S] [--brain ID] [--from-stdin] [--dry-run] [--json]';

function parse(args) {
  const parsed = { text: [], source: [], json: false, dryRun: false, stdin: false };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--json') parsed.json = true;
    else if (argument === '--dry-run') parsed.dryRun = true;
    else if (argument === '--from-stdin') parsed.stdin = true;
    else if (['--type', '--title', '--summary', '--source', '--brain'].includes(argument)) {
      const value = args[++index];
      if (value === undefined || value.startsWith('--')) throw new Error(`${argument} requires a value. ${USAGE}`);
      if (argument === '--source') parsed.source.push(value);
      else parsed[argument.slice(2)] = value;
    } else if (argument.startsWith('--')) throw new Error(`Unknown brain capture option: ${argument}. ${USAGE}`);
    else parsed.text.push(argument);
  }
  if (parsed.stdin && parsed.text.length) throw new Error('Give the text either as arguments or with --from-stdin, not both.');
  return parsed;
}

function hint(message) {
  if (/INVALID_SUMMARY_LENGTH/.test(message)) return `${message} (a summary needs 40 to 200 characters: give --summary, or capture without --type to keep it in the Inbox)`;
  if (/requires at least one --source/.test(message)) return `${message} Or capture without --type to keep it in the Inbox until you have one.`;
  return message;
}

/** `cairn brain capture`: a thought into the Inbox (or the --type folder), through the safe write path. */
export function runBrainCapture(args = [], { stdin = () => readFileSync(0, 'utf8') } = {}) {
  try {
    const parsed = parse(args);
    const own = findVault();
    if (!own) throw noVaultError('Set CAIRN_BRAIN or run inside a v2 vault.');
    const vault = parsed.brain ? resolveRegisteredBrain(own, parsed.brain, { write: true }).path : own;
    const text = parsed.stdin ? stdin() : parsed.text.join(' ');
    const result = captureBrainNote(vault, {
      text, type: parsed.type, title: parsed.title, summary: parsed.summary, source: parsed.source,
    }, { dryRun: parsed.dryRun });
    if (parsed.brain) result.brain = parsed.brain;
    if (parsed.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      const where = `${parsed.brain ? `[${parsed.brain}] ` : ''}${result.path}`;
      process.stdout.write(`${result.dryRun ? 'Would capture' : 'Captured'} ${where} [${result.id}]\n`);
      process.stdout.write(`Type: ${result.type ?? 'none (Inbox)'}; rule: ${result.rule.label}.\n`);
      if (result.relaxed.length) process.stdout.write(`Allowed in the Inbox, to fix when you file it: ${result.relaxed.join(', ')}.\n`);
      if (result.dryRun) {
        process.stdout.write(`Also appends one line to: ${result.also.join(', ')}.\nNothing written. The file would be:\n\n${result.text}`);
      }
    }
    if (result.index?.status === 'failed') process.stderr.write(`Warning: search index not updated (${result.index.reason}); the next search refreshes it.\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${hint(error.message)}\n`);
    return 1;
  }
}
