import { copilotAdapter } from '../../adapters/copilot/index.mjs';
import { kiroAdapter } from '../../adapters/kiro/index.mjs';
import { auditAndSave, formatAudit } from '../../core/audit/audit.mjs';
import { cairnHome } from '../../core/install/state.mjs';
import { defaultRoots } from '../../core/transcripts/replay.mjs';
import { formatCollect } from '../../core/usage/collect.mjs';

const BUDGET_ADAPTERS = [copilotAdapter, kiroAdapter];

function parse(args) {
  const options = { days: 30, json: false, collect: true };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--json') options.json = true;
    else if (argument === '--no-collect') options.collect = false;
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
export async function runAuditCommand(args, { adapters = BUDGET_ADAPTERS, roots = defaultRoots(), ledgerPath, now = new Date() } = {}) {
  try {
    const options = parse(args);
    const home = cairnHome(options.home);
    // Collect into the ledger the cost check reads, from the roots the audit reads, for the audit window.
    const { result, file } = await auditAndSave({ home, adapters, days: options.days, now, roots, ledgerPath, collect: options.collect });
    if (result.usageCollect?.status === 'failed' && options.json) console.error(formatCollect(result.usageCollect));
    if (options.json) console.log(JSON.stringify({ ...result, file }, null, 2));
    else console.log(formatAudit(result, file));
    return 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}
