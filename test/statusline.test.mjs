// `cairn statusline` (Claude Code's statusLine command). The contract: one line from local files only,
// every segment it cannot show listed in --json, never an error (fallback line, exit 0), a light entry
// script that loads no other Cairn module, and a settings snippet that Cairn prints but never writes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runStatusline, statuslineConfig } from '../cli/commands/statusline.mjs';
import { LEDGER_TAIL_BYTES, compactTokens, formatLine, statusOf } from '../core/statusline/status.mjs';

const ENTRY = fileURLToPath(new URL('../cli/bin/statusline.mjs', import.meta.url));
const CLI = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const NOW = new Date(2026, 11, 14, 15, 0, 0); // local time
const at = (hours, day = 14) => new Date(2026, 11, day, hours, 0, 0).toISOString();
const SESSION = { model: { id: 'claude-opus-5-5', display_name: 'Opus' }, agent: { name: 'cairn:coordinator' }, workspace: { current_dir: '/w' }, session_id: 's1', cost: { total_cost_usd: 0.1 }, context_window: { used_percentage: 62, total_input_tokens: 123_000, total_output_tokens: 1000, context_window_size: 200_000 } };

function home(t, { brain = 'work', ledger = true, proposals = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-statusline-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'config.json'), JSON.stringify({ activeBrain: brain }));
  if (ledger) {
    mkdirSync(join(root, 'usage'));
    const rows = [
      { tool: 'claude-code', ts: at(9), session_id: 'a', model: 'm', cost_native: 10_000, unit: 'token' },
      { tool: 'claude-code', ts: at(14), session_id: 'b', model: 'm', cost_native: 2_345, unit: 'token' },
      { tool: 'claude-code', ts: at(14, 13), session_id: 'c', model: 'm', cost_native: 99_999, unit: 'token' },
      { tool: 'copilot', ts: at(10), session_id: 'd', model: 'm', cost_native: 5, unit: 'aiu' },
    ];
    writeFileSync(join(root, 'usage', 'ledger.jsonl'), `${rows.map((row) => JSON.stringify(row)).join('\n')}\nnot json\n`);
  }
  if (proposals) {
    mkdirSync(join(root, 'proposals'));
    writeFileSync(join(root, 'proposals', 'p1.json'), JSON.stringify({ status: 'proposed' }));
    writeFileSync(join(root, 'proposals', 'p2.json'), JSON.stringify({ status: 'proposed' }));
    writeFileSync(join(root, 'proposals', 'p3.json'), JSON.stringify({ status: 'accepted' }));
    writeFileSync(join(root, 'proposals', 'p4.json'), '{ broken');
  }
  return root;
}

const env = (root) => ({ CAIRN_HOME: root });

test('statusline: brain, Cairn agent, model, today\'s Claude Code tokens and pending proposals in one line', (t) => {
  const root = home(t);
  const status = statusOf({ input: SESSION, env: env(root), now: NOW });
  assert.equal(status.line, 'cairn | brain work | coordinator | Opus | context 62% | $0.10 | 12.3k tok today | 2 proposals');
  assert.equal(status.segments.tokens.today, 12_345, 'only Claude Code rows of the local day count');
  assert.equal(status.segments.tokens.rows, 2);
  assert.deepEqual(status.segments.proposals, { pending: 2, unreadable: 1 });
  assert.deepEqual(status.omitted, []);
  assert.equal(compactTokens(950), '950');
  assert.equal(compactTokens(45_000), '45k');
  assert.equal(compactTokens(4_100_000), '4.1M');
});

test('statusline: what it cannot show is omitted from the line and listed with why', (t) => {
  const root = home(t, { brain: null, ledger: false, proposals: false });
  const status = statusOf({ input: { model: { id: 'x-model' }, agent: { name: 'reviewer' } }, env: env(root), now: NOW });
  assert.equal(status.line, 'cairn | brain own | x-model');
  assert.deepEqual(status.omitted.map(({ segment }) => segment), ['agent', 'context', 'tokens']);
  assert.match(status.omitted[2].reason, /no usage ledger .*cairn usage collect/);
  // Nothing at all: still a line.
  writeFileSync(join(root, 'config.json'), '{ not json');
  const bare = statusOf({ input: 'nonsense', env: env(root), now: NOW });
  assert.equal(bare.line, 'cairn');
  assert.deepEqual(bare.omitted.map(({ segment }) => segment), ['brain', 'agent', 'model', 'context', 'tokens']);
  // No control characters from the session reach the terminal.
  assert.equal(formatLine({ model: 'Op\u001b[31mus\nx' }), 'cairn | Op [31mus x');
});

test('statusline: an expired cache, a nearly full context and a close plan limit are said only when they matter', (t) => {
  const root = home(t, { ledger: false, proposals: false });
  const line = (extra) => statusOf({ input: { model: { id: 'm' }, ...extra }, env: env(root), now: NOW }).line;
  const seconds = NOW.getTime() / 1000;
  const context_window = SESSION.context_window;
  const cache = (over) => ({ warm: true, caching_observed: true, ttl: '1h', expires_at: seconds + 600, ...over });
  assert.equal(line({ context_window, prompt_cache: cache() }), 'cairn | brain work | m | context 62%');
  assert.match(line({ context_window, prompt_cache: cache({ warm: false, expires_at: null }) }), /cache expired, next message rereads 124k$/);
  assert.match(line({ context_window, prompt_cache: cache({ expires_at: seconds - 1 }) }), /cache expired/, 'a line drawn late goes by the time');
  assert.doesNotMatch(line({ context_window, prompt_cache: cache({ warm: false, caching_observed: false }) }), /cache/, 'without a cache, none expires');
  assert.doesNotMatch(line({ context_window: { ...context_window, total_input_tokens: 9000 }, prompt_cache: cache({ warm: false }) }), /cache/);
  assert.match(line({ context_window: { ...context_window, used_percentage: 86.4 } }), /context 86%, start fresh soon$/);
  assert.equal(line({ rate_limits: { five_hour: { used_percentage: 23 }, seven_day: { used_percentage: 91.2 } } }), 'cairn | brain work | m | week limit 91%');
  assert.equal(line({ context_window: { used_percentage: null }, cost: { total_cost_usd: 'x' }, rate_limits: 4, prompt_cache: [] }), 'cairn | brain work | m');
});

