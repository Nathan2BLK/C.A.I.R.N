import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { loadConfig } from '../../core/config.mjs';
import { findVault, loadVaultConfig } from '../../core/brain/config.mjs';
import { parseNote } from '../../core/brain/frontmatter.mjs';
import { migrateBrain, rollbackMigration } from '../../core/brain/migrate.mjs';
import {
  brainContext, buildBrainIndex, CROSS_BRAIN_AUDIENCE, describeFreshness, getBrainNote, indexFreshnessNote,
  searchBrainDetailed,
} from '../../core/brain/retrieval.mjs';
import { resolveActiveBrain } from '../../core/brain/brains.mjs';
import { validateNote } from '../../core/brain/validate.mjs';
import { isRawLayerFile, listNotes } from '../../core/brain/vault.mjs';
import { reachableBrain, runBrainBridge } from './brain-bridge.mjs';
import { runBrainExchange } from './brain-exchange.mjs';
import { runBrainIngest } from './brain-ingest.mjs';
import { runBrainLinkRaw } from './brain-link-raw.mjs';
import { runBrainWrite } from './brain-write.mjs';
import { evaluateBrain } from '../../core/brain/eval.mjs';

function resolveVault(explicitVault) {
  const vault = explicitVault ?? findVault();
  if (!vault) throw new Error('No vault found. Set CAIRN_BRAIN or run inside a v2 vault.');
  return vault;
}

// `--brain` falls back to the active brain (`cairn brain use <id>`) when the option is omitted;
// null means the user's own vault, same as before `brain use` existed.
function defaultBrain() {
  try {
    return loadConfig().activeBrain ?? null;
  } catch {
    return null;
  }
}

/**
 * Resolves `--brain` (or, when it was not given, the stored active brain) to a path to read, plus
 * the classification ceiling to apply: own vault (no `--brain`, no active brain) reads everything;
 * any other brain -- explicit or the stored default -- reads only public/internal notes, the same
 * ceiling MCP and the hub apply. An explicit `--brain <path>` keeps the ad hoc filesystem fallback
 * (useful for a folder not registered yet); a stored default never does: it is registry-or-fail,
 * so a brain removed from the registry (or no longer reachable) is a clear error, not a silent
 * fall-back to the own vault.
 */
function resolveBrainOption(vault, explicit) {
  if (explicit) return { id: explicit, reachable: reachableBrain(vault, explicit), audience: CROSS_BRAIN_AUDIENCE };
  const active = defaultBrain();
  if (!active) return { id: null, reachable: null, audience: null };
  return { id: active, reachable: resolveActiveBrain(vault, active), audience: CROSS_BRAIN_AUDIENCE };
}

