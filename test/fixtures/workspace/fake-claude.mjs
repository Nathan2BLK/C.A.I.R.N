#!/usr/bin/env node
// A scripted stand-in for `claude -p --input-format stream-json --output-format stream-json` (tests only).
// The prompt text picks the script: "permission" asks for a Bash approval, "agent" hands off to a sub-agent,
// "slow" waits for an interrupt, "fail" ends with an error result, "crash" exits with code 3, "web page" asks to
// open one, "settings?" answers with the permission mode and model last set through control requests.
import { createInterface } from 'node:readline';

// `node --test` also runs every .mjs under test/: without the flag the tests pass, do nothing.
if (!process.argv.includes('--cairn-fake')) process.exit(0);

const args = process.argv.slice(2);
const sessionId = args[args.indexOf('--session-id') + 1] || args[args.indexOf('--resume') + 1] || 'fake-session';
const out = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
let initDone = false;
let pendingPermission = null;
let waitingInterrupt = null;
let n = 0;
let setMode = null;
let setModelTo = null;

process.stderr.write(`fake claude ${args.join(' ')}\n`);
let flagSettings = null;
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.type === 'control_request' && msg.request?.subtype === 'initialize') { out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } }); return; }
  if (msg.type === 'control_request' && ['set_permission_mode', 'set_model'].includes(msg.request?.subtype)) {
    if (msg.request.subtype === 'set_permission_mode') setMode = msg.request.mode;
    else setModelTo = msg.request.model ?? 'default';
    out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } });
    return;
  }
  if (msg.type === 'control_request' && msg.request?.subtype === 'apply_flag_settings') {
    flagSettings = msg.request.settings;
    out({ type: 'control_response', response: args.includes('old-model') ? { subtype: 'error', request_id: msg.request_id, error: 'Unknown control request' } : { subtype: 'success', request_id: msg.request_id, response: {} } });
    return;
  }
  // Sizes as Claude Code 2.1.357 gives them. "no-context": a version that does not know the question.
  if (msg.type === 'control_request' && msg.request?.subtype === 'get_context_usage') {
    if (msg.request.detail !== 'summary') throw new Error('only the free summary may be asked');
    if (args.includes('no-context')) { out({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: 'Unsupported control request subtype: get_context_usage' } }); return; }
    const messages = 1000 + 9000 * n;
    out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {
      categories: [{ id: 'system_prompt', name: 'System prompt', tokens: 3000, kind: 'used' }, { id: 'system_tools', name: 'System tools', tokens: 12000, kind: 'used' }, { id: 'mcp_tools_deferred', name: 'MCP tools (deferred)', tokens: 9000, kind: 'deferred' }, { id: 'custom_agents', name: 'Custom agents', tokens: 2000, kind: 'used' }, { id: 'memory_files', name: 'Memory files', tokens: 1500, kind: 'used' }, { id: 'skills', name: 'Skills', tokens: 6500, kind: 'used' }, { id: 'messages', name: 'Messages', tokens: messages, kind: 'used' }, { id: 'autocompact_buffer', name: 'Autocompact buffer', tokens: 33000, kind: 'buffer' }, { id: 'free_space', name: 'Free space', tokens: 142000 - messages, kind: 'free' }],
      totalTokens: 25000 + messages, maxTokens: 200000, rawMaxTokens: 200000, percentage: 13, model: 'claude-sonnet-5-5', isAutoCompactEnabled: true, autoCompactThreshold: 167000,
      memoryFiles: [{ path: '/p/CLAUDE.md', type: 'Project', tokens: 1500 }], mcpTools: [{ name: 'q', serverName: 'cairn', tokens: 700, isLoaded: false }], agents: [{ agentType: 'cairn:planner', source: 'plugin', tokens: 1100 }, { agentType: 'cairn:tester', source: 'plugin', tokens: 900 }],
      skills: { totalSkills: 2, includedSkills: 2, tokens: 6500, skillFrontmatter: [{ name: 'cairn:create', source: 'plugin', pluginName: 'cairn', tokens: 500 }, { name: 'big:one', source: 'plugin', pluginName: 'big', tokens: 6000 }] },
      messageBreakdown: { userMessageTokens: 40, assistantMessageTokens: 60, toolCallsByType: [{ name: 'Read', callTokens: 100, resultTokens: messages - 1000 }] }, apiUsage: { input_tokens: 1 } } } });
    return;
  }
  if (msg.type === 'control_request' && msg.request?.subtype === 'interrupt') {
    out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id } });
    if (waitingInterrupt) { const done = waitingInterrupt; waitingInterrupt = null; done(); }
    return;
  }
  if (msg.type === 'control_response') { if (pendingPermission) { const go = pendingPermission; pendingPermission = null; go(msg.response.response); } return; }
  if (msg.type === 'user') turn(msg.message.content.map((c) => c.text).join(''));
});
rl.on('close', () => process.exit(0));

