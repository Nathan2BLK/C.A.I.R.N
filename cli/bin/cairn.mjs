#!/usr/bin/env node

import { runDoctor } from '../commands/doctor.mjs';
import { runBrain } from '../commands/brain.mjs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const version = '0.1.0';

function printHelp() {
  console.log(`Cairn ${version}

Usage:
  cairn --version
  cairn doctor [--json]
  cairn brain <info|lint> [--json]
  cairn help

Commands:
  doctor   Check Node and detected agent tools
  brain    Inspect and lint a brain vault
  help     Show this help`);
}

export function main(args) {
  const [command, ...rest] = args;

  if (command === '--version' || command === '-v' || command === 'version') {
    console.log(version);
    return 0;
  }

  if (command === 'doctor') {
    const unknown = rest.filter((argument) => argument !== '--json');
    if (unknown.length > 0) {
      console.error(`Unknown doctor option: ${unknown[0]}`);
      return 1;
    }
    return runDoctor({ json: rest.includes('--json') });
  }

  if (command === 'brain') return runBrain(rest);

  if (command === undefined || command === 'help' || command === '--help' || command === '-h') {
    printHelp();
    return 0;
  }

  console.error(`Unknown command: ${command}`);
  printHelp();
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
