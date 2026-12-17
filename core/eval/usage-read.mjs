// What an experiment session cost, read from the tool's OWN session folder inside the isolated profile.
//
// Copilot CLI writes every model call of a session to `<COPILOT_HOME>/session-state/<id>/events.jsonl`: one
// `session.usage_record` per call (exact `copilotUsage.totalNanoAiu` and token counts), a `session.usage_checkpoint`
// and, when the session is closed, a `session.shutdown` with the session's own totals (`accountingSnapshot`).
// The runner reads that file for ITS session after the session ended. It never reads the owner's `~/.copilot`,
// the usage ledger or `session-store.db`, writes nothing there, and keeps the unit it finds (nano_aiu): it is
// not converted into another unit or added to one. When the file or the numbers are not there, it says exactly
// what is missing and the cost stays `unreported`.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseJson } from '../fs/json.mjs';

export const NANO_AIU_SOURCE = 'isolated-session-state';

const finite = (value) => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Number(value) : null);

/**
 * @param {{ toolDir: string, toolSessionId: string|null }} input `toolDir` is the isolated COPILOT_HOME
 * @returns {{ ok: true, unit: 'nano_aiu', value: number, source: string, from: string, calls: number, tokens: object, notes: string[] }|{ ok: false, reason: string }}
 */
export function readCopilotSessionUsage({ toolDir, toolSessionId }) {
  if (typeof toolSessionId !== 'string' || !/^[\w-]+$/.test(toolSessionId)) return { ok: false, reason: 'the tool did not report its session id, so its session-state folder cannot be found' };
  const from = `session-state/${toolSessionId}/events.jsonl`;
  const file = join(toolDir, 'session-state', toolSessionId, 'events.jsonl');
  if (!existsSync(file)) return { ok: false, reason: `no ${from} in the isolated profile` };
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (error) { return { ok: false, reason: `${from} cannot be read: ${error.code ?? error.message}` }; }
  const records = [];
  let shutdown = null;
  let checkpoint = null;
  let malformed = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let event;
    try { event = parseJson(line); } catch { malformed += 1; continue; }
    if (event?.type === 'session.usage_record') records.push(event.data?.usage ?? {});
    else if (event?.type === 'session.shutdown' && finite(event.data?.accountingSnapshot?.totalNanoAiu) !== null) shutdown = event.data.accountingSnapshot;
    else if (event?.type === 'session.usage_checkpoint' && finite(event.data?.totalNanoAiu) !== null) checkpoint = event.data;
  }
  const statuses = [...records.map((usage) => usage.aiCreditsStatus), shutdown?.aiCreditsStatus].filter((status) => status !== undefined && status !== null);
  const incomplete = statuses.find((status) => status !== 'complete');
  if (incomplete) return { ok: false, reason: `${from} says the accounting is "${incomplete}", not complete` };
  const priced = records.map((usage) => finite(usage.copilotUsage?.totalNanoAiu));
  const sum = priced.every((value) => value !== null) && priced.length ? priced.reduce((total, value) => total + value, 0) : null;
  const notes = [];
  if (malformed) notes.push(`${malformed} unreadable line(s) in ${from} were skipped`);
  let value;
  let source;
  if (shutdown) {
    value = finite(shutdown.totalNanoAiu);
    source = 'session.shutdown';
    if (sum !== null && sum !== value) notes.push(`the session's own total (${value} nano_aiu) differs from the sum of its ${records.length} usage record(s) (${sum}); the session's own total is reported`);
  } else if (sum !== null) {
    value = sum;
    source = 'session.usage_record';
    notes.push('no session.shutdown event: the total is the sum of the usage records written so far');
  } else if (checkpoint) {
    value = finite(checkpoint.totalNanoAiu);
    source = 'session.usage_checkpoint';
    notes.push('no session.shutdown event and no priced usage record: the total is the last checkpoint');
  } else return { ok: false, reason: `${from} holds no session.usage_record, session.usage_checkpoint or session.shutdown event with totalNanoAiu` };
  const add = (key) => records.reduce((total, usage) => total + (finite(usage[key]) ?? 0), 0);
  const metrics = Object.values(shutdown?.modelMetrics ?? {}).map((entry) => entry?.usage ?? {});
  const addMetric = (key) => metrics.reduce((total, usage) => total + (finite(usage[key]) ?? 0), 0);
  const tokens = records.length
    ? { input: add('inputTokens'), output: add('outputTokens'), cacheRead: add('cacheReadTokens'), cacheWrite: add('cacheWriteTokens') }
    : { input: addMetric('inputTokens'), output: addMetric('outputTokens'), cacheRead: addMetric('cacheReadTokens'), cacheWrite: addMetric('cacheWriteTokens') };
  return { ok: true, unit: 'nano_aiu', value, source, from, calls: records.length, tokens: { ...tokens, note: 'input includes the cache tokens, as the tool counts it' }, notes };
}
