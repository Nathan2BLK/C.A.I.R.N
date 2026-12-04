import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function currentVersion() {
  const packagePath = fileURLToPath(new URL('../package.json', import.meta.url));
  return JSON.parse(readFileSync(packagePath, 'utf8')).version;
}
