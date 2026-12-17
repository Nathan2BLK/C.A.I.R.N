// `cairn eval run`: a controlled, paired experiment on one tool. The same tasks, once per arm and repetition,
// in a fresh folder each, judged by an oracle that never asks a model, with the schedule, the spend and the
// approvals fixed before anything starts. The result is a `cairn.experiment/1` file (docs/EVAL.md).
//
// What this module decides, in order: check everything that can be checked for free (suite, tool, arms,
// caps), print the plan, stop there for --dry-run, otherwise ask once (unless --yes) and run sessions one at a
// time. Before each session it re-checks the profile's hash and the caps; a changed profile or a reached cap
// ends the run, and the result says so. Nothing is skipped silently: skipped sessions, refused approvals,
// unfired script steps and unreported costs are all listed.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { writeFileAtomic } from '../fs/atomic.mjs';
import { cairnHome } from '../install/state.mjs';
import { currentVersion } from '../version.mjs';
import { validModel } from '../workspace/argv-values.mjs';
import { WorkspaceManager } from '../workspace/manager.mjs';
import { workspaceTools } from '../workspace/tools.mjs';
import { resultsDir } from '../transcripts/run.mjs';
import { Spend, afterSessionCost, capReached, liveCost, previousMean, resolveCaps, showCost } from './cost.mjs';
import { hashProfileDir } from './manifest.mjs';
import { parseArms, planMatrix } from './schedule.mjs';
import { checkFixture, instanceSeed, usesFramework } from './framework.mjs';
import { runSession } from './session.mjs';
import { loadSuite } from './task.mjs';
import { NANO_AIU_SOURCE } from './usage-read.mjs';

export const EXPERIMENT_SCHEMA = 'cairn.experiment/1';
export const PLAN_SCHEMA = 'cairn.experiment-plan/1';
export const DEFAULT_REPS = 3;
export const MAX_REPS = 50;

const SECRET_ENV = ['CAIRN_BRAIN', 'CAIRN_HOME', 'CAIRN_HUB_TOKEN'];

/** The environment of an experiment session: the caller's, without Cairn's own pointers (the owner's brain, home, hub token), plus the profile's. */
export function sessionEnv(base, profileEnv = {}, removeEnv = []) {
  const env = {};
  const removed = new Set([...SECRET_ENV, ...removeEnv].map((name) => name.toUpperCase()));
  for (const [name, value] of Object.entries(base ?? {})) if (value !== undefined && !removed.has(name.toUpperCase())) env[name] = value;
  return { ...env, ...profileEnv };
}

async function defaultConfirm(question, { input = process.stdin, output = process.stderr } = {}) {
  if (!input.isTTY) return null;
  return new Promise((done) => {
    const rl = createInterface({ input, output });
    rl.question(question, (answer) => { rl.close(); done(/^y(es)?$/i.test(answer.trim())); });
  });
}

const number = (value, digits = 1) => (value === null || value === undefined || !Number.isFinite(value) ? '-' : Number(value).toFixed(digits));
const mean = (values) => { const list = values.filter(Number.isFinite); return list.length ? list.reduce((sum, value) => sum + value, 0) / list.length : null; };

function costLine({ estimate, tool, sessions }) {
  const after = afterSessionCost(tool);
  if (!estimate) return `cost: unknown until a pilot has run (${tool.name} counts in ${tool.unit}${liveCost(tool) ? '' : ', and does not report it while a session runs'})${after ? `. It leaves the exact cost in its session folder: the runner reads it from the isolated profile after each session (${after.spendUnit}, shown as ${after.capUnit}) and keeps "unreported" when it is not there` : ''}`;
  return `cost: about ${showCost(estimate.mean * sessions, estimate.unit, 2)} for ${sessions} session(s), from the mean of ${estimate.sessions} earlier session(s) (${estimate.file})`;
}

const tally = (list, key) => Object.fromEntries([...new Set(list.map((item) => item[key]))].sort().map((name) => [name, list.filter((item) => item[key] === name).length]));
const counted = (counts) => Object.entries(counts).map(([name, count]) => `${name} ${count}`).join(', ');

