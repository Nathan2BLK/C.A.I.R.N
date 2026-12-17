import { BUDGET_ADAPTERS } from '../../adapters/index.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defaultLedgerPath } from '../../core/audit/audit.mjs';
import { cairnHome } from '../../core/install/state.mjs';
import { featureOffMessage, featureOn } from '../../core/features.mjs';
import { formatCollect } from '../../core/usage/collect.mjs';
import { MIN_SESSIONS, formatBaseline, parseRange, splitWindows } from '../../core/transcripts/baseline.mjs';
import { compareResults, defaultRoots } from '../../core/transcripts/replay.mjs';
import { SCENARIOS_DIR, baselineWithCollect, replayAndSave, writeResult } from '../../core/transcripts/run.mjs';
import { parseJson } from '../../core/fs/json.mjs';
import { checkCandidate } from '../../core/eval/candidate.mjs';
import { runCheck } from '../../core/eval/check.mjs';
import { folderProfile } from '../../core/eval/manifest.mjs';
import { isolatedProfiles, profileInfo } from '../../core/eval/profile.mjs';
import { runExperiment } from '../../core/eval/run.mjs';
import { ARMS } from '../../core/eval/schedule.mjs';


function parse(args, values, flags, repeat = []) {
  const options = { positional: [] };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (flags.includes(argument)) options[argument.slice(2)] = true;
    else if (values.includes(argument)) {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error(`${argument} requires a value`);
      if (repeat.includes(argument)) (options[argument.slice(2)] ??= []).push(value); else options[argument.slice(2)] = value;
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
      + `${sessions.toolsWithoutResult ?? 0} tool call(s) without a recorded result (outcome unknown), `
      + `${sessions.duplicateTurns ?? 0} turn(s) copied by forked or resumed sessions (replayed once).`,
    `Harnesses: ${result.harnesses.map((item) => `${item.harness} ${item.status}${item.detected ? '' : ' (not found)'}${item.read === false ? ` (not read: ${item.reason})` : ''}`).join('; ')}`,
  ];
  if (result.kiroSessions) {
    const kiro = result.kiroSessions;
    const unmapped = Object.entries(kiro.unmappedTools ?? {}).map(([name, count]) => `${name} ${count}`);
    lines.push(`Kiro: ${kiro.read} session(s) read from ${kiro.root}; ${kiro.skippedBeforeSince} older skipped, ${kiro.missingEvents} without messages.jsonl, `
      + `${kiro.unreadable.length} unreadable, ${kiro.malformedLines} malformed line(s), ${kiro.unattributedTools} tool call(s) before any user message, `
      + `${kiro.toolsWithoutResult ?? 0} tool call(s) without a recorded result (outcome unknown), `
      + `${kiro.duplicateTurns ?? 0} copied turn(s), ${kiro.cliSessionsSkipped ?? 0} Kiro CLI session(s) not read, `
      + `${kiro.refusedHandoffs ?? 0} refused hand-off(s) not counted, ${kiro.subagentSessions ?? 0} sub-agent session(s) (${kiro.subagentSessionsUnlinked ?? 0} without a parent session read), `
      + `${unmapped.length} unmapped tool name(s)${unmapped.length ? `: ${unmapped.join(', ')}` : ''}.`);
  }
  if (result.claudeSessions) {
    const claude = result.claudeSessions;
    const unmapped = Object.entries(claude.unmappedTools ?? {}).map(([name, count]) => `${name} ${count}`);
    lines.push(`Claude Code: ${claude.read} session(s) read from ${claude.root}; ${claude.skippedBeforeSince} older skipped, ${claude.missingEvents} sub-agent folder(s) without <session>.jsonl, `
      + `${claude.unreadable.length} unreadable, ${claude.malformedLines} malformed line(s), ${claude.unattributedTools} tool call(s) before any user message, `
      + `${claude.toolsWithoutResult ?? 0} tool call(s) without a recorded result (outcome unknown), `
      + `${claude.duplicateTurns ?? 0} copied turn(s), ${claude.subagentRuns ?? 0} sub-agent run(s) attached to their dispatch, `
      + `${claude.orphanSubagents ?? 0} sub-agent run(s) without a known dispatch (not replayed), `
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
  if (summary.flaky?.length) lines.push(`  flaky (passes in some recordings, fails in others): ${summary.flaky.join(', ')}`);
  if (summary.alwaysFails?.length) lines.push(`  always fails (check the scenario before the agent): ${summary.alwaysFails.join(', ')}`);
  if (summary.thinEvidence?.length) lines.push(`  thin evidence (under 3 recorded units, the rate is not reliable): ${summary.thinEvidence.join(', ')}`);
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
  const options = parse(args, ['--scenario', '--since', '--sessions', '--kiro-sessions', '--claude-sessions', '--scenarios', '--out', '--home'], ['--json', '--strict', '--no-write']);
  if (options.positional.length > 0) throw new Error(`Unexpected argument: ${options.positional[0]}`);
  const { result, file } = replayAndSave({
    home: cairnHome(options.home),
    sessionsDir: options.sessions ? resolve(options.sessions) : undefined,
    kiroSessionsDir: options['kiro-sessions'] ? resolve(options['kiro-sessions']) : undefined,
    claudeSessionsDir: options['claude-sessions'] ? resolve(options['claude-sessions']) : undefined,
    scenariosDir: options.scenarios ? resolve(options.scenarios) : SCENARIOS_DIR,
    only: options.scenario,
    since: parseSince(options.since),
    out: options['no-write'] ? false : options.out,
  });
  if (options.json) console.log(JSON.stringify({ ...result, resultsFile: file }, null, 2));
  else console.log(formatReplay(result, file));
  return options.strict && result.summary.fail > 0 ? 1 : 0;
}

function compare(args) {
  const options = parse(args, [], ['--json']);
  if (options.positional.length !== 2) throw new Error('Usage: cairn eval compare <old.json> <new.json> [--json]');
  const [before, after] = options.positional.map((file) => parseJson(readFileSync(resolve(file), 'utf8')));
  const result = compareResults(before, after);
  if (options.json) console.log(JSON.stringify(result, null, 2));
  else {
    for (const item of result.changes.filter((change) => change.change !== 'unchanged')) console.log(formatChange(item));
    console.log(result.ok ? `No regression (${result.changes.length} scenario(s) compared).`
      : `${result.regressions} regression(s)${result.withinNoise ? `, ${result.withinNoise} of them within noise (record more sessions to tell)` : ''}.`);
  }
  return result.ok ? 0 : 1;
}

function formatChange(item) {
  const from = item.old ? `${item.old.status} ${percent(item.old.passRate)}` : 'absent';
  const to = item.new ? `${item.new.status} ${percent(item.new.passRate)}` : 'absent';
  return `${item.change.padEnd(13)} ${item.id}: ${from} -> ${to}${item.reason ? ` (${item.reason})` : ''}`;
}

// `adapters`, `roots` and `now` are test seams.
async function baseline(args, { adapters = BUDGET_ADAPTERS, roots = defaultRoots(), now = new Date() } = {}) {
  const options = parse(args, ['--before', '--after', '--split', '--min-sessions', '--sessions', '--kiro-sessions', '--claude-sessions', '--scenarios', '--ledger', '--out', '--home'], ['--json', '--strict', '--no-collect']);
  if (options.positional.length > 0) throw new Error(`Unexpected argument: ${options.positional[0]}`);
  let windows;
  if (options.split !== undefined) {
    if (options.before !== undefined || options.after !== undefined) throw new Error('Use either --split or --before and --after');
    windows = splitWindows(options.split, now);
  } else if (options.before !== undefined && options.after !== undefined) {
    windows = { before: parseRange(options.before, '--before'), after: parseRange(options.after, '--after') };
  } else throw new Error('Usage: cairn eval baseline (--before <from>..<to> --after <from>..<to> | --split <date>) [--min-sessions N] [--json] [--out <file>] [--strict] [--no-collect]');
  let minSessions = MIN_SESSIONS;
  if (options['min-sessions'] !== undefined) {
    if (!/^\d+$/.test(options['min-sessions']) || Number(options['min-sessions']) < 1) throw new Error(`--min-sessions must be a positive integer: ${options['min-sessions']}`);
    minSessions = Number(options['min-sessions']);
  }
  const home = cairnHome(options.home);
  const result = await baselineWithCollect({
    home,
    windows,
    sessionsDir: options.sessions ? resolve(options.sessions) : undefined,
    kiroSessionsDir: options['kiro-sessions'] ? resolve(options['kiro-sessions']) : undefined,
    claudeSessionsDir: options['claude-sessions'] ? resolve(options['claude-sessions']) : undefined,
    scenariosDir: options.scenarios ? resolve(options.scenarios) : SCENARIOS_DIR,
    ledgerPath: options.ledger ? resolve(options.ledger) : defaultLedgerPath(home),
    roots,
    minSessions,
    adapters,
    collect: !options['no-collect'],
    now,
  });
  if (result.usageCollect?.status === 'failed' && options.json) console.error(formatCollect(result.usageCollect));
  const file = options.out ? writeResult(resolve(options.out), result) : null;
  if (options.json) console.log(JSON.stringify({ ...result, reportFile: file }, null, 2));
  else console.log(formatBaseline(result, file));
  // Cost is alert-only (D53): only a replay regression can fail, and only with --strict.
  return options.strict && result.gates.g2.verdict === 'not met' ? 1 : 0;
}

// `--profile <arm>=<folder>` (once per arm) with `--profile-env <NAME>`: profiles the person prepared, each one
// pointed at through that environment variable. Without them a real run is refused (the arms would not differ
// by what is being tested); `--dry-run` needs none.
function folderProfiles(options) {
  const given = options.profile ?? [];
  if (!given.length) return null;
  const envVar = options['profile-env'];
  if (!envVar || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(envVar)) throw new Error('--profile needs --profile-env <NAME>: the environment variable that points the tool at the folder (for example COPILOT_HOME).');
  const folders = {};
  for (const item of given) {
    const at = item.indexOf('=');
    const arm = at > 0 ? item.slice(0, at) : '';
    if (!ARMS.includes(arm) || at === item.length - 1) throw new Error(`--profile expects <arm>=<folder> with an arm from ${ARMS.join(', ')} (got "${item}").`);
    const folder = resolve(item.slice(at + 1));
    if (!existsSync(folder)) throw new Error(`--profile ${arm}: no folder at ${folder}.`);
    folders[arm] = folder;
  }
  return { prepare: async ({ arm }) => {
    if (!folders[arm]) throw new Error(`No --profile for the ${arm} arm.`);
    return folderProfile({ arm, dir: folders[arm], envVar });
  } };
}

async function experiment(args, seams = {}) {
  const options = parse(args, ['--suite', '--tool', '--arms', '--candidate', '--reps', '--model', '--cap', '--max-sessions', '--seed', '--split', '--task', '--home', '--profile', '--profile-env', '--brain-fixture', '--pass-env'], ['--dry-run', '--yes', '--json'], ['--profile', '--pass-env']);
  if (options.positional.length > 0) throw new Error(`Unexpected argument: ${options.positional[0]}`);
  // Early feature (arrives in 1.1): see core/features.mjs.
  if (!featureOn('experiments', { home: options.home })) { console.error(featureOffMessage('experiments')); return 1; }
  const signal = { aborted: false };
  const stop = () => { signal.aborted = true; };
  process.once('SIGINT', stop);
  try {
    // Isolated profiles built through Cairn's adapters, unless you bring your own folders (--profile).
    const profiles = folderProfiles(options) ?? isolatedProfiles({ home: cairnHome(options.home), ...(options['brain-fixture'] ? { brainFixture: resolve(options['brain-fixture']) } : {}), passEnv: options['pass-env'] ?? [] });
    const { code } = await runExperiment(options, { profiles, checkCandidate, signal, ...seams.experiment });
    return code;
  } finally { process.off('SIGINT', stop); }
}

function formatProfile(info) {
  return [
    `Isolated profile for ${info.tool}: ${info.folder}${info.exists ? '' : ' (not created yet)'}`,
    '', 'Sign in once, inside it (your own tool folders are not touched):', `  ${info.signIn.current}`, `  then check: ${info.signedInCheck}`, '',
    ...info.notes, '', 'What was verified and what was not (listed in every result file too):', ...info.unverified.map((line) => `  - ${line}`),
    ...(info.replay ? ['', `Replay: ${info.replay}`] : []),
    '', `Then: cairn eval check --tool ${info.tool}`,
  ].join('\n');
}

function profile(args) {
  const options = parse(args, ['--tool', '--home'], ['--json']);
  if (options.positional.length > 0) throw new Error(`Unexpected argument: ${options.positional[0]}`);
  if (!featureOn('experiments', { home: options.home })) { console.error(featureOffMessage('experiments')); return 1; }
  if (!options.tool) throw new Error('Usage: cairn eval profile --tool <copilot|claude-code|kiro> [--json] [--home <dir>]');
  const info = profileInfo({ home: cairnHome(options.home), toolId: options.tool });
  console.log(options.json ? JSON.stringify({ schema: 'cairn.eval-profile/1', ...info }, null, 2) : formatProfile(info));
  return 0;
}

// `cairn eval check`: a per-tool smoke test (core/eval/check.mjs). Exit 0 all ok, 1 a failing check, 2 only unverified.
async function check(args, seams = {}) {
  const options = parse(args, ['--tool', '--cap', '--max-sessions', '--home', '--brain-fixture', '--pass-env'], ['--live', '--yes', '--json'], ['--pass-env']);
  if (options.positional.length > 0) throw new Error(`Unexpected argument: ${options.positional[0]}`);
  if (!featureOn('experiments', { home: options.home })) { console.error(featureOffMessage('experiments')); return 1; }
  if (options['brain-fixture']) options['brain-fixture'] = resolve(options['brain-fixture']);
  const { code } = await runCheck(options, seams.check);
  return code;
}

export async function runEval(args = [], seams = {}) {
  const [subcommand, ...rest] = args;
  try {
    if (subcommand === 'replay') return replay(rest);
    if (subcommand === 'compare') return compare(rest);
    if (subcommand === 'baseline') return await baseline(rest, seams);
    if (subcommand === 'run') return await experiment(rest, seams);
    if (subcommand === 'profile') return profile(rest);
    if (subcommand === 'check') return await check(rest, seams);
    throw new Error(`Unknown eval command: ${subcommand ?? ''} (expected replay, compare, baseline, run, profile or check)`);
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}
