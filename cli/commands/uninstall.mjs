import { INSTALL_ADAPTERS } from '../../adapters/index.mjs';
import { runUninstall } from '../../core/install/uninstall.mjs';

const TOOLS = INSTALL_ADAPTERS.map(({ id }) => id);

function parse(args) {
  const options = { apply: false, dryRun: false, force: false, json: false };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--apply') options.apply = true;
    else if (argument === '--dry-run') options.dryRun = true;
    else if (argument === '--force') options.force = true;
    else if (argument === '--json') options.json = true;
    else if (argument === '--home' || argument === '--tool') {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error(`${argument} requires a value`);
      if (argument === '--home') options.home = value;
      else if (!TOOLS.includes(value)) throw new Error(`Unknown tool: ${value} (one of ${TOOLS.join(', ')})`);
      else options.tool = value;
    } else throw new Error(`Unknown uninstall option: ${argument}`);
  }
  if (options.apply && options.dryRun) throw new Error('uninstall cannot use --apply and --dry-run together');
  return options;
}

function format(result) {
  const lines = [];
  const scope = result.tool ? ` for ${result.tool}` : '';
  if (!result.installed) lines.push(`Nothing installed by Cairn was found${scope} (no install manifest in ${result.home}).`);
  const removed = result.dryRun ? result.remove : result.removed;
  lines.push(result.dryRun
    ? `Dry run: cairn uninstall --apply${result.tool ? ` --tool ${result.tool}` : ''} would remove ${removed.length} item(s)${scope}. Nothing was changed.`
    : `Removed ${removed.length} item(s)${scope}.${result.backup ? ` Backup: ${result.backup} (cairn rollback restores it).` : ''}`);
  for (const item of removed) lines.push(`  remove  ${item.tool.padEnd(11)} ${item.kind.padEnd(9)} ${item.path}${item.kind !== 'file' ? ` [${item.name}]` : ''}${item.note ? `  (${item.note})` : ''}`);
  for (const folder of result.folders) lines.push(`  remove  folder      ${folder}`);
  if (result.keep.length > 0) lines.push(`Left in place (${result.keep.length}):`);
  for (const item of result.keep) lines.push(`  keep    ${item.tool.padEnd(11)} ${item.kind.padEnd(9)} ${item.path}  (${item.reason})`);
  if (result.gone.length > 0) lines.push(`Already absent (${result.gone.length}): ${result.gone.map(({ path, name, kind }) => (kind === 'file' ? path : `${path} [${name}]`)).join(', ')}`);
  lines.push(`Never touched: ${result.never.join('; ')}.`);
  return lines.join('\n');
}

export async function runUninstallCommand(args) {
  try {
    const options = parse(args);
    const result = runUninstall(options);
    if (options.json) console.log(JSON.stringify({ schema: 'cairn.uninstall/1', ...result }, null, 2));
    else console.log(format(result));
    return 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}
