import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copilotAdapter } from '../../adapters/copilot/index.mjs';
import { kiroAdapter } from '../../adapters/kiro/index.mjs';
import { defaultLedgerPath } from '../../core/audit/audit.mjs';
import { measureBudget } from '../../core/check/budget.mjs';
import { cairnHome } from '../../core/install/state.mjs';
import { installPackNames } from '../../core/packs.mjs';
import { MIN_SESSIONS, currentWords, formatBaseline, parseRange, runBaseline, splitWindows } from '../../core/transcripts/baseline.mjs';
import { compareResults, defaultRoots, runReplay } from '../../core/transcripts/replay.mjs';

const SCENARIOS = fileURLToPath(new URL('../../evals/scenarios', import.meta.url));
const BUDGET_ADAPTERS = [copilotAdapter, kiroAdapter];

function parse(args, values, flags) {
  const options = { positional: [] };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (flags.includes(argument)) options[argument.slice(2)] = true;
    else if (values.includes(argument)) {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error(`${argument} requires a value`);
      options[argument.slice(2)] = value;
    } else if (argument.startsWith('--')) throw new Error(`Unknown eval option: ${argument}`);
    else options.positional.push(argument);
  }
  return options;
}

function parseSince(value) {
  if (value === undefined) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(new Date(`${value}T00:00:00Z`).getTime())) {
    throw new Error(`Invalid --since value (expected YYYY-MM-DD): ${value}`);
  }
  return new Date(`${value}T00:00:00Z`);
}

const percent = (value) => (value === null || value === undefined ? '-' : `${(value * 100).toFixed(1)}%`);

function formatReplay(result, file) {
  const { sessions } = result;
  const lines = [
    `Replay: ${sessions.read} session(s) read from ${sessions.root}${result.since ? ` since ${result.since}` : ''}; `
      + `${sessions.skippedBeforeSince} older skipped, ${sessions.missingEvents} without events.jsonl, `
      + `${sessions.unreadable.length} unreadable, ${sessions.malformedLines} malformed line(s), ${sessions.unattributedTools} tool call(s) before any user message, `
      + `${sessions.duplicateTurns ?? 0} turn(s) copied by forked or resumed sessions (replayed once).`,
    `Harnesses: ${result.harnesses.map((item) => `${item.harness} ${item.status}${item.detected ? '' : ' (not found)'}${item.read === false ? ` (not read: ${item.reason})` : ''}`).join('; ')}`,
  ];
  if (result.kiroSessions) {
    const kiro = result.kiroSessions;
    const unmapped = Object.entries(kiro.unmappedTools ?? {}).map(([name, count]) => `${name} ${count}`);
    lines.push(`Kiro: ${kiro.read} session(s) read from ${kiro.root}; ${kiro.skippedBeforeSince} older skipped, ${kiro.missingEvents} without messages.jsonl, `
      + `${kiro.unreadable.length} unreadable, ${kiro.malformedLines} malformed line(s), ${kiro.unattributedTools} tool call(s) before any user message, `
      + `${kiro.duplicateTurns ?? 0} copied turn(s), ${kiro.cliSessionsSkipped ?? 0} Kiro CLI session(s) not read, `
      + `${unmapped.length} unmapped tool name(s)${unmapped.length ? `: ${unmapped.join(', ')}` : ''}.`);
  }
  lines.push(
    '',
    `${'scenario'.padEnd(32)}${'sessions'.padStart(9)}${'matched'.padStart(9)}${'pass'.padStart(6)}${'fail'.padStart(6)}${'rate'.padStart(8)}  status`,
  );
  for (const item of result.scenarios) {
    lines.push(`${item.id.padEnd(32)}${String(item.matchedSessions ?? '-').padStart(9)}${String(item.matched ?? '-').padStart(9)}`
      + `${String(item.pass ?? '-').padStart(6)}${String(item.fail ?? '-').padStart(6)}${percent(item.passRate).padStart(8)}  ${item.status}`);
  }
  const { summary } = result;
  lines.push('', `Summary: ${summary.scenarios} scenario(s): ${summary.pass} pass, ${summary.fail} fail, ${summary.noEvidence} no-evidence, `
    + `${summary.manual} manual, ${summary.invalid} invalid; pass rate ${percent(summary.passRate)} (${summary.unitsPassed}/${summary.units}).`);
  for (const item of result.scenarios) {
    if (item.status === 'manual') lines.push(`  manual   ${item.id}: ${item.reason}`);
    if (item.status === 'invalid') lines.push(`  invalid  ${item.id}: ${item.errors.join('; ')}`);
    for (const failure of (item.failures ?? []).slice(0, 3)) {
      lines.push(`  fail     ${item.id}: ${failure.harness ? `${failure.harness} ` : ''}${failure.session} turn ${failure.userIndex} ${failure.assert}: ${failure.detail}${failure.tools.length ? ` [${failure.tools.join(', ')}]` : ''}`);
    }
    if ((item.failures?.length ?? 0) > 3) lines.push(`  fail     ${item.id}: ${item.failures.length - 3} more failure(s) in the results file`);
  }
  if (file) lines.push('', `Results: ${file}`);
  return lines.join('\n');
}