/** Everything that can be known without a model: what would run, in which order, under which caps. */
export function buildPlan({ tool, model, arms, reps, seed, split, suite, tasks, shared, matrix, estimate, caps, warnings }) {
  return {
    schema: PLAN_SCHEMA,
    tool: { id: tool.id, name: tool.name, found: tool.found, version: tool.version ?? null, unit: tool.unit, supportsLiveCost: liveCost(tool) },
    model: model ?? null, arms, reps, seed, split,
    suite: { name: basename(suite), tasks: tasks.map((task) => ({ id: task.id, family: task.family, split: task.split, expects: task.expects, engine: usesFramework(task) ? 'generator-framework' : task.fixture.kind })), shared: shared ?? [] },
    counts: { tasks: tasks.length, arms: arms.length, reps, sessions: matrix.sessions.length, byFamily: tally(tasks, 'family'), bySplit: tally(tasks, 'split') },
    sessions: matrix.sessions.map(({ n, task, rep, arm, position }) => ({ n, task, rep, arm, position })),
    cost: { estimate: estimate ?? null, text: costLine({ estimate, tool, sessions: matrix.sessions.length }) },
    caps: caps ?? null,
    warnings,
  };
}

export function formatPlan(plan, { dryRun }) {
  const lines = [
    `${dryRun ? 'Experiment plan (dry run: no model is called, no result is written)' : 'Experiment plan'}`,
    `Tool: ${plan.tool.name} (${plan.tool.id}${plan.tool.version ? ` ${plan.tool.version}` : ''})${plan.tool.found ? '' : ' - NOT FOUND on this computer'}, model: ${plan.model ?? "the tool's default"}`,
    `Arms: ${plan.arms.join(' vs ')}   repetitions: ${plan.reps}   seed: ${plan.seed}   split: ${plan.split}`,
    `Suite ${plan.suite.name}: ${plan.counts.tasks} task(s). Families: ${counted(plan.counts.byFamily)}. Splits: ${counted(plan.counts.bySplit)} (reported apart; tune is for developing a setup, heldout for the final check)`,
    `Sessions: ${plan.counts.sessions} = ${plan.counts.tasks} task(s) x ${plan.counts.arms} arms x ${plan.counts.reps} repetition(s)`,
    '',
    'Tasks (the replay scenario each one expects; a generated task builds its own workspace from a seed derived per repetition, the same in both arms):',
    ...plan.suite.tasks.map((task) => `  ${task.id.padEnd(26)} ${task.family.padEnd(14)} ${task.split.padEnd(8)} ${task.engine.padEnd(19)} expects ${task.expects.length ? task.expects.join(', ') : 'no scenario (a plain task)'}`),
    ...(plan.suite.shared.length ? [`Not tasks: ${plan.suite.shared.map((name) => `${name}/`).join(', ')} (shared generator code)`, ''] : ['']),
    'Schedule (pairs run in this order; the arm that goes first alternates and comes from the seed):',
  ];
  const pairs = new Map();
  for (const session of plan.sessions) {
    const key = `${session.task}#${session.rep}`;
    if (!pairs.has(key)) pairs.set(key, []);
    pairs.get(key).push(session);
  }
  let index = 0;
  for (const [key, list] of pairs) {
    index += 1;
    lines.push(`  ${String(index).padStart(3)}. ${key.padEnd(36)} ${list.sort((a, b) => a.position - b.position).map((item) => item.arm).join(', then ')}`);
  }
  lines.push('', plan.cost.text);
  if (plan.caps) {
    lines.push(`caps: ${plan.caps.cap ? `${plan.caps.cap.value} ${plan.caps.cap.unit}` : 'no money cap'}${plan.caps.maxSessions ? `, at most ${plan.caps.maxSessions} session(s)` : ''}`);
    for (const note of plan.caps.notes) lines.push(`  ${note}`);
  } else lines.push(`caps: none set (a real run needs ${plan.tool.supportsLiveCost ? '--cap <value>usd or --max-sessions N' : '--max-sessions N'})`);
  for (const warning of plan.warnings) lines.push(`warning: ${warning}`);
  return lines.join('\n');
}

/**
 * Put the session's exact cost on its record when the tool leaves it in its isolated session folder (Copilot: nano_aiu,
 * with its token counts and where they were read from). A tool or profile that cannot give it keeps `unreported`, with
 * the reason. A cost the tool reported while it ran (dollars) is never replaced, and units are never mixed.
 */
function readSessionCost(session, profile, tool) {
  if (Number.isFinite(session.cost?.value) || !profile.readUsage) return;
  const read = afterSessionCost(tool) ? profile.readUsage(session) : null;
  if (!read) return;
  if (read.ok) session.cost = { unit: read.unit, value: read.value, source: `${NANO_AIU_SOURCE}:${read.source}`, from: read.from, calls: read.calls, tokens: read.tokens, ...(read.notes.length ? { notes: read.notes } : {}) };
  else session.cost = { ...session.cost, reason: read.reason };
}

