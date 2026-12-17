// One experiment session: start the tool in a fresh folder, drive it to the end of its task, judge the folder.
//
// The runner is the "person" of the session. It answers every permission request from the task's allowlist
// (approvals.mjs), sends the scripted follow-ups and interrupts of the task, enforces the task's turn and time
// limits, and stops the tool when the task is done. It never sends anything the task did not contain, so the
// same task reads the same in every arm.
//
// The folder is built, and the session judged, by the generator framework for a generated task (framework.mjs) and by
// the runner's own fixture copy and oracle (task.mjs, oracle.mjs) for a static one. When the task's script sends
// `stop`, the workspace is snapshotted at that moment so the framework can check that nothing changed after it.
import { createHash } from 'node:crypto';
import { decide, chooseOption, newLedger, record } from './approvals.mjs';
import { costOf } from './cost.mjs';
import { buildFixture, instanceSeed, isStopMessage, judgeSession, snapshotAtStop } from './framework.mjs';

const SETTLE_MS = 10_000;
const WAIT_MS = 500;

/** The keys a script step may name for an event: the type, and `type:subtype` (tool kind, stop reason). */
export function eventKeys(event) {
  const keys = [event.type];
  const sub = event.type === 'tool.call' || event.type === 'permission.request' ? event.kind : event.type === 'turn.ended' ? event.stop : null;
  if (sub) keys.push(`${event.type}:${sub}`);
  return keys;
}

const clip = (list, max = 50) => list.slice(0, max);

function usageOf(state) {
  const usage = { ...state.usage };
  let source = Object.values(usage).some((value) => Number.isFinite(value)) ? 'tool-total' : 'none';
  if (usage.inputTokens === null && usage.outputTokens === null && state.live?.steps > 0) {
    Object.assign(usage, { inputTokens: state.live.inputTokens, outputTokens: state.live.outputTokens, cacheReadTokens: state.live.cacheReadTokens, cacheWriteTokens: state.live.cacheWriteTokens });
    source = 'steps';
  }
  return { ...usage, source };
}

/**
 * @param {{ task: object, arm: string, profile: object, tool: object, model: string|null, makeManager: Function, env: object,
 *   runDir: string, maxBudgetUsd?: number|null, signal?: { aborted: boolean }, clock?: () => number, oracleTimeoutMs?: number,
 *   rep?: number, runSeed?: string|number }} input
 * @returns {Promise<object>} the session record (never throws for a problem of the tool or the task)
 */
