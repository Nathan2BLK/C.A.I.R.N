import { copilotAdapter } from '../../adapters/copilot/index.mjs';
import { kiroAdapter } from '../../adapters/kiro/index.mjs';
import { formatAudit, runAudit, writeLatestAudit } from '../../core/audit/audit.mjs';
import { cairnHome } from '../../core/install/state.mjs';
import { installPackNames } from '../../core/packs.mjs';

const BUDGET_ADAPTERS = [copilotAdapter, kiroAdapter];

function parse(args) {
  const options = { days: 30, json: false };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--json') options.json = true;
    else if (argument === '--days' || argument === '--home') {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error(`${argument} requires a value`);
      if (argument === '--home') options.home = value;
      else if (!/^\d+$/.test(value) || Number(value) < 1) throw new Error(`--days must be a positive integer: ${value}`);
      else options.days = Number(value);
    } else throw new Error(`Unknown audit option: ${argument}`);
  }
  return options;
}

// `adapters`, `roots`, `ledgerPath` and `now` are test seams.
export async function runAuditCommand(args, { adapters = BUDGET_ADAPTERS, roots, ledgerPath, now } = {}) {
  try {
    const options = parse(args);
    const home = cairnHome(options.home);
    const result = await runAudit({
      home, packs: installPackNames({ home }), adapters, days: options.days, now, ledgerPath,
      ...(roots ? { roots } : {}),
    });
    const file = writeLatestAudit(home, result);
    if (options.json) console.log(JSON.stringify({ ...result, file }, null, 2));
    else console.log(formatAudit(result, file));
    return 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}