/** Per-arm numbers and the paired outcomes. No significance is computed: the counts are what they are. */
function summarizeSet({ sessions, arms, pairs }) {
  const byArm = {};
  for (const arm of arms) {
    const own = sessions.filter((session) => session.arm === arm);
    const ran = own.filter((session) => session.status === 'ran');
    const costs = {};
    for (const session of ran) {
      const entry = costs[session.cost.unit] ??= { sessions: 0, reported: 0, total: 0 };
      entry.sessions += 1;
      if (Number.isFinite(session.cost.value)) { entry.reported += 1; entry.total += session.cost.value; }
    }
    for (const entry of Object.values(costs)) entry.mean = entry.reported ? entry.total / entry.reported : null;
    const endReasons = {};
    for (const session of ran) endReasons[session.endReason] = (endReasons[session.endReason] ?? 0) + 1;
    byArm[arm] = {
      sessions: own.length, ran: ran.length, setupFailed: own.length - ran.length,
      pass: ran.filter((session) => session.oracle?.pass).length,
      passRate: ran.length ? ran.filter((session) => session.oracle?.pass).length / ran.length : null,
      meanWallMs: mean(ran.map((session) => session.wallMs)),
      meanInputTokens: mean(ran.map((session) => session.usage.inputTokens)), meanOutputTokens: mean(ran.map((session) => session.usage.outputTokens)),
      costs, endReasons,
      approvalsRefused: ran.reduce((sum, session) => sum + session.approvals.refused, 0), approvalsGranted: ran.reduce((sum, session) => sum + session.approvals.granted, 0),
    };
  }
  const paired = { complete: 0, incomplete: 0, bothPass: 0, bothFail: 0, onlyFirstArm: 0, onlySecondArm: 0, withWarnings: 0, discordantWithWarnings: 0 };
  for (const pair of pairs) {
    if (pair.outcome === 'incomplete') paired.incomplete += 1;
    else {
      paired.complete += 1;
      if (pair.warnings?.length) {
        paired.withWarnings += 1;
        if (pair.outcome.endsWith('-only')) paired.discordantWithWarnings += 1;
      }
      if (pair.outcome === 'both-pass') paired.bothPass += 1;
      else if (pair.outcome === 'both-fail') paired.bothFail += 1;
      else if (pair.outcome === `${arms[0]}-only`) paired.onlyFirstArm += 1;
      else paired.onlySecondArm += 1;
    }
  }
  const warned = paired.withWarnings ? ` ${paired.withWarnings} complete pair(s) carry the asymmetric-approvals warning (${paired.discordantWithWarnings} of them discordant): the runner answered their two arms differently, so they are NOT evidence for an arm until their refused approvals have been read.` : '';
  return { byArm, paired, firstArm: arms[0], secondArm: arms[1], note: `Counts only: no significance test is computed. Few pairs cannot show a real difference; the discordant pairs (one arm passes, the other fails) are the evidence.${warned}` };
}

/** The whole run and each split on its own: tune is for developing a setup, only heldout is reported as a result. */
export function summarize({ sessions, arms, pairs }) {
  const whole = summarizeSet({ sessions, arms, pairs });
  const names = [...new Set([...sessions.map((session) => session.split), ...pairs.map((pair) => pair.split)].filter(Boolean))].sort();
  const bySplit = {};
  for (const name of names) {
    const { byArm, paired } = summarizeSet({ sessions: sessions.filter((session) => session.split === name), arms, pairs: pairs.filter((pair) => pair.split === name) });
    bySplit[name] = { byArm, paired };
  }
  return { ...whole, bySplit };
}

const refusedRules = (ledger) => ledger?.refusedByRule ?? (ledger?.refusedList ?? []).reduce((counts, item) => ({ ...counts, [item.rule]: (counts[item.rule] ?? 0) + 1 }), {});
const refusedText = (arm, ledger) => `${arm} refused ${ledger?.refused ?? 0} request(s)${ledger?.refused ? ` (${Object.entries(refusedRules(ledger)).sort().map(([rule, count]) => `${rule} ${count}`).join(', ')})` : ''}`;

/**
 * A pair is only a clean comparison when the runner answered the two arms the same way. When the arms were refused a
 * different number of requests, or by different rules, the difference may come from the runner (an edit or a command it
 * refused) and not from the arm: the pair carries this warning and the summary counts it apart.
 */