function configState(vault) {
  const configured = existsSync(join(vault, '_brain', 'config.json'));
  const config = loadVaultConfig(vault);
  return { config, configured };
}

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export async function runBrain(args = []) {
  const [subcommand, ...options] = args;
  if (['new', 'set', 'append', 'link', 'log', 'curated'].includes(subcommand)) {
    return runBrainWrite(subcommand, options);
  }
  if (subcommand === 'export' || subcommand === 'import' || subcommand === 'catalog') {
    return runBrainExchange(subcommand, options);
  }
  if (subcommand === 'share' || subcommand === 'brains' || subcommand === 'use') {
    return runBrainBridge(subcommand, options);
  }
  // `add`/`list` are aliases of `brains add`/`brains list`, so registering and listing brains
  // reads naturally next to `brain use`.
  if (subcommand === 'add' || subcommand === 'list') {
    return runBrainBridge('brains', [subcommand, ...options]);
  }
  if (subcommand === 'ingest') {
    try {
      return await runBrainIngest(resolveVault(), options);
    } catch (error) {
      process.stderr.write(`${error.message}\n`);
      return 1;
    }
  }
  if (subcommand === 'migrate') return runMigration(options);
  if (subcommand === 'link-raw') return runBrainLinkRaw(options);
  if (['index', 'search', 'get', 'context', 'eval'].includes(subcommand)) {
    return runRetrieval(subcommand, options);
  }
  const json = options.includes('--json');
  const includeRaw = options.includes('--include-raw');
  const unknown = options.filter((option) => option !== '--json'
    && !(subcommand === 'lint' && option === '--include-raw'));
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
      if (!includeRaw && (isRawLayerFile(path, parsed.props) || /^(templates\/|journal\/|log\.md$)/i.test(path.replaceAll('\\', '/')))) continue;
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

async function runRetrieval(subcommand, options) {
  let vault;
  try {
    vault = resolveVault();
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
  const json = options.includes('--json');
  try {
    if (subcommand === 'eval') {
      let set = 'evals/brain/queries.json';
      let k = 5;
      let min = null;
      for (let index = 0; index < options.length; index += 1) {
        const option = options[index];
        if (option === '--json') continue;
        if (option === '--set') set = options[++index];
        else if (option === '--k') k = Number(options[++index]);
        else if (option === '--min') min = Number(options[++index]);
        else throw new Error(`Unknown brain eval option: ${option}`);
      }
      if (!set) throw new Error('brain eval --set requires a file');
      if (min !== null && (!Number.isFinite(min) || min < 0 || min > 1)) {
        throw new Error('brain eval --min must be a number from 0 to 1');
      }
      const result = await evaluateBrain(vault, { set, k });
      if (json) printJson(result);
      else {
        process.stdout.write(`Recall@${k}: ${(result.recallAtK * 100).toFixed(1)}%\n`);
        process.stdout.write(`MRR: ${result.mrr.toFixed(4)}\n`);
        process.stdout.write(`Latency: p50 ${result.latencyMs.p50}ms, p95 ${result.latencyMs.p95}ms\n`);
        process.stdout.write(`Misses: ${result.misses.length}\n`);
        for (const miss of result.misses) {
          process.stdout.write(`- ${miss.query}: ${miss.missed.join(', ')}\n`);
        }
      }
      return min !== null && result.recallAtK < min ? 1 : 0;
    }
    if (subcommand === 'index') {
      const unknown = options.filter((option) => option !== '--json');
      if (unknown.length) throw new Error(`Unknown brain index option: ${unknown[0]}`);
      const result = await buildBrainIndex(vault);
      if (json) printJson(result);
      else {
        process.stdout.write(`Indexed ${result.notes} note(s): ${result.added} added, ${result.updated} updated, ${result.removed} removed, ${result.unchanged} unchanged (${result.backend}).\n`);
        if (result.skipped.length) {
          process.stdout.write(`Not indexed: ${result.skipped.length} typed note(s) in the raw layer (working docs). Check none is a hub or wiki note:\n`);
          for (const note of result.skipped) process.stdout.write(`- ${note.path} (${note.type})\n`);
        }
        if (result.unreadable.length) {
          process.stdout.write(`Not readable: ${result.unreadable.length} file(s); their previous index entries are kept and retried on the next search:\n`);
          for (const file of result.unreadable) process.stdout.write(`- ${file.path} (${file.reason})\n`);
        }
      }
      return 0;
    }
    if (subcommand === 'search') {
      let type = null;
      let limit = 10;
      let explicitBrain = null;
      const positional = [];
      for (let index = 0; index < options.length; index += 1) {
        const option = options[index];
        if (option === '--json') continue;
        if (option === '--type') type = options[++index];
        else if (option === '--limit') limit = Number(options[++index]);
        else if (option === '--brain') explicitBrain = options[++index];
        else if (option.startsWith('--')) throw new Error(`Unknown brain search option: ${option}`);
        else positional.push(option);
      }
      const query = positional.join(' ').trim();
      if (!query) throw new Error('Usage: cairn brain search <query> [--brain ID] [--type T] [--limit N] [--json]');
      if (options.includes('--brain') && !explicitBrain) throw new Error('brain search --brain requires an id');
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('brain search --limit must be an integer from 1 to 100');
      const { id: brain, reachable, audience } = resolveBrainOption(vault, explicitBrain);
      const { results, index } = await searchBrainDetailed(reachable?.path ?? vault, query, {
        type, limit, readOnly: Boolean(reachable), audience, mcp: Boolean(brain),
      });
      // stdout stays the result list (stable for scripts); how fresh the index was goes to stderr.
      const freshness = describeFreshness(indexFreshnessNote(index));
      if (freshness) process.stderr.write(`${freshness}\n`);
      if (brain) for (const result of results) result.brain = brain;
      if (json) printJson(results);
      else for (const result of results) {
        process.stdout.write(`${brain ? `[${brain}] ` : ''}${result.title} [${result.type}] — ${result.summary}\n`);
        process.stdout.write(`  ${result.path} (classification: ${result.classification ?? 'unset'}, score: ${result.score.toFixed(3)})\n`);
      }
      return 0;
    }
    if (subcommand === 'get') {
      let mode = 'summary';
      let section = '';
      let explicitBrain = null;
      const positional = [];
      for (let index = 0; index < options.length; index += 1) {
        const option = options[index];
        if (option === '--json') continue;
        if (option === '--summary' || option === '--outline') mode = option.slice(2);
        else if (option === '--section') {
          mode = 'section';
          section = options[++index];
        } else if (option === '--brain') explicitBrain = options[++index];
        else if (option.startsWith('--')) throw new Error(`Unknown brain get option: ${option}`);
        else positional.push(option);
      }
      if (positional.length !== 1 || (mode === 'section' && !section)) {
        throw new Error('Usage: cairn brain get <note> [--brain ID] [--summary|--outline|--section "H"]');
      }
      if (options.includes('--brain') && !explicitBrain) throw new Error('brain get --brain requires an id');
      const { id: brain, reachable, audience } = resolveBrainOption(vault, explicitBrain);
      const result = getBrainNote(reachable?.path ?? vault, positional[0], mode, section, {
        mcp: Boolean(brain), audience,
      });
      if (brain) result.brain = brain;
      if (json) printJson(result);
      else if (mode === 'outline') {
        process.stdout.write(`${result.title} [${result.type}] — ${result.summary}\n`);
        for (const heading of result.outline) {
          process.stdout.write(`${'  '.repeat(heading.depth - 1)}${heading.title} (line ${heading.line})\n`);
        }
      } else if (mode === 'section') process.stdout.write(result.text);
      else process.stdout.write(`${result.title} [${result.type}] — ${result.summary}\n${result.path}\n`);
      return 0;
    }
    const positional = [];
    let explicitBrain = null;
    for (let index = 0; index < options.length; index += 1) {
      const option = options[index];
      if (option === '--json') continue;
      if (option === '--brain') explicitBrain = options[++index];
      else if (option.startsWith('--')) throw new Error(`Unknown brain context option: ${option}`);
      else positional.push(option);
    }
    if (positional.length) throw new Error(`Unknown brain context option: ${positional[0]}`);
    if (options.includes('--brain') && !explicitBrain) throw new Error('brain context --brain requires an id');
    const { id: brain, reachable, audience } = resolveBrainOption(vault, explicitBrain);
    const result = brainContext(reachable?.path ?? vault, { mcp: Boolean(brain), audience });
    if (json) printJson(result);
    else {
      process.stdout.write(`Types: ${Object.entries(result.counts).map(([type, count]) => `${type} ${count}`).join(', ')}\n`);
      process.stdout.write(`Top topics: ${result.topTopics.map(({ topic, count }) => `${topic} (${count})`).join(', ')}\n`);
      process.stdout.write(`Recent: ${result.recent.map(({ title, updated }) => `${title} (${updated})`).join(', ')}\n`);
    }
    return 0;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}

function runMigration(options) {
  let to = null;
  let vault = null;
  let apply = false;
  let dryRun = false;
  let rollback = false;
  let force = false;
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (option === '--apply') apply = true;
    else if (option === '--dry-run') dryRun = true;
    else if (option === '--rollback') rollback = true;
    else if (option === '--force') force = true;
    else if (option === '--to') to = options[++index];
    else if (option === '--vault') vault = options[++index];
    else {
      process.stderr.write(`Unknown brain migrate option: ${option}\n`);
      return 1;
    }
  }
  if (apply && dryRun) {
    process.stderr.write('brain migrate cannot use --apply and --dry-run together\n');
    return 1;
  }
  if (options.includes('--to') && to !== '2') {
    process.stderr.write(`Unsupported migration target: ${to ?? ''}\n`);
    return 1;
  }
  if (rollback && (apply || dryRun || to !== null)) {
    process.stderr.write('brain migrate --rollback does not accept apply or version options\n');
    return 1;
  }
  if (force && !rollback) {
    process.stderr.write('brain migrate --force is only valid with --rollback\n');
    return 1;
  }
  if (!rollback && to !== '2') {
    process.stderr.write('Usage: cairn brain migrate --to 2 [--dry-run|--apply] [--vault <dir>]\n');
    return 1;
  }
  if (vault === undefined || vault === '') {
    process.stderr.write('The --vault option requires a directory\n');
    return 1;
  }

  try {
    const root = resolveVault(vault);
    if (!root || !existsSync(root)) throw new Error(`No vault found at ${vault ?? 'CAIRN_BRAIN/current directory'}`);
    return rollback ? rollbackMigration(root, { force }) : migrateBrain(root, { apply });
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}
