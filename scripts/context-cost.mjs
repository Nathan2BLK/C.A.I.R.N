// What Cairn adds to every message in Claude Code, in the tool's own count (docs/workspace/CONTEXT.md).
// Maintainers only: `node scripts/context-cost.mjs` needs `claude` on PATH. It works in throwaway homes, signs
// in nowhere and calls no model: it asks Claude Code for its context before any message is sent.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseJson } from '../core/fs/json.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'cli', 'bin', 'cairn.mjs');
const MODEL = 'sonnet';
const base = mkdtempSync(join(tmpdir(), 'cairn-context-'));
const envFor = (home) => ({ PATH: process.env.PATH ?? `${dirname(process.execPath)}${delimiter}`, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home, DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });

function home(name, { cairn = false, everyPack = false } = {}) {
  const dir = join(base, name);
  mkdirSync(join(dir, 'project'), { recursive: true });
  const run = (...args) => execFileSync(process.execPath, [CLI, ...args, '--home', dir], { env: envFor(dir), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
  if (everyPack) for (const pack of parseJson(run('pack', 'list'))) if (!pack.enabled) run('pack', 'enable', pack.name);
  if (cairn) run('install', '--apply');
  return dir;
}

/** The categories of Claude Code's own context report, before any message. */
function measure(dir, extra = []) {
  return new Promise((done, fail) => {
    const child = spawn('claude', ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--model', MODEL, ...extra], { cwd: join(dir, 'project'), env: envFor(dir), stdio: ['pipe', 'pipe', 'ignore'] });
    const end = (act, value) => { clearTimeout(timer); child.removeAllListeners('exit'); child.once('exit', () => act(value)); if (!child.kill()) act(value); };
    const timer = setTimeout(() => end(fail, new Error('Claude Code gave no context within 40 seconds')), 40_000);
    const ask = (id, request) => child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: id, request })}\n`);
    child.on('error', (error) => end(fail, error));
    child.on('exit', (code) => end(fail, new Error(`Claude Code stopped (${code})`)));
    createInterface({ input: child.stdout }).on('line', (text) => {
      let message; try { message = parseJson(text); } catch { return; }
      const answer = message.type === 'control_response' ? message.response : null;
      if (answer?.subtype === 'error') end(fail, new Error(String(answer.error).slice(0, 200)));
      else if (answer?.request_id === 'start') ask('context', { subtype: 'get_context_usage', detail: 'summary' });
      else if (answer?.request_id === 'context') end(done, answer.response);
    });
    ask('start', { subtype: 'initialize' });
  });
}

try {
  const bare = home('bare');
  const usual = home('usual', { cairn: true });
  const every = home('every', { cairn: true, everyPack: true });
  const coordinator = ['--agent', 'cairn:coordinator'];
  const rows = {};
  for (const [label, dir, extra] of [['Claude Code alone', bare], ['with Cairn', usual], ['with Cairn, coordinator', usual, coordinator], ['every pack', every], ['every pack, coordinator', every, coordinator]]) {
    const got = await measure(dir, extra);
    const of = (id) => got.categories.find((c) => c.name === id)?.tokens ?? 0;
    rows[label] = { total: got.totalTokens, prompt: of('System prompt'), tools: of('System tools'), agents: of('Custom agents'), skills: of('Skills'), rest: of('Messages') + of('Memory files') };
  }
  const alone = rows['Claude Code alone'].total;
  for (const row of Object.values(rows)) row['vs alone'] = row.total - alone;
  console.table(rows);
} finally { rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
