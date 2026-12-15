// `cairn setup`: the guided first run in a terminal (core/setup/setup.mjs does the work).
// Prompts only when stdin is a terminal and neither --yes nor --dry-run is given. Without a terminal and without
// --yes it prints the plan and exits 2, writing nothing. --dry-run never writes.
import { createInterface } from 'node:readline/promises';
import { parseTools, runSetupFlow } from '../../core/setup/setup.mjs';
import { NEUTRAL_NAME } from '../../core/tools/presence.mjs';

export const SETUP_USAGE = 'Usage: cairn setup [--yes] [--brain <folder>] [--template work|life|base] [--preset <id>] [--tools <ids>] [--dry-run] [--json] [--home <dir>]';
const VALUE_OPTIONS = { '--brain': 'brain', '--template': 'template', '--preset': 'preset', '--tools': 'tools', '--home': 'home' };

export function parseSetupArgs(args) {
  const options = { yes: false, dryRun: false, json: false };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--yes' || argument === '-y') options.yes = true;
    else if (argument === '--dry-run') options.dryRun = true;
    else if (argument === '--json') options.json = true;
    else if (Object.hasOwn(VALUE_OPTIONS, argument)) {
      const value = args[++index];
      if (value === undefined || value === '' || value.startsWith('--')) throw new Error(`${argument} requires a value`);
      options[VALUE_OPTIONS[argument]] = argument === '--tools' ? parseTools(value) : value;
    } else throw new Error(`Unknown setup option: ${argument}\n${SETUP_USAGE}`);
  }
  return options;
}

const MARK = { done: 'done', skipped: 'skipped', failed: 'FAILED' };
const toolName = (id) => (id === 'cairn' ? 'Cairn' : NEUTRAL_NAME[id] ?? id);

/** Text lines for one step result (or a list / preview the flow shows before it asks). */
export function formatSetupEvent(event) {
  if (event.id === undefined && event.list) return event.list.map((line) => `  ${line}`);
  if (event.id === undefined && event.preview) {
    return event.preview.flatMap(({ tool, files }) => [`  ${toolName(tool)}:`, ...files.map(({ path, action }) => `    ${action.padEnd(6)} ${path}`)]);
  }
  const number = ['checks', 'brain', 'preset', 'install', 'verify', 'next'].indexOf(event.id) + 1;
  const lines = [`${number}/6 ${event.title}: ${event.already ? 'already set up' : MARK[event.status]}`, `  ${event.message}`];
  if (event.id === 'checks') {
    for (const tool of event.detected ?? []) lines.push(`  - ${tool.name}${tool.lead ? ' (leading tool)' : ''}${tool.via ? `, found as ${tool.via}` : ''}`);
  }
  if (event.id === 'preset' && !event.already && !event.preset && event.presets?.length) {
    for (const preset of event.presets) lines.push(`  - ${preset.id}  ${preset.title}${preset.for ? `: ${preset.for}` : ''}`);
  }
  if (event.id === 'install' && event.preview?.length) {
    // The full list before anything is written; a count per tool once it is written (--json has every path).
    for (const { tool, files } of event.preview) {
      if (event.status === 'done') lines.push(`  ${toolName(tool)}: ${files.length} file(s)`);
      else {
        lines.push(`  ${toolName(tool)}:`);
        for (const { path, action } of files) lines.push(`    ${action.padEnd(6)} ${path}`);
      }
    }
  }
  if (event.id === 'verify') {
    for (const tool of event.tools ?? []) {
      for (const row of tool.failing) lines.push(`  ${tool.id} ${row.check} ${row.status}: ${row.message}${row.fix ? ` (fix: ${row.fix})` : ''}`);
    }
  }
  if (event.id === 'next') for (const command of event.commands ?? []) lines.push(`  ${command}`);
  for (const path of event.wouldWrite ?? []) if (event.id !== 'install') lines.push(`  would write ${path}`);
  for (const path of event.written ?? []) if (event.id !== 'install') lines.push(`  wrote ${path}`);
  for (const note of event.notes ?? []) lines.push(`  note: ${note}`);
  if (event.fix) lines.push(`  fix: ${event.fix}`);
  return lines;
}

/**
 * Seams for tests: `interactive` (default: stdin is a terminal), `ask`, `out` (stdout writer),
 * `err`, and the flow seams `env`, `platform`, `detectTools`, `adapters`, `cwd`.
 */
export async function runSetup(args = [], seams = {}) {
  const out = seams.out ?? ((text) => process.stdout.write(`${text}\n`));
  const err = seams.err ?? ((text) => process.stderr.write(`${text}\n`));
  let options;
  try {
    options = parseSetupArgs(args);
  } catch (error) {
    err(error.message);
    return 1;
  }
  const interactive = seams.interactive ?? Boolean(process.stdin.isTTY);
  const mode = options.dryRun ? 'dry-run' : options.yes || interactive ? 'apply' : 'plan';
  let ask = null;
  let readline = null;
  if (mode === 'apply' && interactive && !options.yes) {
    ask = seams.ask ?? null;
    if (!ask) {
      // With --json the questions go to stderr, so stdout stays one JSON document.
      readline = createInterface({ input: process.stdin, output: options.json ? process.stderr : process.stdout });
      ask = async (question, fallback) => {
        const answer = await readline.question(`${question}${fallback ? ` [${fallback}]` : ''}: `);
        return answer.trim() === '' ? String(fallback ?? '') : answer;
      };
    }
  }
  // With --json, stdout is the JSON document only; what a question needs (preset list, install preview) goes to stderr.
  const show = options.json
    ? (event) => { if (ask && event.id === undefined) for (const line of formatSetupEvent(event)) err(line); }
    : (event) => { for (const line of formatSetupEvent(event)) out(line); };
  if (!options.json) {
    out(mode === 'plan'
      ? 'Cairn setup plan (no terminal to ask in and no --yes: nothing will be written).'
      : mode === 'dry-run' ? 'Cairn setup, dry run (nothing will be written).' : 'Cairn setup.');
  }
  let result;
  try {
    result = await runSetupFlow({ ...options, mode }, {
      ask, log: show, env: seams.env, platform: seams.platform, detectTools: seams.detectTools,
      ...(seams.adapters ? { adapters: seams.adapters } : {}), ...(seams.cwd ? { cwd: seams.cwd } : {}),
    });
  } catch (error) {
    err(error.message);
    return 1;
  } finally {
    readline?.close();
  }
  if (options.json) out(JSON.stringify(result, null, 2));
  else if (mode === 'plan') out('Exit 2: plan only. Run `cairn setup` in a terminal, or add --yes to apply it.');
  return result.exitCode;
}
