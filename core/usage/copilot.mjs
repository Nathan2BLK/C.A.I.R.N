import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseJson } from '../fs/json.mjs';

function number(value) {
  return Number.isFinite(Number(value)) ? Number(value) : 0;
}

function validDate(value) {
  return typeof value === 'string' && Number.isFinite(new Date(value).getTime());
}

function normalized(ts, model, sessionId, usage = {}, costNative = 0, unit = 'nano_aiu') {
  return {
    tool: 'copilot',
    session_id: sessionId,
    ts,
    model: model ?? 'unknown',
    input_tokens: number(usage.inputTokens ?? usage.input_tokens),
    output_tokens: number(usage.outputTokens ?? usage.output_tokens),
    cached: number(usage.cacheReadTokens ?? usage.cache_read)
      + number(usage.cacheWriteTokens ?? usage.cache_write),
    cost_native: number(costNative),
    unit,
  };
}

function parseLines(path) {
  const events = [];
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    try {
      const event = parseJson(line);
      if (event && typeof event === 'object') events.push(event);
    } catch {
      // Local agent logs are append-only. Ignore incomplete or malformed lines.
    }
  }
  return events;
}

function checkpointRows(sessionId, events) {
  let previous = 0;
  const rows = [];
  for (const event of events) {
    if (event.type !== 'session.usage_checkpoint') continue;
    const total = number(event.data?.totalNanoAiu);
    const delta = Math.max(0, total - previous);
    previous = total;
    if (delta === 0) continue;
    const models = event.data?.modelCacheState ?? [];
    rows.push(normalized(
      event.timestamp,
      models.at(-1)?.modelId ?? models[0]?.modelId ?? 'unknown',
      sessionId,
      {},
      delta,
    ));
  }
  return rows;
}

export function collectCopilot({ root, since }) {
  if (!existsSync(root)) return [];
  const rows = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(root, entry.name, 'events.jsonl');
    if (!existsSync(path)) continue;
    const events = parseLines(path);
    const records = events.filter((event) => event.type === 'session.usage_record');
    if (records.length > 0) {
      for (const event of records) {
        if (!validDate(event.timestamp) || new Date(event.timestamp) < since) continue;
        const usage = event.data?.usage ?? {};
        rows.push(normalized(
          event.timestamp,
          usage.model ?? usage.modelId,
          entry.name,
          usage,
          usage.copilotUsage?.totalNanoAiu ?? usage.totalNanoAiu ?? usage.cost,
          usage.copilotUsage?.totalNanoAiu !== undefined || usage.totalNanoAiu !== undefined
            ? 'nano_aiu'
            : 'premium_request',
        ));
      }
    } else {
      rows.push(...checkpointRows(entry.name, events)
        .filter((row) => validDate(row.ts) && new Date(row.ts) >= since));
    }
  }
  return rows;
}
