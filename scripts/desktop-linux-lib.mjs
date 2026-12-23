// CI only: what the Linux desktop smoke tests share (desktop-install-smoke.mjs, desktop-update-smoke.mjs,
// desktop-ui-smoke-webdriver.mjs). No dependency: they also run on a bare container, with the app's own Node.
import { spawn } from 'node:child_process';
import { readdirSync, readlinkSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { parseJson } from '../core/fs/json.mjs';

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** The first truthy answer of `probe`; an error is an answer that is not there yet, told if it never comes. */
export async function waitFor(what, seconds, probe) {
  const until = Date.now() + seconds * 1000;
  let last = null;
  while (Date.now() < until) {
    try { const value = await probe(); if (value) return value; } catch (error) { last = error; }
    await sleep(500);
  }
  throw new Error(`${what}: not within ${seconds} s${last ? ` (${last.message})` : ''}`);
}

/** Processes whose program file passes. A file replaced or removed since they started keeps its path here. */
export const processes = (passes) => readdirSync('/proc').filter((pid) => /^\d+$/.test(pid)).filter((pid) => {
  try { return passes(readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, '')); } catch { return false; }
}).map(Number);

/**
 * An AI tool that uses Cairn: the `cairn mcp serve` its configuration starts, on a brain. `search` asks the
 * brain a question the way the tool does and fails on anything but an answer.
 */
export async function aiTool(cairn, brain) {
  const child = spawn(cairn, ['mcp', 'serve', '--vault', brain], { stdio: ['pipe', 'pipe', 'ignore'] });
  child.stdin.on('error', () => { /* told by the question that gets no answer */ });
  const waiting = new Map();
  createInterface({ input: child.stdout }).on('line', (line) => { const answer = parseJson(line); waiting.get(answer.id)?.(answer); });
  let last = 0;
  const ask = (method, params = {}) => new Promise((done, fail) => {
    const id = last += 1;
    const late = setTimeout(() => fail(new Error(`The AI tool got no answer to ${method}`)), 20_000);
    waiting.set(id, (answer) => {
      clearTimeout(late);
      if (answer.error || answer.result?.isError) fail(new Error(`The AI tool's ${method} failed: ${JSON.stringify(answer.error ?? answer.result.content)}`));
      else done(answer.result);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } });
  const name = (await ask('tools/list')).tools.map((tool) => tool.name).find((tool) => /search/.test(tool));
  if (!name) throw new Error('Cairn offers an AI tool no search');
  return { pid: child.pid, search: () => ask('tools/call', { name, arguments: { query: 'welcome' } }), stop: () => child.kill() };
}
