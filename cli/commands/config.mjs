import { existsSync } from 'node:fs';
import { configPath, getConfigValue, loadConfig, setConfigValue, updateConfig } from '../../core/config.mjs';

export async function runConfig(args = []) {
  let home;
  let json = false;
  const positional = [];
  try {
    for (let index = 0; index < args.length; index += 1) {
      const argument = args[index];
      if (argument === '--home') {
        home = args[++index];
        if (!home || home.startsWith('--')) throw new Error('--home requires a value');
      } else if (argument === '--json') {
        // list prints JSON already; with --json, get, path and set print JSON too (a script can parse every answer).
        json = true;
      } else if (argument.startsWith('--')) throw new Error(`Unknown config option: ${argument}`);
      else positional.push(argument);
    }
    const [action, key, rawValue, ...extra] = positional;
    if (extra.length > 0 || (action === 'set' && rawValue === undefined) ||
        (action === 'get' && key === undefined) ||
        !['get', 'set', 'list', 'path'].includes(action) ||
        (['list', 'path'].includes(action) && key !== undefined) ||
        (action === 'get' && rawValue !== undefined)) {
      throw new Error('Usage: cairn config <get|set|list|path> [key] [value] [--home <dir>]');
    }
    const options = { home };
    if (action === 'path') {
      process.stdout.write(json ? `${JSON.stringify({ path: configPath(options) }, null, 2)}\n` : `${configPath(options)}\n`);
    } else if (action === 'list') {
      process.stdout.write(`${JSON.stringify(loadConfig(options), null, 2)}\n`);
    } else if (action === 'get') {
      const value = getConfigValue(loadConfig(options), key);
      if (json) {
        process.stdout.write(`${JSON.stringify({ key, value: value ?? null }, null, 2)}\n`);
        return 0;
      }
      // Unset (null or missing) prints nothing, so `cd "$(cairn config get vault)"` never enters a folder named null.
      process.stdout.write(value === undefined || value === null ? '' : `${typeof value === 'string' ? value : JSON.stringify(value)}\n`);
    } else {
      const next = updateConfig((config) => setConfigValue(config, key, rawValue), options);
      if (json) process.stdout.write(`${JSON.stringify({ key, value: getConfigValue(next, key) ?? null }, null, 2)}\n`);
      if (key === 'vault' && next.vault) {
        if (next.vault !== rawValue && !json) process.stdout.write(`vault saved as ${next.vault}\n`);
        if (!existsSync(next.vault)) process.stderr.write(`Warning: ${next.vault} does not exist yet; Cairn finds the brain once it does (cairn init --vault "${next.vault}" creates one).\n`);
      }
    }
    return 0;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}
