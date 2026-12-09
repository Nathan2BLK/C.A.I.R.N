import { copilotAdapter } from '../../adapters/copilot/index.mjs';
import { kiroAdapter } from '../../adapters/kiro/index.mjs';
import { vscodeAdapter } from '../../adapters/vscode/index.mjs';
import { formatBudget, measureBudget } from '../../core/check/budget.mjs';
import { blocking, errors, runChecks } from '../../core/check/check.mjs';
import { cairnHome } from '../../core/install/state.mjs';
import { installPackNames } from '../../core/packs.mjs';

const INSTALL_ADAPTERS = [copilotAdapter, vscodeAdapter, kiroAdapter];

function parse(command, args, flags) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (flags.includes(argument)) options[argument.slice(2)] = true;
    else if (argument === '--home') {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error('--home requires a value');
      options.home = value;
    } else throw new Error(`Unknown ${command} option: ${argument}`);
  }
  return options;
}

function formatFindings(findings) {
  if (findings.length === 0) return 'No findings.';
  const lines = findings.map((item) => `${item.severity.padEnd(4)}  ${item.check.padEnd(11)}  ${item.rule}  ${item.file}  ${item.message}`);
  const problems = errors(findings).length;
  const warnings = blocking(findings).length - problems;
  return `${lines.join('\n')}\n${problems > 0 ? `${problems} error(s), ` : ''}${warnings} warning(s), ${findings.length - warnings - problems} info.`;
}

// `adapters` is a test seam; the CLI uses the install adapters.
export async function runBudget(args, { adapters = INSTALL_ADAPTERS } = {}) {
  try {
    const options = parse('budget', args, ['--json']);
    const home = cairnHome(options.home);
    const result = await measureBudget({ home, packs: installPackNames({ home }), adapters });
    if (options.json) console.log(JSON.stringify(result, null, 2));
    else console.log(`${formatBudget(result)}\n\n${formatFindings(result.findings)}`);
    return 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}

export async function runCheck(args, { adapters = INSTALL_ADAPTERS } = {}) {
  let options;
  let result;
  try {
    options = parse('check', args, ['--json', '--strict']);
    const home = cairnHome(options.home);
    result = await runChecks({ home, packs: installPackNames({ home }), adapters });
  } catch (error) {
    console.error(error.message);
    return 1;
  }
  const strict = Boolean(options.strict);
  const failed = (strict && blocking(result.findings).length > 0) || errors(result.findings).length > 0;
  if (options.json) {
    console.log(JSON.stringify({ strict, ok: !failed, count: result.findings.length, ...result }, null, 2));
  } else {
    console.log([
      `Definition lint: ${result.lint.count} finding(s).`,
      formatBudget(result.budget),
      `Determinism: ${result.determinism.files.length} rendered files compared, ${result.determinism.differing.length} differ.`,
      '',
      formatFindings(result.findings),
    ].join('\n'));
  }
  return failed ? 1 : 0;
}
