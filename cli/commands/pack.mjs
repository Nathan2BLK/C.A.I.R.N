import { listPackDefinitions, packFindings, packStatus, packToggle, setPackEnabled } from '../../core/packs.mjs';

function options(args) {
  let home;
  let dryRun = false;
  const positional = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--home') {
      home = args[++index];
      if (!home || home.startsWith('--')) throw new Error('--home requires a value');
    } else if (args[index] === '--dry-run') {
      dryRun = true;
    } else if (args[index].startsWith('--')) {
      throw new Error(`Unknown pack option: ${args[index]}`);
    } else {
      positional.push(args[index]);
    }
  }
  return { home, dryRun, positional };
}

export async function runPack(args) {
  try {
    const { home, dryRun, positional } = options(args);
    const [command, name, ...extra] = positional;
    if (!['list', 'enable', 'disable', 'info'].includes(command) || extra.length > 0) {
      throw new Error('pack requires list, enable <name>, disable <name>, or info <name>');
    }
    if (command === 'list' && name) throw new Error('pack list does not accept a pack name');
    if (command !== 'list' && !name) throw new Error(`pack ${command} requires a pack name`);
    if (dryRun && !['enable', 'disable'].includes(command)) throw new Error('--dry-run applies to pack enable and pack disable');

    const definitions = listPackDefinitions();
    if (command === 'list') {
      console.log(JSON.stringify(packStatus({ home }), null, 2));
      return 0;
    }
    const pack = definitions.find((entry) => entry.name === name);
    if (command === 'info') {
      if (!pack) throw new Error(`Unknown pack: ${name}`);
      const status = packStatus({ home }).find((entry) => entry.name === name);
      // Resolved together with the enabled packs, so collisions and requirements with them show up.
      const { findings } = packFindings({ home, packs: [...new Set([...packStatus({ home }).filter((item) => item.enabled).map((item) => item.name), name])] });
      console.log(JSON.stringify({ ...status, findings: findings.filter((item) => item.pack === name || item.packs?.includes(name)) }, null, 2));
      return 0;
    }

    const enabled = command === 'enable';
    if (dryRun) {
      // The same checks and the same plan as the real command, without writing the config.
      const plan = packToggle({ home, name, enabled });
      console.log(JSON.stringify({
        name, enabled, dryRun: true, added: plan.added, packs: plan.config.packs,
        ...(plan.warnings.length > 0 ? { warnings: plan.warnings.map(({ rule, message }) => ({ rule, message })) } : {}),
      }, null, 2));
      return 0;
    }
    const result = setPackEnabled({ home, name, enabled });
    console.log(JSON.stringify(result, null, 2));
    if (result.added) console.error(`Also enabled ${result.added.join(', ')}: ${name} requires ${result.added.length > 1 ? 'them' : 'it'}.`);
    return 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}
