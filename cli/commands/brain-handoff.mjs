import { readFileSync } from 'node:fs';

import { closeLatestHandoff, latestHandoff, writeHandoff } from '../../core/brain/handoff.mjs';

const USAGE = 'Usage: cairn brain handoff ["<what was done>" | --from-stdin] [--title T] [--next "<step>"]... [--files a,b] [--branches x,y] [--machine NAME] [--dry-run] [--json]\n'
  + '       cairn brain handoff --latest [--json]\n'
  + '       cairn brain handoff --close [--json]';

function parse(options) {
  const parsed = { next: [], files: [], branches: [], positional: [], json: false, dryRun: false, latest: false, close: false, fromStdin: false };
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    const value = () => {
      const next = options[++index];
      if (next === undefined || next.startsWith('--')) throw new Error(`${option} requires a value.\n${USAGE}`);
      return next;
    };
    if (option === '--json') parsed.json = true;
    else if (option === '--dry-run') parsed.dryRun = true;
    else if (option === '--latest') parsed.latest = true;
    else if (option === '--close') parsed.close = true;
    else if (option === '--from-stdin') parsed.fromStdin = true;
    else if (option === '--title') parsed.title = value();
    else if (option === '--machine') parsed.machine = value();
    else if (option === '--next') parsed.next.push(value());
    else if (option === '--files') parsed.files.push(value());
    else if (option === '--branches') parsed.branches.push(value());
    else if (option.startsWith('--')) throw new Error(`Unknown brain handoff option: ${option}\n${USAGE}`);
    else parsed.positional.push(option);
  }
  const writing = parsed.positional.length || parsed.fromStdin || parsed.next.length || parsed.files.length
    || parsed.branches.length || parsed.title || parsed.machine || parsed.dryRun;
  if ((parsed.latest || parsed.close) && writing) throw new Error(`--latest and --close take no handoff content.\n${USAGE}`);
  if (parsed.latest && parsed.close) throw new Error('Use either --latest or --close, not both.');
  if (parsed.fromStdin && parsed.positional.length) throw new Error('Give the text either as an argument or with --from-stdin, not both.');
  return parsed;
}

function printHandoff(handoff) {
  const lines = [`${handoff.title} (${handoff.path})`];
  lines.push(`From ${handoff.machine ?? 'an unknown machine'}${handoff.at ? ` at ${handoff.at}` : handoff.date ? ` on ${handoff.date}` : ''}.`);
  if (handoff.done) lines.push('', 'Done:', ...handoff.done.split('\n').map((line) => `  ${line}`));
  const open = handoff.next.filter((step) => !step.done);
  if (open.length) lines.push('', 'Next:', ...open.map(({ step }) => `  - ${step}`));
  if (handoff.next.length > open.length) lines.push(`  (${handoff.next.length - open.length} step(s) already ticked)`);
  if (handoff.files.length) lines.push('', `Files: ${handoff.files.join(', ')}`);
  if (handoff.branches.length) lines.push(`Branches: ${handoff.branches.join(', ')}`);
  return `${lines.join('\n')}\n`;
}

function warnIndex(index) {
  if (index?.status === 'failed') process.stderr.write(`Warning: search index not updated (${index.reason}); the next search refreshes it.\n`);
}

export function runBrainHandoff(vault, options, { stdin = () => readFileSync(0, 'utf8') } = {}) {
  const parsed = parse(options);
  if (parsed.latest) {
    const result = latestHandoff(vault);
    if (parsed.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    else if (!result.handoff) process.stdout.write('No open handoff.\n');
    else process.stdout.write(printHandoff(result.handoff));
    for (const { path, reason } of result.unreadable ?? []) process.stderr.write(`Warning: not read: ${path} (${reason}).\n`);
    return 0;
  }
  if (parsed.close) {
    const result = closeLatestHandoff(vault);
    if (parsed.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    else process.stdout.write(result.closed ? `Closed ${result.closed}\n` : 'No open handoff to close.\n');
    warnIndex(result.index);
    return 0;
  }
  const text = parsed.fromStdin ? stdin() : parsed.positional.join(' ');
  const result = writeHandoff(vault, {
    title: parsed.title, text, next: parsed.next, files: parsed.files, branches: parsed.branches,
    machine: parsed.machine, dryRun: parsed.dryRun,
  });
  if (parsed.json) {
    const { index, ...rest } = result;
    process.stdout.write(`${JSON.stringify({ ...rest, ...(index ? { index: index.status } : {}) }, null, 2)}\n`);
  } else if (result.dryRun) {
    process.stdout.write(`Would write ${result.path}${result.closes.length ? ` and close ${result.closes.join(', ')}` : ''}:\n\n${result.text}`);
  } else {
    process.stdout.write(`Handoff written: ${result.path} [${result.displayId}]\n`);
    if (result.closes.length) process.stdout.write(`Closed: ${result.closes.join(', ')}\n`);
  }
  warnIndex(result.index);
  return 0;
}
