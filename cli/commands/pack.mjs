import { listPackDefinitions, packStatus, setPackEnabled } from '../../core/packs.mjs';

function options(args) {
  let home;
  const positional = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--home') {
      home = args[++index];
      if (!home || home.startsWith('--')) throw new Error('--home requires a value');
    } else if (args[index].startsWith('--')) {
      throw new Error(`Unknown pack option: ${args[index]}`);
    } else {
      positional.push(args[index]);
    }
  }
  return { home, positional };
}

export async function runPack(args) {
  try {
    const { home, positional } = options(args);
    const [command, name, ...extra] = positional;
    if (!['list', 'enable', 'disable', 'info'].includes(command) || extra.length > 0) {
      throw new Error('pack requires list, enable <name>, disable <name>, or info <name>');
    }
    if (command === 'list' && name) throw new Error('pack list does not accept a pack name');
    if (command !== 'list' && !name) throw new Error(`pack ${command} requires a pack name`);

    const definitions = listPackDefinitions();
    if (command === 'list') {
      console.log(JSON.stringify(packStatus({ home }), null, 2));
      return 0;
    }
    const pack = definitions.find((entry) => entry.name === name);
    if (!pack) throw new Error(`Unknown pack: ${name}`);
    if (command === 'info') {
      const status = packStatus({ home }).find((entry) => entry.name === name);
      console.log(JSON.stringify(status, null, 2));
      return 0;
    }

    console.log(JSON.stringify(setPackEnabled({ home, name, enabled: command === 'enable' }), null, 2));
    return 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}
