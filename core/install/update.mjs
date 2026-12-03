import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readJson } from './state.mjs';

function currentVersion() {
  const packagePath = fileURLToPath(new URL('../../package.json', import.meta.url));
  return JSON.parse(readFileSync(packagePath, 'utf8')).version;
}

function compare(left, right) {
  const values = (version) => version.split(/[.+-]/).slice(0, 3).map(Number);
  const a = values(left);
  const b = values(right);
  for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index] - b[index];
  return 0;
}

export function checkUpdate({ manifest, env = process.env } = {}) {
  const source = manifest ?? env.CAIRN_UPDATE_MANIFEST;
  const current = currentVersion();
  if (!source) return { current, available: null, update: false, checked: false, offline: true };
  const data = readJson(source);
  if (!data || typeof data.version !== 'string') throw new Error('Update manifest must contain a version string');
  return {
    current,
    available: data.version,
    update: compare(data.version, current) > 0,
    type: data.version.split('.')[0] === current.split('.')[0] ? 'minor-or-patch' : 'major',
    hashPinned: typeof data.sha256 === 'string' && data.sha256.length === 64,
    evalPassed: data.evalPassed === true,
    checked: true,
    offline: true,
    source,
  };
}
