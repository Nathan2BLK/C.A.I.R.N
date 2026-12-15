import { configPath, getConfigValue, loadConfig, setConfigValue, updateConfig } from '../../core/config.mjs';

export async function runConfig(args = []) {
  let home;
  const positional = [];
  try {
    for (let index = 0; index < args.length; index += 1) {
      const argument = args[index];
      if (argument === '--home') {
        home = args[++index];
        if (!home || home.startsWith('--')) throw new Error('--home requires a value');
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
      process.stdout.write(`${configPath(options)}\n`);
    } else if (action === 'list') {
      process.stdout.write(`${JSON.stringify(loadConfig(options), null, 2)}\n`);
    } else if (action === 'get') {
      const value = getConfigValue(loadConfig(options), key);
      process.stdout.write(value === undefined ? '' : `${typeof value === 'string' ? value : JSON.stringify(value)}\n`);
    } else {
      updateConfig((config) => setConfigValue(config, key, rawValue), options);
    }
    return 0;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}
