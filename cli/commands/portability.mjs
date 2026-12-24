import { cairnHome } from '../../core/install/state.mjs';
import { readIgnoredTools } from '../../core/tools/ignored.mjs';
import { CHECKS, CHECK_TIMEOUT_SECONDS, checkTool } from '../../core/portability/check.mjs';
import { PORTABLE_TOOLS, TOOL_TITLE } from '../../core/portability/promises.mjs';
import { formatCheck, formatReport, isBroken, portabilityReport, programOf, saveCheck } from '../../core/portability/report.mjs';

function parse(args) {
  const options = { json: false, all: false, check: false, tool: undefined, timeout: CHECK_TIMEOUT_SECONDS };
  const rest = [...args];
  if (rest[0] === 'check') { options.check = true; rest.shift(); }
  while (rest.length) {
    const argument = rest.shift();
    if (argument === '--json') options.json = true;
    else if (argument === '--all' && !options.check) options.all = true;
    else if (argument === '--timeout' && options.check) {
      options.timeout = Number(rest.shift());
      if (!Number.isInteger(options.timeout) || options.timeout < 10 || options.timeout > 600) throw new Error('--timeout takes whole seconds, 10 to 600');
    } else if (argument === '--home') {
      options.home = rest.shift();
      if (!options.home || options.home.startsWith('--')) throw new Error('--home requires a value');
    } else if (!argument.startsWith('--') && options.tool === undefined) {
      if (!PORTABLE_TOOLS.includes(argument)) throw new Error(`Unknown tool: ${argument} (one of ${PORTABLE_TOOLS.join(', ')})`);
      options.tool = argument;
    } else throw new Error(`Unknown portability option: ${argument}`);
  }
  return options;
}

// `cairn portability`: exit 0. `cairn portability check`: exit 1 when a tool keeps less than it documents or the
// check failed; a tool that is not installed or cannot be checked is said, and does not fail.
export async function runPortability(args, { env = process.env, platform = process.platform, check = checkTool, programs = programOf } = {}) {
  try {
    const options = parse(args);
    if (!options.check) {
      const report = portabilityReport({ home: options.home, tool: options.tool, env, platform });
      console.log(options.json ? JSON.stringify(report, null, 2) : formatReport(report, { all: options.all }));
      return 0;
    }
    const home = cairnHome(options.home, env);
    const results = [];
    // A tool the person told Cairn to leave alone is never started, even by name.
    const leftAlone = readIgnoredTools({ home, env });
    if (leftAlone.includes(options.tool)) throw new Error(`${TOOL_TITLE[options.tool]} is on your list of tools to leave alone (ignoredTools), so it was not started. To change that: Setup › Your tools, or \`cairn config set ignoredTools\`.`);
    for (const tool of options.tool ? [options.tool] : Object.keys(CHECKS).filter((id) => !leftAlone.includes(id))) {
      // Read before the run: a tool that updates itself while it is checked must not look unchanged afterwards.
      const program = programs(tool, { env, platform });
      const result = await check({ tool, env, platform, timeoutSeconds: options.timeout });
      const previous = saveCheck(home, result, program);
      results.push({ ...result, broken: isBroken(result) });
      if (!options.json) console.log(`${results.length > 1 ? '\n' : ''}${formatCheck(result, { previous })}`);
    }
    if (options.json) console.log(JSON.stringify({ schema: 'cairn.portability-check/1', results }, null, 2));
    return results.some(({ status, broken }) => broken || status === 'failed') ? 1 : 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}
