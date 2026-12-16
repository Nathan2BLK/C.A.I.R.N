import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { markedBlocksIntact } from './blocks.mjs';
import { cairnHome, readJson, sha256 } from './state.mjs';
import { parseJson } from '../fs/json.mjs';

function checkEntry(entry) {
  if (!existsSync(entry.path)) return 'missing';
  const bytes = readFileSync(entry.path);
  if (entry.operation === 'mcp') {
    try {
      const config = parseJson(bytes.toString('utf8'));
      return ['servers', 'mcpServers'].some((key) => config?.[key]?.[entry.name]) ? 'ok' : 'missing';
    } catch {
      return 'missing';
    }
  }
  if (entry.operation === 'setting') {
    try {
      const config = parseJson(bytes.toString('utf8').replace(/^\uFEFF/, ''));
      if (!config || typeof config !== 'object' || !Object.hasOwn(config, entry.name)) return 'missing';
      return sha256(Buffer.from(JSON.stringify(config[entry.name]))) === entry.hash ? 'ok' : 'modified';
    } catch {
      return 'missing';
    }
  }
  if (entry.operation === 'file') return sha256(bytes) === entry.hash ? 'ok' : 'modified';
  return markedBlocksIntact(bytes.toString('utf8'), [entry]) ? 'ok' : 'modified';
}

/**
 * Compare what the install manifest recorded with what is on disk now.
 * Returns { files: [{ path, name, operation, status }], drifted } where status is ok | modified | missing.
 */
export function checkDrift({ home } = {}) {
  // An unreadable manifest has nothing to compare: no drift here; install rebuilds it, doctor reports it.
  let manifest = null;
  try { manifest = readJson(join(cairnHome(home), 'rendered', 'install', 'manifest.json'), null); } catch { manifest = null; }
  const entries = Array.isArray(manifest?.files) ? manifest.files : [];
  const files = entries.filter((entry) => entry?.path).map((entry) => {
    let status;
    try {
      status = checkEntry(entry);
    } catch {
      status = 'modified';
    }
    return { path: entry.path, name: entry.name, operation: entry.operation ?? 'block', status };
  });
  return { files, drifted: files.filter(({ status }) => status !== 'ok') };
}
