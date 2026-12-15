// `cairn demo`: a sandbox Cairn home and sample brain to explore the hub or give a presentation
// without touching your own setup. Writes only inside --dir (default: a new temporary folder).
import { createServer } from 'node:net';
import { createDemo, demoCommands } from '../../core/demo/demo.mjs';
import { runHub } from './hub.mjs';

const USAGE = 'Usage: cairn demo [--dir <folder>] [--open] [--json]';

/** A port the OS says is free on 127.0.0.1 right now. */
export function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

export async function runDemo(args = [], { hub = runHub, log = (text) => process.stdout.write(`${text}\n`) } = {}) {
  let options;
  try {
    options = { open: false, json: false };
    for (let index = 0; index < args.length; index += 1) {
      const argument = args[index];
      if (argument === '--open') options.open = true;
      else if (argument === '--json') options.json = true;
      else if (argument === '--dir') {
        const value = args[++index];
        if (!value || value.startsWith('--')) throw new Error('--dir requires a folder');
        options.dir = value;
      } else throw new Error(`Unknown demo option: ${argument}\n${USAGE}`);
    }
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
  let demo;
  let port;
  try {
    demo = createDemo({ dir: options.dir });
    port = await freePort();
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
  const commands = demoCommands(demo, port);
  if (options.json) log(JSON.stringify({ schema: 'cairn.demo/1', ...demo, port, commands }, null, 2));
  else {
    log(`Cairn demo created in ${demo.dir} (sample data only; nothing outside this folder was changed).`);
    log(`  Cairn home: ${demo.home}`);
    log(`  Brain:      ${demo.vault} (${demo.notes.length} sample notes, ${DEMO_TEMPLATE_LABEL})`);
    log(`  Usage:      ${demo.ledger} (${demo.usageRows} sample rows)`);
    log('');
    log('Run the hub against it:');
    log(`  ${commands.hub}`);
    log('Fully sandboxed (reads none of your tool sessions):');
    log(`  bash/zsh:   ${commands.posix}`);
    log(`  PowerShell: ${commands.powershell}`);
    log('');
    log(`Delete ${demo.dir} when you are done.`);
  }
  if (!options.open) return 0;
  // The hub runs in this process with the sandbox variables; Ctrl+C stops it.
  Object.assign(process.env, demo.env);
  return hub(['--home', demo.home, '--vault', demo.vault, '--port', String(port)]);
}

const DEMO_TEMPLATE_LABEL = 'work template';
