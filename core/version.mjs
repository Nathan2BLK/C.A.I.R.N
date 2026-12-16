import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseJson } from './fs/json.mjs';

// Test seam: CAIRN_TEST_VERSION makes Cairn report another version (for example the next major,
// 1.0.0) so the suite can prove that shipped packs, presets and the personal pack still load there
// (test/next-version.test.mjs). Only a well-formed version is honoured; anything else is ignored.
const FORCED = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export function currentVersion() {
  const forced = process.env.CAIRN_TEST_VERSION;
  if (typeof forced === 'string' && FORCED.test(forced)) return forced;
  const packagePath = fileURLToPath(new URL('../package.json', import.meta.url));
  return parseJson(readFileSync(packagePath, 'utf8')).version;
}
