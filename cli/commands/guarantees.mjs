// `cairn guarantees`: what Cairn promises, checked on this computer. Read-only, offline, no model.
//   cairn guarantees [<id>] [--json] [--home <dir>] [--vault <dir>]
//   cairn guarantees journal [on|off|clear] [--days N] [--json] [--home <dir>]
import { checkGuarantees, formatGuarantees, guaranteesSummary } from '../../core/guarantees/check.mjs';
import { clearEgress, readEgress, summarizeEgress, writeEgressConfig } from '../../core/guarantees/egress.mjs';
import { GUARANTEES_SCHEMA } from '../../core/guarantees/registry.mjs';
import { cairnHome } from '../../core/install/state.mjs';

function parse(args) {
  const options = { json: false, words: [] };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--json') options.json = true;
    else if (argument === '--home' || argument === '--vault') {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error(`${argument} requires a value`);
      options[argument.slice(2)] = value;
    } else if (argument === '--days') {
      const value = Number(args[++index]);
      if (!Number.isInteger(value) || value < 1 || value > 365) throw new Error('--days takes a whole number from 1 to 365');
      options.days = value;
    } else if (!argument.startsWith('--')) options.words.push(argument);
    else throw new Error(`Unknown guarantees option: ${argument}`);
  }
  return options;
}

function journal(options, env) {
  const home = cairnHome(options.home, env);
  const action = options.words[1];
  if (options.words.length > 2 || (action !== undefined && !['on', 'off', 'clear'].includes(action))) throw new Error('Usage: cairn guarantees journal [on|off|clear] [--days N] [--json]');
  if (action === 'on' || action === 'off') {
    const config = writeEgressConfig(home, action === 'on');
    if (options.json) console.log(JSON.stringify({ schema: 'cairn.guarantees-journal/1', ...config }, null, 2));
    else console.log(config.enabled ? 'The list of outbound calls is on.' : 'The list of outbound calls is off. Cairn can no longer show what left; cairn guarantees journal on turns it back on.');
    return 0;
  }
  if (action === 'clear') {
    const removed = clearEgress(home);
    if (options.json) console.log(JSON.stringify({ schema: 'cairn.guarantees-journal/1', cleared: removed }, null, 2));
    else console.log(removed ? 'The list of outbound calls is empty.' : 'There was no list to empty.');
    return 0;
  }
  const days = options.days ?? 30;
  const read = readEgress(home, { days });
  const groups = summarizeEgress(read.entries);
  if (options.json) {
    console.log(JSON.stringify({ schema: 'cairn.guarantees-journal/1', enabled: read.enabled, days, first: read.first, restarted: read.restarted, unreadable: read.unreadable, calls: read.entries.length, groups, entries: read.entries.slice(-200) }, null, 2));
    return 0;
  }
  if (!read.enabled) console.log('The list of outbound calls is off (cairn guarantees journal on).');
  if (groups.length === 0) console.log(`Cairn did not go online in the last ${days} days${read.first ? '' : ' (the list starts with this version)'}.`);
  else {
    console.log(`Cairn went online ${read.entries.length} time(s) in the last ${days} days:`);
    for (const group of groups) console.log(`  ${String(group.count).padStart(4)} x  ${group.via} ${group.verb}  ->  ${group.host}${group.place !== 'none' ? `  (${group.place})` : ''}  last ${group.last.slice(0, 16).replace('T', ' ')}`);
  }
  if (read.restarted) console.log(`The list was started again on ${read.restarted.slice(0, 10)}: the file found in its place was far too large to be the one Cairn wrote. Calls before that day are not listed.`);
  console.log('Not in this list: the AI tools themselves, the desktop app\'s own check for a new version, and links you open in your browser.');
  return 0;
}

// Exit 1 when a promise is broken on this computer, or on a usage error. "To look at" alone exits 0.
export function runGuarantees(args, { env = process.env } = {}) {
  try {
    const options = parse(args);
    if (options.words[0] === 'journal') return journal(options, env);
    if (options.words.length > 1) throw new Error('Usage: cairn guarantees [<id>] [--json] [--home <dir>]');
    const only = options.words[0] ?? null;
    const result = checkGuarantees({ home: options.home, env, vault: options.vault ?? null, only });
    if (options.json) console.log(JSON.stringify({ schema: GUARANTEES_SCHEMA, ...result, totals: guaranteesSummary(result) }, null, 2));
    else console.log(formatGuarantees(result, { detail: Boolean(only) }));
    return result.ok ? 0 : 1;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}
