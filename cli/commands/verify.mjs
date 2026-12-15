import { formatLive, verifyLive } from '../../core/verify/live.mjs';
import { VERIFY_TOOLS, formatVerify, verifyInstall } from '../../core/verify/verify.mjs';

function parse(args) {
  const options = { json: false };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--json') options.json = true;
    else if (argument === '--live') options.live = true;
    else if (argument === '--yes') options.yes = true;
    else if (argument === '--timeout') {
      const value = Number(args[++index]);
      if (!Number.isInteger(value) || value < 10 || value > 1800) throw new Error('--timeout takes whole seconds, 10 to 1800');
      options.timeout = value;
    }
    else if (argument === '--home') {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error('--home requires a value');
      options.home = value;
    } else if (!argument.startsWith('--') && options.tool === undefined) {
      if (!VERIFY_TOOLS.includes(argument)) throw new Error(`Unknown tool: ${argument} (one of ${VERIFY_TOOLS.join(', ')})`);
      options.tool = argument;
    } else throw new Error(`Unknown verify option: ${argument}`);
  }
  if (!options.live && (options.yes || options.timeout !== undefined)) throw new Error('--yes and --timeout go with --live');
  if (options.live && options.tool === undefined) throw new Error('--live needs a tool: cairn verify --live claude-code [--yes]');
  return options;
}

// Exit 1 when a check fails (warnings alone exit 0), 1 too on a usage error.
// `--live`: 0 pass, 1 fail or not supported, 2 when --yes is missing (or in CI). `live` holds test seams.
export async function runVerify(args, { env, platform, live } = {}) {
  try {
    const options = parse(args);
    if (options.live) {
      const result = verifyLive({ tool: options.tool, home: options.home, yes: options.yes, timeoutSeconds: options.timeout, ...(env ? { env } : {}), ...(platform ? { platform } : {}), ...live });
      if (options.json) console.log(JSON.stringify({ schema: 'cairn.verify-live/1', ...result }, null, 2));
      else console.log(formatLive(result));
      return result.exitCode;
    }
    const result = verifyInstall({ home: options.home, tool: options.tool, env, platform });
    if (options.json) console.log(JSON.stringify({ schema: 'cairn.verify/1', ...result }, null, 2));
    else console.log(formatVerify(result));
    return result.ok ? 0 : 1;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}
