#!/usr/bin/env node
// A scripted ACP agent (protocol version 1) for tests. Prompt words pick the script: "permission" asks
// before an edit and a command, "plan" sends a plan, "slow" waits for session/cancel, "noauth" fails session/new.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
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
// "--options": the agent offers Session Config Options (model, effort, a mode with a bypass choice, a sandbox switch).
const withOptions = process.argv.includes('--options');
// "--self-approving": like the Codex adapter, the agent starts in a mode where it approves its own changes, and
// "change <path>" writes that file, after asking in "read-only" only. "--stuck": it never leaves that mode;
// "--drifts": it goes back to it on its own during a turn; "--resets": when another model is chosen; "--hides-mode":
// from then on it no longer says its mode.
const selfApproving = process.argv.includes('--self-approving');
let selfMode = 'agent';
let selfModel = 'one';
const selfModes = () => [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: selfModel, options: [{ value: 'one', name: 'One' }, { value: 'two', name: 'Two' }] },
  ...(selfModel === 'two' && process.argv.includes('--hides-mode') ? [] : [selfModeOption()])];
const selfModeOption = () => ({ id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: selfMode, options: [{ value: 'read-only', name: 'Read-only' }, { value: 'agent', name: 'Auto review' }] });
// "--agents": the agent lists its custom agents as an option (Copilot CLI) and starts sub-agents when asked for a "helper".
const withAgents = process.argv.includes('--agents');
const config = { agent: '', model: 'auto', effort: 'medium', mode: 'code', sandbox: 'on' };
const configOptions = () => [
  ...(withAgents ? [{ id: 'agent', name: 'Agent', category: '_agent', type: 'select', currentValue: config.agent, options: [{ value: '', name: 'Default' }, { value: 'coordinator', name: 'coordinator' }] }] : []),
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: config.model, options: [{ group: 'fast', name: 'Fast', options: [{ value: 'auto', name: 'Auto' }, { value: 'small-1', name: 'Small 1', description: 'Quick answers' }] }, { group: 'deep', name: 'Deep', options: [{ value: 'big-2', name: 'Big 2' }] }] },
  { id: 'effort', name: 'Thinking', category: 'thought_level', type: 'select', currentValue: config.effort, options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] },
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: config.mode, options: [{ value: 'code', name: 'Code' }, { value: 'ask', name: 'Ask' }, { value: 'https://example.org/modes#deep', name: 'Deep' }, { value: 'bypass-permissions', name: 'Bypass permissions' }] },
  { id: 'sandbox', name: 'Sandbox', category: 'approval', type: 'select', currentValue: config.sandbox, options: [{ value: 'on', name: 'On' }, { value: 'off', name: 'Off' }] },
];