function init() {
  if (initDone) return;
  initDone = true;
  out({ type: 'system', subtype: 'init', session_id: sessionId, model: 'claude-sonnet-5-5', claude_code_version: '2.1.347', tools: ['Bash', 'Read'], mcp_servers: [{ name: 'cairn', status: 'connected' }, { name: 'broken', status: 'failed' }], capabilities: ['interrupt_receipt_v1'] });
}

function text(id, words, parent = null) {
  out({ type: 'stream_event', parent_tool_use_id: parent, session_id: sessionId, event: { type: 'message_start', message: { id, model: 'claude-sonnet-5-5', usage: { input_tokens: 50, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 10, cache_creation: { ephemeral_1h_input_tokens: 10, ephemeral_5m_input_tokens: 0 } } } } });
  for (const word of words) out({ type: 'stream_event', parent_tool_use_id: parent, session_id: sessionId, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: word } } });
  out({ type: 'stream_event', parent_tool_use_id: parent, session_id: sessionId, event: { type: 'message_delta', usage: { output_tokens: 3 * words.length } } });
  out({ type: 'assistant', parent_tool_use_id: parent, session_id: sessionId, message: { id, model: 'claude-sonnet-5-5', usage: { input_tokens: 50, output_tokens: 3 * words.length, cache_read_input_tokens: 0, cache_creation_input_tokens: 10, cache_creation: { ephemeral_1h_input_tokens: 10, ephemeral_5m_input_tokens: 0 } }, content: [{ type: 'text', text: words.join('') }] } });
}

function result(extra = {}) {
  out({ type: 'result', subtype: 'success', is_error: false, duration_ms: 1200, num_turns: 1, result: 'done', session_id: sessionId, total_cost_usd: 0.0123 * n, usage: { input_tokens: 100 * n, output_tokens: 20 * n, cache_read_input_tokens: 5, cache_creation_input_tokens: 7 }, ...extra });
}

