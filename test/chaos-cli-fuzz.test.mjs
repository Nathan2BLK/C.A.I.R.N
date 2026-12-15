// Chaos suite, CLI surface: every command of the exported COMMANDS list (and the main subcommands) with no
// arguments, --help, an unknown flag, --json and a flag missing its value. Whatever the input: no stack
// trace, an exit code of 0, 1 or 2, --help names the command, --json prints JSON on stdout (the command's
// own, or {"error"} on failure), and an unknown flag is never silently taken as success.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { COMMANDS } from '../cli/bin/cairn.mjs';
import { runCliBatch, STACK_TRACE } from './support/cli-batch.mjs';

// `cairn hub` with no option (or only --json) serves until Ctrl+C: it is run with --help, an unknown flag
// and a missing value only. Everything else runs every variant.
const LONG_RUNNING = new Set(['hub', 'hub --json']);

// Commands that never fail on purpose (they run inside the agent tools): an unknown flag exits 0.
const NEVER_FAILS = new Set(['hook', 'statusline']);

const ERRORS_ONLY = new Set(['mcp serve', 'service open']);

// Open items owned by another thread (brain commands): `todo` with the note, never skipped silently.
const TODO = new Map([
  ['brain list', 'brain area (other thread): "brain list --x" says "brain brains list does not accept options" without naming --x, cli/commands/brain-bridge.mjs:559; /tmp/audit/chaos-open.md item 4'],
  ['brain search', 'brain area (other thread): "brain search --x" without a brain says "No vault found" before rejecting --x; /tmp/audit/chaos-open.md item 4'],
]);

const SUBCOMMANDS = [
  'config get', 'config set', 'config list', 'config path', 'service status', 'service autostart', 'service open',
  'pack list', 'pack info', 'pack enable', 'pack disable', 'pack new', 'pack validate', 'pack add', 'pack update', 'pack outdated',
  'pack search', 'pack remove', 'pack sync', 'preset list', 'preset show', 'preset apply', 'preset revert',
  'backup init', 'backup run', 'backup status', 'backup restore', 'propose list', 'propose show', 'propose accept', 'propose reject',
  'propose revert', 'propose new', 'team model', 'team graph', 'usage report', 'usage savings', 'usage whatif', 'usage probe',
  'eval replay', 'eval compare', 'eval baseline', 'security scan', 'brand list', 'brand show', 'brand check', 'brand tokens',
  'doctor --fix', 'doctor --report', 'verify --live', 'mcp serve', 'brain info', 'brain list', 'brain search', 'brain template',
];

const VARIANTS = [
  { id: 'no args', args: [] },
  { id: '--help', args: ['--help'] },
  { id: 'unknown flag', args: ['--no-such-flag-xyz'] },
  { id: '--json', args: ['--json'] },
  { id: 'flag missing its value', args: ['--home'] },
];

let base;
const cases = [];

function plan(command, variant) {
  const words = command.split(' ');
  if (LONG_RUNNING.has([...words, ...variant.args].join(' '))) return null;
  // `mcp serve` waits for an MCP client on stdin and `service open` starts the background hub and a
  // browser: only their argument errors are fuzzed.
  if (ERRORS_ONLY.has(command) && !['--help', 'unknown flag', 'flag missing its value'].includes(variant.id)) return null;
  return [...words, ...variant.args];
}

before(async () => {
  base = mkdtempSync(join(tmpdir(), 'cairn-chaos-fuzz-'));
  const calls = [];
  let n = 0;
  for (const command of [...COMMANDS, ...SUBCOMMANDS]) {
    for (const variant of VARIANTS) {
      const args = plan(command, variant);
      if (!args) continue;
      const root = join(base, `c${n += 1}`);
      mkdirSync(join(root, '.cairn'), { recursive: true });
      cases.push({ command, variant, index: calls.length });
      // A flag missing its value is the last argument: no --home after it.
      calls.push({ args, root, home: join(root, '.cairn'), timeoutMs: 20_000 });
    }
  }
  const results = await runCliBatch(calls, { workers: 4, timeoutMs: 170_000 });
  for (const item of cases) item.result = results[item.index];
});

after(() => rmSync(base, { recursive: true, force: true }));

function check(item) {
  const { command, variant, result } = item;
  const problems = [];
  const output = `${result.stdout}\n${result.stderr}`;
  if (result.crash.length) problems.push(`crashed: ${result.crash[0].split('\n').slice(0, 3).join(' | ')}`);
  if (STACK_TRACE.test(output)) problems.push(`stack trace: ${output.match(STACK_TRACE)[0].trim()}`);
  if (![0, 1, 2].includes(result.code)) problems.push(`exit ${result.code}`);
  const top = command.split(' ')[0];
  if (variant.id === '--help') {
    if (result.code !== 0) problems.push(`--help exits ${result.code}`);
    if (!new RegExp(`cairn ${top}\\b`).test(result.stdout)) problems.push(`--help does not name "cairn ${top}": ${result.stdout.slice(0, 120)}`);
  }
  if (variant.id === 'unknown flag' && !NEVER_FAILS.has(top)) {
    if (result.code === 0) problems.push(`an unknown flag is accepted (exit 0): ${output.slice(0, 160)}`);
    else if (!output.includes('--no-such-flag-xyz') && !/usage|unknown|requires|expected/i.test(output)) problems.push(`the unknown flag is not named: ${output.slice(0, 160)}`);
  }
  if (variant.id === 'flag missing its value' && result.code === 0 && !NEVER_FAILS.has(top)) {
    problems.push(`--home without a value is accepted (exit 0): ${output.slice(0, 160)}`);
  }
  if (variant.id === '--json' && result.stdout.trim()) {
    try { JSON.parse(result.stdout); } catch { problems.push(`--json stdout is not JSON: ${result.stdout.slice(0, 160)}`); }
  }
  if (variant.id === '--json' && result.code !== 0 && !result.stdout.trim()) problems.push('--json failure printed nothing on stdout');
  return problems;
}

test('the fuzz covers every command of COMMANDS with every variant', () => {
  for (const command of COMMANDS) {
    const ran = cases.filter((item) => item.command === command).map(({ variant }) => variant.id);
    const expected = VARIANTS.filter((variant) => plan(command, variant)).map(({ id }) => id);
    assert.deepEqual(ran, expected, command);
    assert.ok(ran.length >= 3, `${command}: at least --help, an unknown flag and a missing value`);
  }
});

for (const command of [...COMMANDS, ...SUBCOMMANDS]) {
  test(`cli fuzz: cairn ${command}`, { todo: TODO.get(command) }, () => {
    const mine = cases.filter((item) => item.command === command);
    assert.ok(mine.length > 0);
    const problems = mine.flatMap((item) => check(item).map((problem) => `${item.variant.id}: ${problem}`));
    assert.deepEqual(problems, []);
  });
}