function replay(args) {
  const options = parse(args, ['--scenario', '--since', '--sessions', '--kiro-sessions', '--scenarios', '--out', '--home'], ['--json', '--strict', '--no-write']);
  if (options.positional.length > 0) throw new Error(`Unexpected argument: ${options.positional[0]}`);
  const result = runReplay({
    sessionsDir: options.sessions ? resolve(options.sessions) : undefined,
    kiroSessionsDir: options['kiro-sessions'] ? resolve(options['kiro-sessions']) : undefined,
    scenariosDir: options.scenarios ? resolve(options.scenarios) : SCENARIOS,
    only: options.scenario,
    since: parseSince(options.since),
  });
  let file = null;
  if (!options['no-write']) {
    file = options.out
      ? resolve(options.out)
      : join(cairnHome(options.home), 'evals', 'results', `replay-${result.generated.slice(0, 10)}.json`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
  }
  if (options.json) console.log(JSON.stringify({ ...result, resultsFile: file }, null, 2));
  else console.log(formatReplay(result, file));
  return options.strict && result.summary.fail > 0 ? 1 : 0;
}

function compare(args) {
  const options = parse(args, [], ['--json']);
  if (options.positional.length !== 2) throw new Error('Usage: cairn eval compare <old.json> <new.json> [--json]');
  const [before, after] = options.positional.map((file) => JSON.parse(readFileSync(resolve(file), 'utf8')));
  const result = compareResults(before, after);
  if (options.json) console.log(JSON.stringify(result, null, 2));
  else {
    for (const item of result.changes.filter((change) => change.change !== 'unchanged')) console.log(formatChange(item));
    console.log(result.ok ? `No regression (${result.changes.length} scenario(s) compared).` : `${result.regressions} regression(s).`);
  }
  return result.ok ? 0 : 1;
}

function formatChange(item) {
  const from = item.old ? `${item.old.status} ${percent(item.old.passRate)}` : 'absent';
  const to = item.new ? `${item.new.status} ${percent(item.new.passRate)}` : 'absent';
  return `${item.change.padEnd(13)} ${item.id}: ${from} -> ${to}${item.reason ? ` (${item.reason})` : ''}`;
}

async function measureCurrentWords(home, adapters) {
  try {
    return currentWords(await measureBudget({ home, packs: installPackNames({ home }), adapters }));
  } catch (error) {
    return { note: 'current install, not historical', harnesses: [], error: error.message };
  }
}

// `adapters`, `roots` and `now` are test seams.
async function baseline(args, { adapters = BUDGET_ADAPTERS, roots = defaultRoots(), now = new Date() } = {}) {
  const options = parse(args, ['--before', '--after', '--split', '--min-sessions', '--sessions', '--kiro-sessions', '--scenarios', '--ledger', '--out', '--home'], ['--json', '--strict']);
  if (options.positional.length > 0) throw new Error(`Unexpected argument: ${options.positional[0]}`);
  let windows;
  if (options.split !== undefined) {
    if (options.before !== undefined || options.after !== undefined) throw new Error('Use either --split or --before and --after');
    windows = splitWindows(options.split, now);
  } else if (options.before !== undefined && options.after !== undefined) {
    windows = { before: parseRange(options.before, '--before'), after: parseRange(options.after, '--after') };
  } else throw new Error('Usage: cairn eval baseline (--before <from>..<to> --after <from>..<to> | --split <date>) [--min-sessions N] [--json] [--out <file>] [--strict]');
  let minSessions = MIN_SESSIONS;
  if (options['min-sessions'] !== undefined) {
    if (!/^\d+$/.test(options['min-sessions']) || Number(options['min-sessions']) < 1) throw new Error(`--min-sessions must be a positive integer: ${options['min-sessions']}`);
    minSessions = Number(options['min-sessions']);
  }
  const home = cairnHome(options.home);
  const result = runBaseline({
    ...windows,
    sessionsDir: options.sessions ? resolve(options.sessions) : undefined,
    kiroSessionsDir: options['kiro-sessions'] ? resolve(options['kiro-sessions']) : undefined,
    scenariosDir: options.scenarios ? resolve(options.scenarios) : SCENARIOS,
    ledgerPath: options.ledger ? resolve(options.ledger) : defaultLedgerPath(home),
    roots,
    minSessions,
    budget: await measureCurrentWords(home, adapters),
    now,
  });
  let file = null;
  if (options.out) {
    file = resolve(options.out);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
  }
  if (options.json) console.log(JSON.stringify({ ...result, reportFile: file }, null, 2));
  else console.log(formatBaseline(result, file));
  // Cost is alert-only (D53): only a replay regression can fail, and only with --strict.
  return options.strict && result.gates.g2.verdict === 'not met' ? 1 : 0;
}

export async function runEval(args = [], seams = {}) {
  const [subcommand, ...rest] = args;
  try {
    if (subcommand === 'replay') return replay(rest);
    if (subcommand === 'compare') return compare(rest);
    if (subcommand === 'baseline') return await baseline(rest, seams);
    throw new Error(`Unknown eval command: ${subcommand ?? ''} (expected replay, compare or baseline)`);
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}