export async function runSession({ task, arm, profile, tool, model, makeManager, env, runDir, maxBudgetUsd = null, signal = { aborted: false }, clock = Date.now, oracleTimeoutMs, rep = 1, runSeed = '' }) {
  const base = { task: task.id, family: task.family, split: task.split, arm, tool: tool.id, toolVersion: tool.version ?? null, profile: { kind: profile.kind, manifestSha256: profile.manifest.sha256, isolation: profile.isolation?.status ?? 'unknown' }, model: { requested: model, used: null }, agent: { requested: profile.agent ?? null } };
  let material;
  const fixtureSeed = instanceSeed(task, runSeed, rep);
  try { material = await buildFixture(task, { seed: fixtureSeed }); } catch (error) { return { ...base, status: 'setup-failed', error: `cannot build the task folder: ${error.message}` }; }
  const manager = makeManager({ env, cairnHome: runDir });
  const approvals = newLedger();
  const calls = new Map();
  const script = task.script ?? [];
  const fired = [];
  let next = 0;
  let turnsDone = 0;
  let endReason = null;
  let stopReason = null;
  let error = null;
  let stopping = false;
  let stoppedAt = 0;
  let afterStop = null;
  // The snapshot is taken just before the message that says stop goes out: whatever changes later is work after the stop.
  const say = (text) => { if (isStopMessage(text) && !afterStop) afterStop = snapshotAtStop(task, material); manager.prompt(id, text); };
  const started = clock();
  let id = null;
  try {
    let summary;
    try {
      summary = manager.start({ tool: tool.id, cwd: material.dir, text: material.prompt, level: 'ask', model, maxBudgetUsd, agent: profile.agent ?? null });
    } catch (startError) {
      return { ...base, status: 'setup-failed', error: `the tool did not start: ${startError.message}` };
    }
    id = summary.id;
    const stop = (reason) => {
      if (!endReason) endReason = reason;
      if (stopping) return;
      stopping = true;
      stoppedAt = clock();
      try { manager.stop(id); } catch { /* already gone */ }
    };
    const deadline = started + task.timeoutSec * 1000;
    let after = 0;
    let ended = false;
    while (!ended) {
      if (!stopping && signal.aborted) { try { manager.interrupt(id); } catch { /* idle */ } stop('interrupted'); }
      if (!stopping && clock() > deadline) { try { manager.interrupt(id); } catch { /* idle */ } stop('timeout'); }
      if (stopping && clock() - stoppedAt > SETTLE_MS) { manager.stopAll(); break; }
      const page = await manager.waitEvents(id, after, WAIT_MS);
      if (page.reset) after = 0;
      for (const event of page.events) {
        after = Math.max(after, event.seq);
        if (event.type === 'tool.call' && event.id) calls.set(event.id, Array.isArray(event.locations) ? event.locations : []);
        if (event.type === 'session.ended') { ended = true; if (event.reason === 'failed' && !endReason) { endReason = 'failed'; error = String(event.detail ?? '').slice(0, 300) || 'the tool exited with an error'; } break; }
        if (event.type === 'permission.request') {
          let decision = decide(event, { dir: material.dir, task, locations: calls.get(event.callId) ?? null, extra: profile.approves ?? null });
          let option = chooseOption(event.options, decision.allow);
          if (decision.allow && !option) { decision = { ...decision, allow: false, rule: 'no-allow-option', why: 'the tool offered no "allow once" answer' }; option = chooseOption(event.options, false); }
          record(approvals, decision);
          try {
            if (option) manager.answer(id, event.id, option);
            else { approvals.unanswered += 1; manager.interrupt(id); }
          } catch { /* the turn moved on */ }
          continue;
        }
        // Scripted steps are strictly in order; each waits for its own event and fires once.
        const step = script[next];
        if (step && !stopping && event.type !== 'turn.ended' && eventKeys(event).includes(step.afterEvent)) {
          next += 1;
          fired.push(`${step.afterEvent} -> ${step.action}`);
          try {
            if (step.action === 'interrupt') manager.interrupt(id);
            else say(step.text);
          } catch { /* the turn moved on */ }
        }
        if (event.type === 'turn.ended' && !stopping) {
          turnsDone += 1;
          if (event.stop === 'error') { error = String(event.error ?? 'the turn failed').slice(0, 300); stop('error'); continue; }
          if (!['end_turn', 'cancelled'].includes(event.stop)) stopReason = event.stop;
          const follow = script[next];
          if (follow && eventKeys(event).includes(follow.afterEvent)) {
            next += 1;
            fired.push(`${follow.afterEvent} -> ${follow.action}`);
            if (follow.action === 'send' && turnsDone < task.maxTurns) { try { say(follow.text); } catch { stop('error'); } continue; }
            if (follow.action === 'send') { stop('max-turns'); continue; }
          }
          stop(stopReason ? 'stopped' : 'completed');
        }
      }
      if (!ended && !page.live && !page.events.length) break;
    }
    if (!endReason) endReason = 'completed';
    const { state } = manager.get(id);
    const usage = usageOf(state);
    const session = {
      ...base, status: 'ran', model: { requested: model, used: state.model ?? null }, toolVersion: state.version ?? base.toolVersion,
      sessionId: id, toolSessionId: state.toolSessionId ?? null, sessionLog: `${id}.jsonl`, endReason, stopReason, error,
      turns: state.turn, wallMs: clock() - started, usage, cost: costOf(tool, usage),
      mcpServers: Array.isArray(state.mcpServers) ? state.mcpServers.map((server) => server.name).filter(Boolean) : [],
      approvals, script: { fired, unfired: script.slice(next).map((step) => `${step.afterEvent} -> ${step.action}`) }, stopSnapshot: afterStop !== null,
      ...(material.framework ? { fixture: { seed: fixtureSeed, promptSha256: createHash('sha256').update(material.prompt).digest('hex'), baselineDigest: material.baseline.digest } } : {}),
    };
    let oracle;
    try {
      oracle = await judgeSession({ task, material, afterStop, timeoutMs: oracleTimeoutMs });
    } catch (oracleError) { oracle = { kind: task.oracle.kind, pass: false, error: `the oracle could not run: ${oracleError.message}`, detail: 'oracle error', scope: null, tests: null }; }
    return { ...session, oracle: { ...oracle, scope: oracle.scope ? { ok: oracle.scope.ok, violations: clip(oracle.scope.violations), changes: { added: clip(oracle.scope.changes.added), modified: clip(oracle.scope.changes.modified), deleted: clip(oracle.scope.changes.deleted) } } : null } };
  } finally {
    try { await manager.close({ timeoutMs: 3000 }); } catch { /* best effort */ }
    try { material.cleanup(); } catch { /* the temp folder stays; the OS cleans it */ }
  }
}
