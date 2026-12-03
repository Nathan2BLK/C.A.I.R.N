import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function usageKey(row) {
  return [row.tool, row.session_id, row.ts, row.model].join('\u0000');
}

export function readLedger(path) {
  if (!existsSync(path)) return [];
  const rows = [];
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    try {
      const row = JSON.parse(line);
      if (
        typeof row.tool === 'string'
        && typeof row.session_id === 'string'
        && typeof row.ts === 'string'
        && Number.isFinite(new Date(row.ts).getTime())
        && typeof row.model === 'string'
        && typeof row.unit === 'string'
      ) rows.push(row);
    } catch {
      // A partial final write must not prevent the remaining ledger from being read.
    }
  }
  return rows;
}

export function appendLedger(path, incoming) {
  const existing = readLedger(path);
  const seen = new Set(existing.map(usageKey));
  const added = [];
  for (const row of incoming) {
    const key = usageKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    added.push(row);
  }
  if (added.length > 0) {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${added.map((row) => JSON.stringify(row)).join('\n')}\n`);
  }
  return { added, total: existing.length + added.length };
}

export function aggregateUsage(rows, by) {
  const groups = new Map();
  for (const row of rows) {
    const key = by === 'day' ? row.ts.slice(0, 10) : row[by];
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        rows: 0,
        input_tokens: 0,
        output_tokens: 0,
        cached: 0,
        cost: {},
      });
    }
    const group = groups.get(key);
    group.rows += 1;
    group.input_tokens += Number(row.input_tokens) || 0;
    group.output_tokens += Number(row.output_tokens) || 0;
    group.cached += Number(row.cached) || 0;
    group.cost[row.unit] = (group.cost[row.unit] ?? 0) + (Number(row.cost_native) || 0);
  }
  return [...groups.values()].sort((left, right) => left.key.localeCompare(right.key));
}
