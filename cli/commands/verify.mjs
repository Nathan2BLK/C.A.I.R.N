import { VERIFY_TOOLS, formatVerify, verifyInstall } from '../../core/verify/verify.mjs';

function parse(args) {
  const options = { json: false };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--json') options.json = true;
    else if (argument === '--home') {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error('--home requires a value');
      options.home = value;
    } else if (!argument.startsWith('--') && options.tool === undefined) {
      if (!VERIFY_TOOLS.includes(argument)) throw new Error(`Unknown tool: ${argument} (one of ${VERIFY_TOOLS.join(', ')})`);
      options.tool = argument;
    } else throw new Error(`Unknown verify option: ${argument}`);
  }
  return options;
}

// Exit 1 when a check fails (warnings alone exit 0), 1 too on a usage error.
export async function runVerify(args, { env, platform } = {}) {
  try {
    const options = parse(args);
    const result = verifyInstall({ home: options.home, tool: options.tool, env, platform });
    if (options.json) console.log(JSON.stringify(result, null, 2));
    else console.log(formatVerify(result));
    return result.ok ? 0 : 1;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}