test('statusline: a large ledger is read from its end only, and says the count is partial', (t) => {
  const root = home(t);
  const filler = `${JSON.stringify({ tool: 'copilot', ts: at(1, 1), session_id: 'old', model: 'm', cost_native: 1 })}\n`.repeat(Math.ceil((LEDGER_TAIL_BYTES * 1.5) / 80));
  const ledger = join(root, 'usage', 'ledger.jsonl');
  writeFileSync(ledger, filler + readFileSync(ledger, 'utf8'));
  const status = statusOf({ input: SESSION, env: env(root), now: NOW });
  assert.equal(status.segments.tokens.today, 12_345);
  assert.equal(status.segments.tokens.partial, true);
  assert.match(status.line, /12\.3k tok today\+/);
});

test('statusline: reads the session from stdin, never fails, and --print-config writes nothing', async (t) => {
  const root = home(t);
  const out = [];
  const run = (args, text) => runStatusline(args, { stdin: Readable.from([text]), env: env(root), now: NOW, write: (value) => out.push(value) });
  assert.equal(await run([], JSON.stringify(SESSION)), 0);
  assert.equal(out.pop(), 'cairn | brain work | coordinator | Opus | context 62% | $0.10 | 12.3k tok today | 2 proposals\n');
  assert.equal(await run(['--json'], '{ not json'), 0);
  assert.equal(JSON.parse(out.pop()).omitted[0].segment, 'input');
  assert.equal(await run(['--bogus'], ''), 0, 'even a usage error prints the fallback line');
  assert.equal(out.pop(), 'cairn\n');

  const snippet = statuslineConfig({ node: 'C:\\Program Files\\nodejs\\node.exe', entry: 'C:\\cairn\\cli\\bin\\statusline.mjs' });
  assert.deepEqual(snippet, { statusLine: { type: 'command', command: '"C:/Program Files/nodejs/node.exe" "C:/cairn/cli/bin/statusline.mjs"', padding: 0 } });
  assert.equal(statuslineConfig({ node: '/x/$(evil)/node' }).statusLine.command, 'cairn statusline', 'a path a shell could expand falls back to the shim');
  // CLI audit finding 30: a home with $, a quote or a backtick is single-quoted, and the shell gives it back unchanged.
  for (const home of ['/tmp/my $HOME dir', "/tmp/it's `x` \"q\"", '/tmp/$(touch pwned)']) {
    const { command } = statuslineConfig({ home }).statusLine;
    assert.match(command, /^cairn statusline --home '/);
    if (process.platform !== 'win32') {
      const echoed = spawnSync('sh', ['-c', command.replace(/^cairn statusline --home /, 'printf %s ')], { encoding: 'utf8' });
      assert.equal(echoed.stdout, home, `the shell reads ${JSON.stringify(home)} back as it is`);
    }
  }
  const before = readdirSync(root).sort();
  const printed = spawnSync(process.execPath, [CLI, 'statusline', '--print-config', '--home', root], { encoding: 'utf8', env: { ...process.env, HOME: root, USERPROFILE: root } });
  assert.equal(printed.status, 0);
  assert.equal(JSON.parse(printed.stdout).statusLine.type, 'command');
  assert.deepEqual(readdirSync(root).sort(), before, 'Cairn never writes Claude Code settings');
});

test('statusline: the entry script loads no other Cairn module and answers fast', (t) => {
  // Speed guardrail: the status line code imports Node built-ins and itself only, never the CLI,
  // the packs or the brain index.
  assert.deepEqual([...readFileSync(fileURLToPath(new URL('../core/fs/json.mjs', import.meta.url)), 'utf8').matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]), ['node:fs']);
  for (const file of ['../cli/bin/statusline.mjs', '../cli/commands/statusline.mjs', '../core/statusline/status.mjs']) {
    const source = readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8');
    for (const [, specifier] of source.matchAll(/^import .* from '([^']+)';$/gm)) {
      // core/fs/json.mjs (the BOM-safe JSON reader) imports node:fs only.
      assert.ok(specifier.startsWith('node:') || ['../commands/statusline.mjs', '../../core/statusline/status.mjs', '../../core/fs/json.mjs', '../fs/json.mjs'].includes(specifier), `${file} imports ${specifier}`);
    }
  }
  const root = home(t);
  const started = process.hrtime.bigint();
  const result = spawnSync(process.execPath, [ENTRY], { input: JSON.stringify(SESSION), encoding: 'utf8', env: { ...process.env, CAIRN_HOME: root } });
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^cairn \| brain work \| coordinator \| Opus/);
  t.diagnostic(`statusline entry answered in ${ms.toFixed(0)} ms`);
  assert.ok(ms < 2000, `took ${ms} ms`); // generous for CI; typical is well under 150 ms
});