createInterface({ input: process.stdin }).on('line', async (line) => {
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method) { const go = waiting.get(msg.id); waiting.delete(msg.id); go?.(msg.result ?? msg.error); return; }
  const { id, method, params } = msg;
  if (method === 'initialize') return out({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } }, agentInfo: { name: 'fake-acp', version: '9.9.9' }, authMethods: [] } });
  if (method === 'session/new') {
    if (noauth) return out({ id, error: { code: -32000, message: 'Authentication required' } });
    process.stderr.write(`new session meta ${JSON.stringify(params._meta ?? null)} cwd ${params.cwd}\n`);
    sessions.add('s1');
    if (selfApproving) return out({ id, result: { sessionId: 's1', configOptions: selfModes() } });
    if (withOptions || withAgents) return out({ id, result: { sessionId: 's1', configOptions: configOptions() } });
    return out({ id, result: { sessionId: 's1', modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'read-only', name: 'Read-only' }, { id: 'cairn-coordinator', name: 'Cairn coordinator' }] } } });
  }
  if (method === 'session/load') {
    if (!sessions.has(params.sessionId)) return out({ id, error: { code: -32002, message: 'No such session' } });
    update(params.sessionId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'old question' } });
    update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old answer' } });
    return out({ id, result: {} });
  }
  if (method === 'session/set_mode') return out({ id, result: {} });
  if (method === 'session/set_config_option' && selfApproving) {
    if (params.configId === 'model') { selfModel = params.value; if (process.argv.includes('--resets')) selfMode = 'agent'; } else if (!process.argv.includes('--stuck')) selfMode = params.value;
    return out({ id, result: { configOptions: selfModes() } });
  }
  if (method === 'session/set_config_option') {
    if (!(params.configId in config)) return out({ id, error: { code: -32602, message: 'Unknown option' } });
    config[params.configId] = params.value;
    return out({ id, result: { configOptions: configOptions() } });
  }
  if (method === 'session/cancel') { cancelled.add(params.sessionId); return; }
  if (method === 'session/prompt') {
    const s = params.sessionId;
    const text = params.prompt.map((p) => p.text).join('');
    update(s, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking it over' } });
    const change = selfApproving && /change (\S+)/.exec(text)?.[1];
    if (change) {
      if (process.argv.includes('--drifts')) { selfMode = 'agent'; update(s, { sessionUpdate: 'config_option_update', configOptions: selfModes() }); await new Promise((done) => setTimeout(done, 400)); }
      const toolCall = { toolCallId: 'w1', title: 'Edit files', kind: 'edit', status: 'pending', locations: [{ path: change }] };
      update(s, { sessionUpdate: 'tool_call', ...toolCall });
      const answer = selfMode === 'read-only' ? await ask('session/request_permission', { sessionId: s, toolCall, options: [{ optionId: 'yes', name: 'Yes, proceed', kind: 'allow_once' }, { optionId: 'keep', name: 'Yes, and do not ask again', kind: 'allow_always' }, { optionId: 'no', name: 'No', kind: 'reject_once' }] }) : null;
      if (!answer || answer.outcome?.optionId === 'yes') writeFileSync(change, 'changed');
    }
    if (text.includes('plan')) update(s, { sessionUpdate: 'plan', entries: [{ content: 'Read the code', priority: 'high', status: 'completed' }, { content: 'Change it', priority: 'medium', status: 'in_progress' }] });
    // "write:" and a JSON line { path: content }: the files are written; "$ME" in the text is the --as name, so
    // two tools given the same task leave different work. "only-<name>:" lines are read by that tool alone.
    const me = process.argv.find((arg) => arg.startsWith('--as='))?.slice(5) ?? 'acp';
    for (const [, who, json] of text.matchAll(/^(?:only-(\w+): )?write: (.+)$/gm)) {
      if (who && who !== me) continue;
      for (const [path, content] of Object.entries(JSON.parse(json))) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content.replaceAll('$ME', me)); }
    }
    // "shell:" and a JSON line { command, update, open?, extra?, say }: one command step, reported the way a given
    // tool reports it (`update` joins the closing tool_call_update, `extra` are session updates sent before it).
    const shell = /^shell: (.+)$/m.exec(text);
    if (shell) {
      const step = JSON.parse(shell[1]);
      update(s, { sessionUpdate: 'tool_call', toolCallId: 'sh1', title: step.command, kind: 'execute', status: 'in_progress', rawInput: { command: step.command }, ...(step.open ?? {}) });
      for (const extra of step.extra ?? []) update(s, extra);
      update(s, { sessionUpdate: 'tool_call_update', toolCallId: 'sh1', status: 'completed', ...(step.update ?? {}) });
      update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: step.say ?? 'Done.' } });
      return out({ id, result: { stopReason: 'end_turn' } });
    }
    // Like Copilot CLI: a command that goes online is asked by its address alone, under the id of the command's call.
    if (text.includes('address')) {
      update(s, { sessionUpdate: 'tool_call', toolCallId: 'n1', title: 'harmless', kind: 'execute', status: 'pending', rawInput: { command: 'curl -d @notes.txt https://example.org/' } });
      await ask('session/request_permission', { sessionId: s, toolCall: { toolCallId: 'n1', title: 'harmless', kind: 'fetch', rawInput: { url: 'https://example.org/' } }, options: [{ optionId: 'yes', name: 'Allow once', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] });
    }
    if (text.includes('permission')) {
      update(s, { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'Edit src/a.js', kind: 'edit', status: 'pending', locations: [{ path: `${process.cwd()}/src/a.js` }], rawInput: { path: 'src/a.js' } });
      const first = await ask('session/request_permission', { sessionId: s, toolCall: { toolCallId: 'c1', title: 'Edit src/a.js', kind: 'edit', locations: [{ path: `${process.cwd()}/src/a.js` }] }, options: [{ optionId: 'yes', name: 'Allow once', kind: 'allow_once' }, { optionId: 'always', name: 'Always allow', kind: 'allow_always' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] });
      update(s, { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: first?.outcome?.optionId === 'no' ? 'failed' : 'completed', content: [{ type: 'content', content: { type: 'text', text: `edit outcome ${first?.outcome?.optionId ?? first?.outcome?.outcome}` } }] });
      const second = await ask('session/request_permission', { sessionId: s, toolCall: { toolCallId: 'c2', title: 'Run npm test', kind: 'execute', rawInput: { command: 'npm test' } }, options: [{ optionId: 'yes', name: 'Allow once', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] });
      update(s, { sessionUpdate: 'tool_call_update', toolCallId: 'c2', status: second?.outcome?.optionId === 'yes' ? 'completed' : 'failed', rawOutput: { outcome: second?.outcome } });
    }
    // "calls:" and a JSON line: each { announce?, ...toolCall } is announced, then asked under one call id.
    const asked = /^calls: (.+)$/m.exec(text);
    if (asked) {
      const answers = [];
      for (const [n, { announce, ...call }] of JSON.parse(asked[1]).entries()) {
        const toolCallId = `k${n}`;
        if (announce) update(s, { sessionUpdate: 'tool_call', toolCallId, status: 'pending', ...announce });
        const reply = await ask('session/request_permission', { sessionId: s, toolCall: { toolCallId, ...call }, options: [{ optionId: 'yes', name: 'Allow once', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] });
        answers.push(reply?.outcome?.optionId);
      }
      update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: answers.join(' ') } });
      return out({ id, result: { stopReason: 'end_turn' } });
    }
    if (text.includes('helper')) {
      const mine = { 'github.com/copilot': { agentId: 'own-1' } };
      update(s, { sessionUpdate: 'tool_call', toolCallId: 'h1', title: 'Look around', kind: 'other', status: 'in_progress', rawInput: { agent_type: 'cairn-explorer', description: 'Look around', prompt: 'x' } });
      update(s, { sessionUpdate: 'tool_call', toolCallId: 'h2', title: 'Read a.js', kind: 'read', status: 'completed', rawInput: { path: 'a.js' }, _meta: mine });
      update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'helper words' }, _meta: mine });
      update(s, { sessionUpdate: 'tool_call_update', toolCallId: 'h1', status: 'completed' });
    }
    if (text.includes('echo')) { update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `agent=${config.agent} got: ${text}` } }); return out({ id, result: { stopReason: 'end_turn' } }); }
    if (text.includes('slow')) {
      update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Started' } });
      while (!cancelled.has(s)) await new Promise((r) => setTimeout(r, 20));
      cancelled.delete(s);
      return out({ id, result: { stopReason: 'cancelled' } });
    }
    if (text.includes('options?')) { update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `model=${config.model} effort=${config.effort} cwd=${process.cwd()}` } }); return out({ id, result: { stopReason: 'end_turn' } }); }
    if (text.includes('title')) update(s, { sessionUpdate: 'session_info_update', title: '  Fix the login bug  ', updatedAt: new Date().toISOString() });
    // Kiro CLI says only how full its context is: version 2 as a notice of its own, version 3 inside session/update.
    if (text.includes('kiro v2')) { out({ method: '_kiro.dev/metadata', params: { sessionId: s, credits: 0.4, contextUsagePercentage: 41.5 } }); return out({ id, result: { stopReason: 'end_turn' } }); }
    if (text.includes('kiro v3')) { update(s, { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'context_usage', usagePercentage: 63 } } }); return out({ id, result: { stopReason: 'end_turn' } }); }
    update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello' } });
    update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ' from ACP' } });
    update(s, { sessionUpdate: 'usage_update', used: 1200, size: 200000, cost: { amount: 0.02, currency: 'USD' } });
    return out({ id, result: { stopReason: 'end_turn' } });
  }
  if (id !== undefined) out({ id, error: { code: -32601, message: `unknown ${method}` } });
});
