import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { findVault, loadVaultConfig } from '../../core/brain/config.mjs';
import { parseNote } from '../../core/brain/frontmatter.mjs';
import { validateNote } from '../../core/brain/validate.mjs';
import { listNotes } from '../../core/brain/vault.mjs';

function resolveVault() {
  const vault = findVault();
  if (!vault) throw new Error('No vault found. Set CAIRN_BRAIN or run inside a v2 vault.');
  return vault;
}

function configState(vault) {
  const configured = existsSync(join(vault, '_brain', 'config.json'));
  const config = loadVaultConfig(vault);
  return { config, configured };
}

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function runBrain(args = []) {
  const [subcommand, ...options] = args;
  const json = options.includes('--json');
  const unknown = options.filter((option) => option !== '--json');
  if (subcommand !== 'info' && subcommand !== 'lint') {
    process.stderr.write(`Unknown brain command: ${subcommand ?? ''}\n`);
    return 1;
  }
  if (unknown.length > 0) {
    process.stderr.write(`Unknown brain option: ${unknown[0]}\n`);
    return 1;
  }

  let vault;
  let state;
  try {
    vault = resolveVault();
    state = configState(vault);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }

  const warnings = [];
  if (!state.configured || state.config.schema_version !== 2) {
    warnings.push({ code: 'VAULT_NOT_V2', severity: 'warning', field: 'schema_version' });
  }

  if (subcommand === 'info') {
    const report = {
      schemaVersion: 1,
      vault,
      configured: state.configured,
      ...state.config,
      warnings,
    };
    if (json) printJson(report);
    else {
      process.stdout.write(`Vault: ${vault}\n`);
      process.stdout.write(`ID: ${state.config.vault_id}\n`);
      process.stdout.write(`Schema: ${state.config.schema_version}${state.configured ? '' : ' (inferred)'}\n`);
      for (const finding of warnings) process.stdout.write(`Warning: ${finding.code}\n`);
    }
    return 0;
  }

  const findings = [...warnings];
  try {
    for (const notePath of listNotes(vault)) {
      const path = relative(vault, notePath).replaceAll('\\', '/');
      const parsed = parseNote(readFileSync(notePath, 'utf8'));
      for (const error of parsed.errors ?? []) {
        findings.push({ code: error, severity: 'error', field: 'frontmatter', path });
      }
      for (const finding of validateNote(parsed.props)) findings.push({ ...finding, path });
    }
  } catch (error) {
    process.stderr.write(`Cannot lint vault: ${error.message}\n`);
    return 1;
  }

  if (json) printJson({ schemaVersion: 1, findings });
  else if (findings.length === 0) process.stdout.write('Clean.\n');
  else {
    for (const finding of findings) {
      process.stdout.write(`${finding.path ?? '<vault>'}: ${finding.code} (${finding.field})\n`);
    }
  }
  return findings.length === 0 ? 0 : 2;
}
