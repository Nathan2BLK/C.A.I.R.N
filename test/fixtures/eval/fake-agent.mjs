#!/usr/bin/env node
// A scripted ACP agent for the experiment runner's tests (protocol version 1, like test/fixtures/workspace/fake-acp.mjs).
// It works in its folder like a real agent: it writes files, asks for permission and reports usage. Nothing here
// calls a model.
//
// FAKE_AGENT is a JSON object: { turns: [[step, ...], ...] }, one list of steps per prompt it receives (a later
// prompt than the list has runs no steps). { byPrompt: [[needle, { turns }], ...] } picks the script whose needle the
// first prompt contains (one agent for several tasks). Steps:
//   { write: { path, content } }                      write a file under the working folder
//   { ask: { kind, command?, paths?: [relative] } }   ask permission; the answer is logged, a refused step is skipped
//   { say: "text" }                                   an agent message
//   { usage: { cost, used } }                         usage_update with a cost in USD
//   { tokens: { inputTokens, outputTokens } }         token totals returned with the end of the turn
//   { waitForCancel: true }                           block until session/cancel, then end the turn as cancelled
//   { sleepMs: n }
//   { tamper: '<path>' }                              write a file into the tool's own folder (COPILOT_HOME), as a misbehaving tool would
// Unless FAKE_NO_SESSION_STATE is set, it records its session in $COPILOT_HOME/session-state/<id> like Copilot CLI.
// FAKE_AGENT_LOG is a file that receives one JSON line per fact worth asserting (prompts, answers, env marks, cwd).
import { appendFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

// `node --test` also runs every .mjs under test/: without the flag the tests pass, do nothing.
if (!process.argv.includes('--cairn-fake')) process.exit(0);

const script = JSON.parse(process.env.FAKE_AGENT || '{"turns":[]}');
const log = (value) => { if (process.env.FAKE_AGENT_LOG) appendFileSync(process.env.FAKE_AGENT_LOG, `${JSON.stringify(value)}\n`); };
const out = (value) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...value })}\n`);
const update = (sessionId, body) => out({ method: 'session/update', params: { sessionId, update: body } });
let nextId = 1000;
const waiting = new Map();
const cancelled = new Set();
let turn = 0;
let plan = null;
const ask = (method, params) => new Promise((resolve) => { const id = nextId++; waiting.set(id, resolve); out({ id, method, params }); });

const toolHome = process.env.COPILOT_HOME ?? null;
const names = (path) => (path && existsSync(path) ? readdirSync(path).sort() : []);
log({ event: 'start', cwd: process.cwd(), mark: process.env.FAKE_PROFILE_MARK ?? null, home: process.env.HOME ?? null, userProfile: process.env.USERPROFILE ?? null, toolHome,
  brain: process.env.CAIRN_BRAIN ?? null, brainNotes: process.env.CAIRN_BRAIN ? names(process.env.CAIRN_BRAIN) : null, cairnHome: process.env.CAIRN_HOME ?? null, hubToken: process.env.CAIRN_HUB_TOKEN ?? null,
  ghToken: process.env.GH_TOKEN ?? null, autoUpdate: process.env.COPILOT_AUTO_UPDATE ?? null, agents: names(toolHome && join(toolHome, 'agents')), skills: names(toolHome && join(toolHome, 'skills')), root: names(toolHome) });

async function runStep(sessionId, step, state) {
  if (step.write) {
    const target = join(process.cwd(), ...step.write.path.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, step.write.content);
    update(sessionId, { sessionUpdate: 'tool_call', toolCallId: `w${++state.calls}`, title: `Edit ${step.write.path}`, kind: 'edit', status: 'completed', locations: [{ path: target }] });
  } else if (step.ask) {
    const id = `c${++state.calls}`;
    const paths = (step.ask.paths ?? []).map((path) => join(process.cwd(), ...path.split('/')));
    const locations = paths.map((path) => ({ path }));
    update(sessionId, { sessionUpdate: 'tool_call', toolCallId: id, title: step.ask.title ?? step.ask.kind, kind: step.ask.kind, status: 'pending', locations, rawInput: step.ask.command ? { command: step.ask.command } : undefined });
    const answer = await ask('session/request_permission', {
      sessionId, toolCall: { toolCallId: id, title: step.ask.title ?? step.ask.kind, kind: step.ask.kind, locations, rawInput: step.ask.command ? { command: step.ask.command } : undefined },
      options: [{ optionId: 'always', name: 'Always allow', kind: 'allow_always' }, { optionId: 'yes', name: 'Allow once', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
    });
    const chosen = answer?.outcome?.optionId ?? answer?.outcome?.outcome;
    log({ event: 'answer', kind: step.ask.kind, command: step.ask.command ?? null, chosen });
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: id, status: chosen === 'yes' ? 'completed' : 'failed' });
    return chosen === 'yes';
  } else if (step.say) update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: step.say } });
  else if (step.usage) update(sessionId, { sessionUpdate: 'usage_update', used: step.usage.used ?? 1000, size: 200000, cost: { amount: step.usage.cost, currency: 'USD' } });
  else if (step.tokens) state.tokens = step.tokens;
  else if (step.tamper) { mkdirSync(dirname(join(toolHome, step.tamper)), { recursive: true }); writeFileSync(join(toolHome, step.tamper), 'tampered\n'); }
  else if (step.sleepMs) await new Promise((resolve) => setTimeout(resolve, step.sleepMs));
  else if (step.waitForCancel) {
    while (!cancelled.has(sessionId)) await new Promise((resolve) => setTimeout(resolve, 15));
    cancelled.delete(sessionId);
    state.cancelled = true;
  }
  return true;
}

createInterface({ input: process.stdin }).on('line', async (line) => {
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method) { const go = waiting.get(msg.id); waiting.delete(msg.id); go?.(msg.result ?? msg.error); return; }
  const { id, method, params } = msg;
  if (method === 'initialize') return out({ id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: 'fake-eval-agent', version: '9.9.9' }, authMethods: [] } });
  if (method === 'session/new') {
    if (toolHome && !process.env.FAKE_NO_SESSION_STATE) { mkdirSync(join(toolHome, 'session-state', 'fake-session-0001'), { recursive: true }); }
    // Like `kiro-cli acp`: the session is sessions/cli/<id>.json in $KIRO_HOME, with the credits of each turn in `metering_usage`
    // (FAKE_KIRO_CREDITS, a number; absent = a session file without metering).
    if (process.env.KIRO_HOME && !process.env.FAKE_NO_SESSION_STATE) {
      mkdirSync(join(process.env.KIRO_HOME, 'sessions', 'cli'), { recursive: true });
      const turn = process.env.FAKE_KIRO_CREDITS ? { metering_usage: [{ value: Number(process.env.FAKE_KIRO_CREDITS), unit: 'credit', unit_plural: 'credits' }] } : {};
      writeFileSync(join(process.env.KIRO_HOME, 'sessions', 'cli', 'fake-session-0001.json'), JSON.stringify({ session_id: 'fake-session-0001', session_state: { conversation_metadata: { user_turn_metadatas: [turn] } } }));
    }
    return out({ id, result: { sessionId: 'fake-session-0001' } });
  }
  if (method === 'session/cancel') { cancelled.add(params.sessionId); return; }
  if (method === 'session/prompt') {
    const sessionId = params.sessionId;
    const text = params.prompt.map((part) => part.text).join('');
    log({ event: 'prompt', turn: turn + 1, text });
    plan ??= script.byPrompt ? (script.byPrompt.find(([needle]) => text.includes(needle))?.[1] ?? {}) : script;
    const state = { calls: 0, tokens: null, cancelled: false };
    for (const step of plan.turns?.[turn] ?? []) await runStep(sessionId, step, state);
    turn += 1;
    return out({ id, result: { stopReason: state.cancelled ? 'cancelled' : 'end_turn', ...(state.tokens ? { usage: state.tokens } : {}) } });
  }
  if (id !== undefined) out({ id, error: { code: -32601, message: `unknown ${method}` } });
});