export function approvalWarnings(first, second, arms) {
  if (first?.status !== 'ran' || second?.status !== 'ran') return [];
  const key = (ledger) => JSON.stringify(Object.entries(refusedRules(ledger)).sort());
  if (first.approvals.refused === second.approvals.refused && key(first.approvals) === key(second.approvals)) return [];
  return [{
    code: 'asymmetric-approvals',
    detail: `${refusedText(arms[0], first.approvals)}; ${refusedText(arms[1], second.approvals)}. The runner answered the two arms differently, so this pair may be confounded by the runner and not only by the arm: read approvals.refusedList of both sessions before using it as evidence.`,
  }];
}

function pairsOf({ matrix, sessions, arms, splitOf }) {
  return matrix.pairs.map((pair) => {
    const own = Object.fromEntries(arms.map((arm) => [arm, sessions.find((session) => session.pair === pair.pair && session.arm === arm) ?? null]));
    const done = arms.every((arm) => own[arm]?.status === 'ran');
    const passed = (arm) => Boolean(own[arm]?.oracle?.pass);
    const outcome = !done ? 'incomplete' : passed(arms[0]) && passed(arms[1]) ? 'both-pass' : !passed(arms[0]) && !passed(arms[1]) ? 'both-fail' : `${passed(arms[0]) ? arms[0] : arms[1]}-only`;
    return {
      pair: pair.pair, task: pair.task, split: splitOf.get(pair.task) ?? null, rep: pair.rep, order: pair.order, outcome,
      warnings: approvalWarnings(own[arms[0]], own[arms[1]], arms),
      arms: Object.fromEntries(arms.map((arm) => [arm, own[arm] ? { n: own[arm].n, status: own[arm].status, pass: own[arm].oracle?.pass ?? null, endReason: own[arm].endReason ?? null, cost: own[arm].cost ?? null, outputTokens: own[arm].usage?.outputTokens ?? null, wallMs: own[arm].wallMs ?? null } : { status: 'not-run' }])),
    };
  });
}

export function formatResult(result, file) {
  const lines = [`Experiment ${result.id}: ${result.status}${result.aborts.length ? ` (${result.aborts.map((abort) => abort.reason).join('; ')})` : ''}`, `${'arm'.padEnd(12)}${'ran'.padStart(5)}${'pass'.padStart(6)}${'rate'.padStart(8)}${'wall s'.padStart(9)}${'out tok'.padStart(9)}  cost (own unit, never mixed)  refused approvals`];
  for (const arm of result.arms.map((item) => item.name)) {
    const entry = result.summary.byArm[arm];
    const costs = Object.entries(entry.costs).map(([unit, cost]) => `${cost.reported ? showCost(cost.mean, unit) : `unreported ${unit}`}/session (${cost.reported}/${cost.sessions} reported)`).join(', ') || '-';
    lines.push(`${arm.padEnd(12)}${String(entry.ran).padStart(5)}${String(entry.pass).padStart(6)}${(entry.passRate === null ? '-' : `${(entry.passRate * 100).toFixed(0)}%`).padStart(8)}${number(entry.meanWallMs === null ? null : entry.meanWallMs / 1000).padStart(9)}${number(entry.meanOutputTokens, 0).padStart(9)}  ${costs}  ${entry.approvalsRefused}`);
  }
  const p = result.summary.paired;
  for (const pair of result.pairs.filter((item) => item.warnings?.length)) lines.push(`warning: pair ${pair.pair} (${pair.task} rep ${pair.rep}, ${pair.outcome}): ${pair.warnings.map((item) => `${item.code}: ${item.detail}`).join(' ')}`);
  lines.push(`Pairs: ${p.complete} complete, ${p.incomplete} incomplete. Both pass ${p.bothPass}, both fail ${p.bothFail}, only ${result.summary.firstArm} ${p.onlyFirstArm}, only ${result.summary.secondArm} ${p.onlySecondArm}.`, result.summary.note);
  const splits = Object.entries(result.summary.bySplit ?? {});
  if (splits.length > 1) {
    // The two splits are never added together: tune is where a setup is developed, heldout is the result to report.
    lines.push('', 'By split (never added together; tune is for developing a setup, only heldout is a result):');
    for (const [name, part] of splits) {
      const arms = result.arms.map((item) => item.name).map((arm) => `${arm} ${part.byArm[arm].pass}/${part.byArm[arm].ran}`).join(', ');
      lines.push(`  ${name.padEnd(8)} pass ${arms}; pairs ${part.paired.complete} complete (both pass ${part.paired.bothPass}, both fail ${part.paired.bothFail}, only ${result.summary.firstArm} ${part.paired.onlyFirstArm}, only ${result.summary.secondArm} ${part.paired.onlySecondArm}), ${part.paired.incomplete} incomplete`);
    }
  }
  for (const item of result.skipped) lines.push(`skipped: ${item}`);
  for (const session of result.sessions.filter((entry) => entry.status !== 'ran')) lines.push(`setup failed: ${session.task} ${session.arm} rep ${session.rep}: ${session.error}`);
  if (file) lines.push('', `Results: ${file}`);
  return lines.join('\n');
}

