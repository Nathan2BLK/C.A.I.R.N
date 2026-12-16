// The choices each tool offered the last time a session ran (models, effort, speed, modes), kept so a new
// session can show them before it starts: an ACP agent only lists them once a session exists.
// ~/.cairn/workspace/tool-options.json: { schema, tools: { <tool id>: { at, options: [...] } } }. No values of the
// person's sessions are kept: `value` is the tool's own default as last seen.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseJson } from '../fs/json.mjs';
import { normalizeOptions } from '../../hub/ui/lib/workspace-events.mjs';

const fileOf = (cairnHome) => join(cairnHome, 'workspace', 'tool-options.json');

export function readToolOptions(cairnHome) {
  try {
    const value = parseJson(readFileSync(fileOf(cairnHome), 'utf8'));
    const out = {};
    for (const [tool, row] of Object.entries(value?.tools ?? {})) {
      const options = normalizeOptions(row?.options);
      if (options.length) out[tool] = { at: typeof row.at === 'string' ? row.at : null, options };
    }
    return out;
  } catch { return {}; }
}

/** Keep what `tool` offers. Writes only when the list of choices changed. */
export function rememberToolOptions(cairnHome, tool, options, { now = () => new Date() } = {}) {
  const list = normalizeOptions(options);
  if (!tool || !list.length) return false;
  const all = readToolOptions(cairnHome);
  const shape = (rows) => JSON.stringify(rows.map((o) => [o.id, o.name, o.category, o.live, o.choices]));
  if (all[tool] && shape(all[tool].options) === shape(list)) return false;
  all[tool] = { at: now().toISOString(), options: list };
  const file = fileOf(cairnHome);
  mkdirSync(join(cairnHome, 'workspace'), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ schema: 'cairn.workspace.options/1', tools: all }, null, 1)}\n`);
  renameSync(tmp, file);
  return true;
}
