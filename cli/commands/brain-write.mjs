import { findVault } from '../../core/brain/config.mjs';
import {
  appendBrainNote,
  createBrainNote,
  linkBrainNotes,
  logBrainMessage,
  markBrainCurated,
  setBrainNote,
} from '../../core/brain/write.mjs';

function vaultRoot() {
  const vault = findVault();
  if (!vault) throw new Error('No vault found. Set CAIRN_BRAIN or run inside a v2 vault.');
  return vault;
}

function parseOptions(args, repeatable = new Set()) {
  const options = { _: [] };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (!argument.startsWith('--')) {
      options._.push(argument);
      continue;
    }
    const [name, inline] = argument.slice(2).split(/=(.*)/s);
    const isBoolean = ['force'].includes(name);
    const value = isBoolean ? true : inline ?? args[++index];
    if (value === undefined || (!isBoolean && String(value).startsWith('--'))) {
      throw new Error(`The --${name} option requires a value.`);
    }
    if (repeatable.has(name)) options[name] = [...(options[name] ?? []), value];
    else options[name] = value;
  }
  return options;
}

function checkOptions(options, allowed) {
  const unknown = Object.keys(options).find((name) => name !== '_' && !allowed.has(name));
  if (unknown) throw new Error('Unknown option.');
}

function printResult(action, result) {
  if (result?.displayId) process.stdout.write(`${action} ${result.rel ?? ''} [${result.displayId}]\n`.replace('  ', ' '));
  else process.stdout.write(`${action}${result?.rel ? ` ${result.rel}` : ''}\n`);
  reportIndex(result?.index);
}

// The note is written either way; an index that could not follow is said out loud, never skipped silently.
function reportIndex(index) {
  if (index?.status === 'failed') {
    process.stderr.write(`Warning: search index not updated (${index.reason}); the next search refreshes it.\n`);
  }
  for (const { path, reason } of index?.unreadable ?? []) {
    process.stderr.write(`Warning: not indexed, file not readable: ${path} (${reason}).\n`);
  }
}

export function runBrainWrite(subcommand, args = []) {
  try {
    const vault = vaultRoot();
    if (subcommand === 'new') {
      const options = parseOptions(args, new Set(['source', 'topic', 'set']));
      checkOptions(options, new Set(['type', 'title', 'summary', 'source', 'topic',
        'classification', 'privacy', 'visibility', 'set', 'force', 'zone']));
      if (options._.length) throw new Error('Unexpected positional argument.');
      printResult('Created', createBrainNote(vault, options));
      return 0;
    }
    if (subcommand === 'set') {
      const [reference, ...assignments] = args;
      if (!reference) throw new Error('Usage: cairn brain set <note> key=value ...');
      printResult('Updated', setBrainNote(vault, reference, assignments));
      return 0;
    }
    if (subcommand === 'append') {
      const options = parseOptions(args);
      checkOptions(options, new Set(['section', 'text']));
      const reference = options._.join(' ');
      if (!reference) throw new Error('Usage: cairn brain append <note> --section <section> --text <text>');
      printResult('Appended to', appendBrainNote(vault, reference, options));
      return 0;
    }
    if (subcommand === 'link') {
      if (args.length !== 2) throw new Error('Usage: cairn brain link <note> <target>');
      printResult('Linked', linkBrainNotes(vault, args[0], args[1]));
      return 0;
    }
    if (subcommand === 'log') {
      if (!args.length) throw new Error('Usage: cairn brain log "<message>"');
      reportIndex(logBrainMessage(vault, args.join(' ')).index);
      process.stdout.write('Logged.\n');
      return 0;
    }
    if (subcommand === 'curated') {
      if (args.length) throw new Error('brain curated does not accept options.');
      const result = markBrainCurated(vault);
      process.stdout.write(`Curation pointer -> ${result.displayId}\n`);
      return 0;
    }
    throw new Error(`Unknown brain write command: ${subcommand}`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}