/**
 * @param {object} options parsed command line (see cli/commands/eval.mjs)
 * @param {object} seams { tools, makeManager, profiles, confirm, write, writeErr, now, clock, afterwards, signal, env, oracleTimeoutMs }
 * @returns {Promise<{ code: number, result?: object, plan?: object }>}
 */
export async function runExperiment(options, seams = {}) {
  const {
    env = process.env, write = (text) => process.stdout.write(text), writeErr = (text) => process.stderr.write(text),
    tools = workspaceTools, makeManager = (input) => new WorkspaceManager({ ...input, titleOf: () => null, titleDelays: [] }),
    profiles = null, checkCandidate = null, confirm = defaultConfirm, now = () => new Date(), clock = Date.now, afterwards = null, signal = { aborted: false }, oracleTimeoutMs,
  } = seams;
  const fail = (message) => { writeErr(`${message}\n`); return { code: 1 }; };
  const home = cairnHome(options.home, env);
  const dryRun = Boolean(options['dry-run']);
  let arms;
  try { arms = parseArms(options.arms, { candidate: Boolean(options.candidate) }); } catch (error) { return fail(error.message); }
  if (!options.suite) return fail('--suite <folder of tasks> is required (for example evals/tasks).');
  if (!options.tool) return fail('--tool <id> is required: one of the tools `cairn workspace tools` reports as found.');
  let reps = DEFAULT_REPS;
  if (options.reps !== undefined) {
    if (!/^\d+$/.test(String(options.reps)) || Number(options.reps) < 1 || Number(options.reps) > MAX_REPS) return fail(`--reps must be a whole number from 1 to ${MAX_REPS}.`);
    reps = Number(options.reps);
  }
  const model = options.model ?? null;
  if (model !== null && !validModel(model)) return fail('--model must start with a letter or digit and use letters, digits and ". : / @ - _ [ ]".');
  const split = options.split ?? 'all';
  if (!['tune', 'heldout', 'all'].includes(split)) return fail('--split must be all (default), tune or heldout. Tune is for developing a setup; report only heldout, and use it sparingly.');
  const seed = options.seed ?? randomBytes(4).toString('hex');

  const rows = await tools({ cairnHome: home, env });
  const tool = rows.find((row) => row.id === options.tool);
  if (!tool) return fail(`Unknown tool "${options.tool}". Tools: ${rows.map((row) => `${row.id}${row.found ? '' : ' (not found)'}`).join(', ')}.`);
  const warnings = [];
  if (!tool.found) {
    if (!dryRun) return fail(`${tool.name} was not found on this computer. ${tool.install ?? ''}`.trim());
    warnings.push(`${tool.name} is not found on this computer: a real run would refuse. Found: ${rows.filter((row) => row.found).map((row) => row.id).join(', ') || 'none'}.`);
  }

  // A tool that cannot be isolated is refused before anything is built (a dry run says so and goes on).
  const isolation = profiles?.check ? profiles.check(tool) : { ok: true };
  if (!isolation.ok) {
    if (!dryRun) return fail(isolation.reason);
    warnings.push(`a real run would refuse this tool: ${isolation.reason}`);
  }

  let loaded;
  try { loaded = loadSuite(resolve(options.suite)); } catch (error) { return fail(error.message); }
  if (loaded.invalid.length) {
    for (const item of loaded.invalid) writeErr(`Invalid task ${item.dir}:\n${item.errors.map((reason) => `  - ${reason}`).join('\n')}\n`);
    return fail(`${loaded.invalid.length} task(s) of ${loaded.suite} are invalid; fix them first (nothing is skipped silently).`);
  }
  for (const item of loaded.warnings) warnings.push(`task ${item.task}: ${item.warning}`);
  const only = options.task ? String(options.task).split(',').map((id) => id.trim()).filter(Boolean) : null;
  let tasks = loaded.tasks.filter((task) => (split === 'all' || task.split === split) && (!only || only.includes(task.id)));
  if (only) for (const id of only) if (!loaded.tasks.some((task) => task.id === id)) return fail(`No task "${id}" in ${loaded.suite}.`);
  if (!tasks.length) return fail(`No task of ${loaded.suite} is in the "${split}" split${only ? ` and named ${only.join(', ')}` : ''}.`);
  tasks = [...tasks].sort((a, b) => a.id.localeCompare(b.id));
  // A generated task is built twice, for each repetition's seed, before anything is paid for: both arms of a pair
  // must get the same workspace, prompt and hidden tests. (A static task has one fixture: one check, once.)
  const splitOf = new Map(tasks.map((task) => [task.id, task.split]));
  for (const task of tasks.filter((entry) => entry.fixture.kind === 'generator')) {
    for (let rep = 1; rep <= (usesFramework(task) ? reps : 1); rep += 1) {
      let problem;
      try { problem = await checkFixture(task, { seed: instanceSeed(task, seed, rep) }); } catch (error) { problem = `Task ${task.id}: the fixture cannot be built: ${error.message}`; }
      if (problem) return fail(problem);
    }
  }

  let candidate = null;
  if (options.candidate) {
    const path = resolve(options.candidate);
    if (checkCandidate) {
      let verdict;
      try { verdict = checkCandidate(path); } catch (error) { return fail(`The candidate cannot be used: ${error.message}`); }
      if (verdict.errors.length) return fail(`The candidate is refused by Cairn's definition lint (nothing was run):\n${verdict.errors.map((line) => `  - ${line}`).join('\n')}`);
      for (const line of [...verdict.warnings, ...verdict.notes]) warnings.push(`candidate: ${line}`);
      candidate = { path, name: verdict.name, kind: verdict.kind, sha256: verdict.sha256, warnings: verdict.warnings };
    } else {
      // Read it instead of checking it first: a folder answers EISDIR, a missing path ENOENT (no check, then use).
      try {
        candidate = { path, name: basename(path), kind: 'file', sha256: createHash('sha256').update(readFileSync(path)).digest('hex') };
      } catch (error) {
        if (error.code === 'EISDIR') candidate = { path, name: basename(path), kind: 'folder', sha256: hashProfileDir(path).sha256 };
        else if (error.code === 'ENOENT') return fail(`--candidate ${options.candidate} does not exist.`);
        else return fail(`--candidate ${options.candidate} cannot be read: ${error.code ?? error.message}.`);
      }
    }
  }

  const matrix = planMatrix({ tasks: tasks.map((task) => task.id), arms, reps, seed });
  let caps = null;
  if (!dryRun) { try { caps = resolveCaps({ tool, cap: options.cap, maxSessions: options['max-sessions'] }); } catch (error) { return fail(error.message); } }
  else if (options.cap !== undefined || options['max-sessions'] !== undefined) {
    try { caps = resolveCaps({ tool, cap: options.cap, maxSessions: options['max-sessions'] }); } catch (error) { warnings.push(`a real run would refuse these caps: ${error.message}`); }
  }
  if (caps?.maxSessions && caps.maxSessions < matrix.sessions.length) warnings.push(`--max-sessions ${caps.maxSessions} is below the ${matrix.sessions.length} planned sessions: the run stops early and some pairs are incomplete. Use ${matrix.sessions.length} to run them all.`);
  const estimate = previousMean({ home, tool });
  const plan = buildPlan({ tool, model, arms, reps, seed, split, suite: loaded.suite, tasks, shared: loaded.shared, matrix, estimate, caps, warnings });
  if (dryRun) {
    write(options.json ? `${JSON.stringify({ ...plan, dryRun: true }, null, 2)}\n` : `${formatPlan(plan, { dryRun: true })}\n`);
    return { code: 0, plan };
  }
  if (!profiles) return fail('A real run needs isolated profiles, one per arm (the arms must differ only by what is being tested). Use --dry-run to see the plan, or pass --profile <arm>=<folder> for each arm with --profile-env <NAME>.');
  if (!options.json) write(`${formatPlan(plan, { dryRun: false })}\n\n`);
  if (!options.yes) {
    const answer = await confirm(`Run ${plan.counts.sessions} model session(s) on ${tool.name}? This spends ${tool.unit}${caps.cap ? ` (cap ${caps.cap.value} ${caps.cap.unit})` : ''}${caps.maxSessions ? ` (at most ${caps.maxSessions} sessions)` : ''}. [y/N] `);
    if (answer === null) return fail('Needs a terminal to confirm: pass --yes to start without asking (a cap is already required).');
    if (!answer) return fail('Not started.');
  }

  // ---- the run ----
  const id = randomBytes(3).toString('hex');
  const runDir = join(home, 'evals', 'runs', id);
  const started = now();
  const file = join(resultsDir(home), `experiment-${started.toISOString().slice(0, 10)}-${id}.json`);
  const prepared = {};
  const result = {
    schema: EXPERIMENT_SCHEMA, id, status: 'running', generated: started.toISOString(), cairnVersion: currentVersion(), seed, split, reps,
    tool: { id: tool.id, name: tool.name, version: tool.version ?? null, unit: tool.unit, supportsLiveCost: liveCost(tool), costAfterSession: afterSessionCost(tool) ? { unit: afterSessionCost(tool).spendUnit, source: 'the isolated profile\'s session-state, read after each session' } : null },
    model: { requested: model },
    suite: { name: basename(loaded.suite), tasks: tasks.map((task) => ({ id: task.id, family: task.family, split: task.split, promptSha256: task.promptSha256, oracle: task.oracle.kind, expects: task.expects })) },
    arms: [], candidate: candidate ? { name: candidate.name, kind: candidate.kind, sha256: candidate.sha256 ?? null } : null,
    caps: { cap: caps.cap, maxSessions: caps.maxSessions, notes: caps.notes }, plan: { sessions: matrix.sessions.length },
    sessions: [], pairs: [], summary: null, aborts: [], skipped: [], warnings, resultsFile: file,
  };
  const save = () => writeFileAtomic(file, `${JSON.stringify(result, null, 2)}\n`);
  try {
    for (const arm of arms) {
      prepared[arm] = await profiles.prepare({ tool, arm, candidate, runDir });
      const made = prepared[arm];
      result.arms.push({ name: arm, profile: {
        kind: made.kind, manifestSha256: made.manifest.sha256, files: made.manifest.files, parts: made.manifest.parts ?? null,
        harnessVersion: made.harnessVersion ?? tool.version ?? null, cairnVersion: made.cairnVersion ?? currentVersion(),
        candidate: made.candidate ?? null, entryAgent: made.agent ?? null, isolation: made.isolation ?? null,
      } });
    }
    save();
    const spend = new Spend();
    for (const planned of matrix.sessions) {
      const reason = signal.aborted ? 'interrupted: the run was stopped' : capReached({ spend, cap: caps.cap, maxSessions: caps.maxSessions, tool });
      if (reason) {
        result.aborts.push({ reason, before: planned.n });
        result.skipped = matrix.sessions.filter((item) => item.n >= planned.n).map((item) => `session ${item.n} (${item.task} rep ${item.rep} ${item.arm}) not run: ${reason}`);
        break;
      }
      const profile = prepared[planned.arm];
      const stop = (why, extra = {}) => {
        result.aborts.push({ reason: why, before: planned.n, ...extra });
        result.skipped = matrix.sessions.filter((item) => item.n >= planned.n).map((item) => `session ${item.n} (${item.task} rep ${item.rep} ${item.arm}) not run: ${why.split(':')[0]}`);
      };
      // The arm's definitions are applied to the (shared, signed-in) profile folder, then checked against the recorded hash.
      try { profile.activate?.(); } catch (error) { stop(`profile-not-applied: ${error.message}`); break; }
      const check = profile.verify();
      if (!check.ok) {
        stop(`profile-changed: the ${planned.arm} profile no longer matches its recorded hash`, { expected: profile.manifest.sha256, found: check.sha256, changed: check.changed ?? [] });
        break;
      }
      const task = tasks.find((item) => item.id === planned.task);
      const remaining = caps.cap && liveCost(tool) ? Math.max(0.01, Math.min(1000, Math.round((caps.cap.value - spend.total(caps.cap.unit)) * 100) / 100)) : null;
      const session = await runSession({ task, arm: planned.arm, profile, tool, model, makeManager, env: sessionEnv(env, profile.env, profile.removeEnv), runDir, maxBudgetUsd: remaining, signal, clock, oracleTimeoutMs, rep: planned.rep, runSeed: seed });
      Object.assign(session, { n: planned.n, rep: planned.rep, pair: planned.pair, position: planned.position, seed });
      session.profile.hashChecked = 'before the session';
      // After the session: the definitions must be as they were, and the tool must have left its session in the isolated profile.
      let after = null;
      if (session.status === 'ran') {
        const again = profile.verify();
        session.profile.hashChecked = again.ok ? 'before and after the session' : 'before the session; CHANGED during it';
        if (!again.ok) after = { reason: `profile-changed-during-session: the ${planned.arm} profile changed while session ${planned.n} ran`, extra: { expected: profile.manifest.sha256, found: again.sha256, changed: again.changed ?? [] } };
        const seen = profile.evidence?.(session) ?? { confirmed: null, detail: 'not checked' };
        session.profile.isolationEvidence = seen;
        if (seen.confirmed === false && !after) after = { reason: `isolation-unconfirmed: ${seen.detail}. Stopping so that your own tool profile is not used for the other sessions`, extra: {} };
        // The exact cost, from the tool's own session folder INSIDE the isolated profile (never the owner's ledger or folders).
        readSessionCost(session, profile, tool);
        if (caps.cap && afterSessionCost(tool) && !Number.isFinite(session.cost.value) && !after) {
          after = { reason: `cost-unreported: ${session.cost.reason ?? 'the cost of session ' + planned.n + ' could not be read'}. The ${caps.cap.value} ${caps.cap.unit} cap cannot be enforced without it, so the run stops here (--max-sessions is the other limit)`, extra: {} };
        }
      }
      // A tool that records its cost in its own session file (Kiro) is read here, once the session is over; never a guess.
      if (session.status === 'ran' && !Number.isFinite(session.cost?.value) && profile.cost) {
        try {
          const found = profile.cost(session);
          if (found && Number.isFinite(found.value)) session.cost = { unit: tool.unit, value: found.value, source: found.source ?? 'tool-session-file' };
        } catch (error) { result.warnings.push(`session ${planned.n}: the cost could not be read from the tool's session file: ${error.message}`); }
      }
      result.sessions.push(session);
      spend.add(session.status === 'ran' ? session.cost : null);
      if (!options.json) write(`[${planned.n}/${matrix.sessions.length}] ${planned.task} rep ${planned.rep} ${planned.arm}: ${session.status === 'ran' ? `${session.oracle.pass ? 'pass' : 'FAIL'} (${session.endReason}, ${number(session.wallMs / 1000)} s, ${Number.isFinite(session.cost.value) ? showCost(session.cost.value, session.cost.unit) : `cost unreported (${tool.unit})`})` : `not run: ${session.error}`}\n`);
      if (after) {
        result.aborts.push({ reason: after.reason, after: planned.n, ...after.extra });
        result.skipped = matrix.sessions.filter((item) => item.n > planned.n).map((item) => `session ${item.n} (${item.task} rep ${item.rep} ${item.arm}) not run: ${after.reason.split(':')[0]}`);
        save();
        break;
      }
      save();
    }
    if (afterwards) {
      try {
        const extra = await afterwards({ tool, sessions: result.sessions, profiles: prepared, runDir });
        for (const session of result.sessions) {
          const found = extra?.get?.(session.sessionId);
          if (found && !Number.isFinite(session.cost?.value) && Number.isFinite(found.value)) session.cost = { unit: found.unit, value: found.value, source: found.source ?? 'ledger' };
        }
      } catch (error) { result.warnings.push(`the cost could not be read afterwards: ${error.message}`); }
    }
    result.pairs = pairsOf({ matrix, sessions: result.sessions, arms, splitOf });
    result.summary = summarize({ sessions: result.sessions, arms, pairs: result.pairs });
    result.status = result.aborts.length ? 'aborted' : 'completed';
    save();
  } catch (error) {
    result.status = 'failed';
    result.aborts.push({ reason: `error: ${error.message}` });
    try { result.pairs = pairsOf({ matrix, sessions: result.sessions, arms, splitOf }); result.summary = summarize({ sessions: result.sessions, arms, pairs: result.pairs }); save(); } catch { /* the first error is the one to show */ }
    writeErr(`${error.message}\n`);
    return { code: 1, result };
  } finally {
    for (const profile of Object.values(prepared)) { try { profile.cleanup(); } catch { /* the temp folder stays; the OS cleans it */ } }
  }
  write(options.json ? `${JSON.stringify(result, null, 2)}\n` : `\n${formatResult(result, file)}\n`);
  // 0 completed, 2 aborted (a cap, an interrupt or a changed profile: the result file says which, some pairs are incomplete), 1 an error.
  return { code: result.aborts.length ? 2 : 0, result };
}
