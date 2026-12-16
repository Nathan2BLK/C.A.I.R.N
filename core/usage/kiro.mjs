import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parseJson } from '../fs/json.mjs';

function number(value) {
  return Number.isFinite(Number(value)) ? Number(value) : 0;
}

// IDE sessions: <root>/<workspace>/<session>/messages.jsonl; Kiro CLI sessions: <root>/cli/*.json.
export function sessionFiles(root) {
  if (!existsSync(root)) return [];
  const files = [];
  function visit(directory, depth) {
    if (depth > 3) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path, depth + 1);
      else if (entry.name === 'messages.jsonl') files.push(path);
      else if (directory.endsWith('cli') && entry.name.endsWith('.json')) {
        files.push(path);
      }
    }
  }
  visit(root, 0);
  return files;
}

function modelFromSession(messagePath) {
  const sessionPath = join(dirname(messagePath), 'session.json');
  if (!existsSync(sessionPath)) return 'unknown';
  try {
    return parseJson(readFileSync(sessionPath, 'utf8')).modelId ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

function summaries(value) {
  if (!value || typeof value !== 'object') return [];
  if (Array.isArray(value.promptTurnSummaries)) {
    return value.promptTurnSummaries.map((turn) =>
      turn.usage && typeof turn.usage === 'object'
        ? { ...turn.usage, unit: turn.unit ?? 'credit' }
        : turn
    );
  }
  if (Array.isArray(value.metering_usage)) return [value];
  if (Array.isArray(value.meteringUsage)) return [value];
  return [value];
}

function creditValue(usage) {
  const metering = usage.metering_usage ?? usage.meteringUsage;
  if (Array.isArray(metering)) {
    return metering.reduce((total, item) => total
      + number(item.value ?? item.amount ?? item.credits), 0);
  }
  return number(usage.credits ?? usage.credit ?? usage.cost ?? usage.value
    ?? (typeof usage.usage === 'number' ? usage.usage : undefined));
}

function hasUsage(value) {
  return value && typeof value === 'object' && [
    'input_token_count',
    'output_token_count',
    'inputTokens',
    'outputTokens',
    'metering_usage',
    'meteringUsage',
    'credits',
    'credit',
    'cost',
    'value',
    'promptTurnSummaries',
  ].some((field) => value[field] !== undefined && value[field] !== null);
}

function ideRows(path, since) {
  const sessionId = basename(join(path, '..'));
  const model = modelFromSession(path);
  const rows = [];
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    let event;
    try {
      event = parseJson(line);
    } catch {
      continue;
    }
    if (!event || typeof event !== 'object') continue;
    const payload = event.payload ?? {};
    if ((payload.type ?? event.type) !== 'usage_summary') continue;
    const ts = event.timestamp ?? event.ts;
    if (!ts || !Number.isFinite(new Date(ts).getTime()) || new Date(ts) < since) continue;
    const source = payload.value ?? payload.usage ?? event.usage_summary ?? payload;
    if (!hasUsage(source)) continue;
    for (const usage of summaries(source)) {
      rows.push({
        tool: 'kiro',
        session_id: sessionId,
        ts,
        model,
        input_tokens: number(usage.input_token_count ?? usage.inputTokens),
        output_tokens: number(usage.output_token_count ?? usage.outputTokens),
        cached: 0,
        cost_native: creditValue(usage),
        unit: usage.unit ?? 'credit',
      });
    }
  }
  return rows;
}

function cliRows(path, since) {
  let session;
  try {
    session = parseJson(readFileSync(path, 'utf8'));
  } catch {
    return [];
  }
  const state = session.session_state ?? session;
  const turns = state.conversation_metadata?.user_turn_metadatas ?? [];
  const model = state.model_info?.model_id ?? session.modelId ?? 'unknown';
  const rows = [];
  for (const turn of turns) {
    const ts = turn.end_timestamp ?? turn.timestamp ?? state.updated_at;
    if (!ts || !Number.isFinite(new Date(ts).getTime()) || new Date(ts) < since) continue;
    rows.push({
      tool: 'kiro',
      session_id: state.id ?? session.id ?? basename(path, '.json'),
      ts,
      model,
      input_tokens: number(turn.input_token_count),
      output_tokens: number(turn.output_token_count),
      cached: 0,
      cost_native: creditValue(turn),
      unit: 'credit',
    });
  }
  return rows;
}

export function collectKiro({ root, since }) {
  return sessionFiles(root).flatMap((path) =>
    basename(path) === 'messages.jsonl' ? ideRows(path, since) : cliRows(path, since)
  );
}
