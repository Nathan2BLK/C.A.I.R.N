import { homedir } from 'node:os';
import { join } from 'node:path';
import { collectCopilot } from '../../core/usage/copilot.mjs';
import { collectKiro } from '../../core/usage/kiro.mjs';
import { aggregateUsage, appendLedger, readLedger } from '../../core/usage/ledger.mjs';

function sinceDate(value) {
  if (value === undefined) return new Date(0);
  const duration = /^(\d+)d$/i.exec(value);
  if (duration) return new Date(Date.now() - Number(duration[1]) * 86400000);
  if (/^\d+$/.test(value)) return new Date(Date.now() - Number(value) * 86400000);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error(`Invalid --since value: ${value}`);
  return date;
}

function parseOptions(options, allowed) {
  const result = { json: false };
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (option === '--json') result.json = true;
    else if (option in allowed) {
      result[allowed[option]] = options[++index];
      if (result[allowed[option]] === undefined) throw new Error(`${option} requires a value`);
    } else throw new Error(`Unknown usage option: ${option}`);
  }
  return result;
}

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function paths(env = process.env) {
  const usageDir = env.CAIRN_USAGE_DIR ?? join(homedir(), '.cairn', 'usage');
  return {
    copilot: env.CAIRN_COPILOT_SESSIONS ?? join(homedir(), '.copilot', 'session-state'),
    kiro: env.CAIRN_KIRO_SESSIONS ?? join(homedir(), '.kiro', 'sessions'),
    ledger: env.CAIRN_USAGE_LEDGER ?? join(usageDir, 'ledger.jsonl'),
  };
}

function collect(options) {
  const parsed = parseOptions(options, { '--since': 'since' });
  const sourcePaths = paths();
  const since = sinceDate(parsed.since);
  const incoming = [
    ...collectCopilot({ root: sourcePaths.copilot, since }),
    ...collectKiro({ root: sourcePaths.kiro, since }),
  ];
  const result = appendLedger(sourcePaths.ledger, incoming);
  const report = {
    scanned: incoming.length,
    added: result.added.length,
    total: result.total,
    ledger: sourcePaths.ledger,
  };
  if (parsed.json) printJson(report);
  else {
    process.stdout.write(`Collected ${report.scanned} usage row(s); added ${report.added}.\n`);
    process.stdout.write(`Ledger: ${report.ledger}\n`);
  }
  return 0;
}

function report(options) {
  const parsed = parseOptions(options, { '--by': 'by' });
  const by = parsed.by ?? 'day';
  if (!['day', 'model', 'tool'].includes(by)) {
    throw new Error(`Unknown report group: ${by}`);
  }
  const groups = aggregateUsage(readLedger(paths().ledger), by);
  const note = 'Native units are kept separate; no currency conversion is inferred.';
  if (parsed.json) printJson({ schema: 'cairn.usage-report/1', by, note, groups });
  else {
    process.stdout.write(`${note}\n`);
    for (const group of groups) {
      const costs = Object.entries(group.cost).map(([unit, cost]) => `${cost} ${unit}`).join(', ');
      process.stdout.write(`${group.key}: ${costs || '0'}\n`);
    }
    if (groups.length === 0) process.stdout.write('No usage collected.\n');
  }
  return 0;
}

export function runUsage(args = []) {
  const [subcommand, ...options] = args;
  try {
    if (subcommand === 'collect') return collect(options);
    if (subcommand === 'report') return report(options);
    throw new Error(`Unknown usage command: ${subcommand ?? ''}`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}
