#!/usr/bin/env node
// A scripted ACP agent (protocol version 1) for tests. Prompt words pick the script: "permission" asks
// before an edit and a command, "plan" sends a plan, "slow" waits for session/cancel, "noauth" fails session/new.
import { createInterface } from 'node:readline';

// `node --test` also runs every .mjs under test/: without the flag the tests pass, do nothing.
if (!process.argv.includes('--cairn-fake')) process.exit(0);

const out = (value) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...value })}\n`);
const update = (sessionId, u) => out({ method: 'session/update', params: { sessionId, update: u } });
let nextId = 1000;
const waiting = new Map();
const cancelled = new Set();
const sessions = new Set(['old-session']);
const ask = (method, params) => new Promise((resolve) => { const id = nextId++; waiting.set(id, resolve); out({ id, method, params }); });
const noauth = process.argv.includes('--noauth');

createInterface({ input: process.stdin }).on('line', async (line) => {
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method) { const go = waiting.get(msg.id); waiting.delete(msg.id); go?.(msg.result ?? msg.error); return; }
  const { id, method, params } = msg;
  if (method === 'initialize') return out({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } }, agentInfo: { name: 'fake-acp', version: '9.9.9' }, authMethods: [] } });
  if (method === 'session/new') {
    if (noauth) return out({ id, error: { code: -32000, message: 'Authentication required' } });
    process.stderr.write(`new session meta ${JSON.stringify(params._meta ?? null)} cwd ${params.cwd}\n`);
    sessions.add('s1');
    return out({ id, result: { sessionId: 's1', modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'cairn-coordinator', name: 'Cairn coordinator' }] } } });
  }
  if (method === 'session/load') {
    if (!sessions.has(params.sessionId)) return out({ id, error: { code: -32002, message: 'No such session' } });
    update(params.sessionId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'old question' } });
    update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old answer' } });
    return out({ id, result: {} });
  }
  if (method === 'session/set_mode') return out({ id, result: {} });
  if (method === 'session/cancel') { cancelled.add(params.sessionId); return; }
  if (method === 'session/prompt') {
    const s = params.sessionId;
    const text = params.prompt.map((p) => p.text).join('');
    update(s, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking it over' } });
    if (text.includes('plan')) update(s, { sessionUpdate: 'plan', entries: [{ content: 'Read the code', priority: 'high', status: 'completed' }, { content: 'Change it', priority: 'medium', status: 'in_progress' }] });
    if (text.includes('permission')) {
      update(s, { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'Edit src/a.js', kind: 'edit', status: 'pending', locations: [{ path: `${process.cwd()}/src/a.js` }], rawInput: { path: 'src/a.js' } });
      const first = await ask('session/request_permission', { sessionId: s, toolCall: { toolCallId: 'c1', title: 'Edit src/a.js', kind: 'edit', locations: [{ path: `${process.cwd()}/src/a.js` }] }, options: [{ optionId: 'yes', name: 'Allow once', kind: 'allow_once' }, { optionId: 'always', name: 'Always allow', kind: 'allow_always' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] });
      update(s, { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: first?.outcome?.optionId === 'no' ? 'failed' : 'completed', content: [{ type: 'content', content: { type: 'text', text: `edit outcome ${first?.outcome?.optionId ?? first?.outcome?.outcome}` } }] });
      const second = await ask('session/request_permission', { sessionId: s, toolCall: { toolCallId: 'c2', title: 'Run npm test', kind: 'execute', rawInput: { command: 'npm test' } }, options: [{ optionId: 'yes', name: 'Allow once', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] });
      update(s, { sessionUpdate: 'tool_call_update', toolCallId: 'c2', status: second?.outcome?.optionId === 'yes' ? 'completed' : 'failed', rawOutput: { outcome: second?.outcome } });
    }
    if (text.includes('slow')) {
      update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Started' } });
      while (!cancelled.has(s)) await new Promise((r) => setTimeout(r, 20));
      cancelled.delete(s);
      return out({ id, result: { stopReason: 'cancelled' } });
    }
    if (text.includes('title')) update(s, { sessionUpdate: 'session_info_update', title: '  Fix the login bug  ', updatedAt: new Date().toISOString() });
    update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello' } });
    update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ' from ACP' } });
    update(s, { sessionUpdate: 'usage_update', used: 1200, size: 200000, cost: { amount: 0.02, currency: 'USD' } });
    return out({ id, result: { stopReason: 'end_turn' } });
  }
  if (id !== undefined) out({ id, error: { code: -32601, message: `unknown ${method}` } });
});