async function turn(prompt) {
  n += 1;
  init();
  if (prompt.includes('crash')) { process.stderr.write('boom: something broke\n'); process.exit(3); }
  if (prompt.includes('fail')) { out({ type: 'result', subtype: 'success', is_error: true, result: 'Invalid API key · Please run /login', session_id: sessionId, total_cost_usd: 0, usage: {} }); return; }
  if (prompt.includes('permission')) {
    out({ type: 'assistant', parent_tool_use_id: null, session_id: sessionId, message: { id: `m${n}a`, content: [{ type: 'tool_use', id: `tu${n}`, name: 'Bash', input: { command: 'npm test', description: 'Run the tests' } }] } });
    out({ type: 'control_request', request_id: `perm${n}`, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'npm test' }, tool_use_id: `tu${n}`, permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test' }], behavior: 'allow', destination: 'session' }] } });
    const answer = await new Promise((resolve) => { pendingPermission = resolve; });
    out({ type: 'user', parent_tool_use_id: null, session_id: sessionId, message: { content: [{ type: 'tool_result', tool_use_id: `tu${n}`, content: answer.behavior === 'allow' ? 'All 3 tests passed' : 'denied', is_error: answer.behavior !== 'allow' }] } });
  }
  if (prompt.includes('web page')) {
    out({ type: 'control_request', request_id: `web${n}`, request: { subtype: 'can_use_tool', tool_name: 'WebFetch', input: { url: 'https://example.com' }, tool_use_id: `wf${n}` } });
    const answer = await new Promise((resolve) => { pendingPermission = resolve; });
    text(`m${n}w`, [`web=${answer.behavior}`]);
    result();
    return;
  }
  if (prompt.includes('agent')) {
    out({ type: 'assistant', parent_tool_use_id: null, session_id: sessionId, message: { id: `m${n}b`, content: [{ type: 'tool_use', id: `ag${n}`, name: 'Agent', input: { subagent_type: 'cairn:planner', description: 'Plan the change', prompt: 'Plan it' } }] } });
    out({ type: 'assistant', parent_tool_use_id: `ag${n}`, session_id: sessionId, message: { id: `m${n}c`, model: "claude-sonnet-5-5", usage: { input_tokens: 400, output_tokens: 30 }, content: [{ type: 'tool_use', id: `rd${n}`, name: 'Read', input: { file_path: '/repo/src/app.js' } }] } });
    out({ type: 'user', parent_tool_use_id: `ag${n}`, session_id: sessionId, message: { content: [{ type: 'tool_result', tool_use_id: `rd${n}`, content: [{ type: 'text', text: 'file body' }] }] } });
    out({ type: 'assistant', parent_tool_use_id: `ag${n}`, session_id: sessionId, message: { id: `m${n}d`, model: "claude-sonnet-5-5", usage: { input_tokens: 450, output_tokens: 60 }, content: [{ type: 'tool_use', id: `ed${n}`, name: 'Edit', input: { file_path: '/repo/src/app.js', old_string: 'a', new_string: 'b' } }] } });
    out({ type: 'user', parent_tool_use_id: `ag${n}`, session_id: sessionId, message: { content: [{ type: 'tool_result', tool_use_id: `ed${n}`, content: 'ok' }] } });
    out({ type: 'user', parent_tool_use_id: null, session_id: sessionId, message: { content: [{ type: 'tool_result', tool_use_id: `ag${n}`, content: 'Plan ready' }] } });
    out({ type: 'assistant', parent_tool_use_id: null, session_id: sessionId, message: { id: `m${n}e`, content: [{ type: 'tool_use', id: `td${n}`, name: 'TodoWrite', input: { todos: [{ content: 'Write the code', status: 'in_progress' }, { content: 'Test it', status: 'pending' }] } }] } });
  }
  if (prompt.includes('slow')) {
    text(`m${n}s`, ['Working', ' slowly']);
    await new Promise((resolve) => { waitingInterrupt = resolve; });
    result({ subtype: 'error_during_execution', is_error: true, result: '' });
    return;
  }
  if (prompt.includes('rules?')) { text(`m${n}r`, [JSON.stringify(flagSettings)]); result(); return; }
  if (prompt.includes('settings?')) { text(`m${n}q`, [`mode=${setMode}`, ` model=${setModelTo}`]); result(); return; }
  if (prompt.includes('/compact')) { out({ type: 'system', subtype: 'compact_boundary', session_id: sessionId, compact_metadata: { trigger: 'manual', pre_tokens: 90000, post_tokens: 6000 } }); result(); return; }
  // A change, a test run and the last words, for the proof of what the agent says (hub/ui/lib/proof.mjs).
  if (prompt.includes('tests green') || prompt.includes('tests red')) {
    const red = prompt.includes('tests red');
    const key = ['ghp', 'abcdefghijklmnopqrstuvwxyz0123456789AB'].join('_');
    out({ type: 'assistant', parent_tool_use_id: null, session_id: sessionId, message: { id: `m${n}p`, content: [{ type: 'tool_use', id: `pe${n}`, name: 'Edit', input: { file_path: '/repo/src/app.js', old_string: 'a', new_string: 'b' } }] } });
    out({ type: 'user', parent_tool_use_id: null, session_id: sessionId, message: { content: [{ type: 'tool_result', tool_use_id: `pe${n}`, content: 'ok' }] } });
    out({ type: 'assistant', parent_tool_use_id: null, session_id: sessionId, message: { id: `m${n}q`, content: [{ type: 'tool_use', id: `pt${n}`, name: 'Bash', input: { command: red ? `API_TOKEN=${key} npm test` : 'npm test', description: 'Run the tests' } }] } });
    out({ type: 'user', parent_tool_use_id: null, session_id: sessionId, message: { content: [{ type: 'tool_result', tool_use_id: `pt${n}`, content: red ? `Exit code 1\n${'x'.repeat(6000)}\n# pass 2\n# fail 1\n` : `${'.'.repeat(6000)}\n# pass 3\n# fail 0\n`, is_error: red }] } });
    text(`m${n}z`, ['Fixed the bug.', ' All tests pass.']);
    result();
    return;
  }
  if (prompt.includes('secret')) { text(`m${n}k`, ['token=ghp_', 'abcdefghijklmnopqrstuvwxyz0123456789AB']); result(); return; }
  text(`m${n}`, ['Hello', ' from', ' fake', ' Claude']);
  result();
}
