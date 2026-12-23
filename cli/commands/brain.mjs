import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../../core/config.mjs';
import { BRAIN_SCHEMA_VERSION, findVault, loadVaultConfig } from '../../core/brain/config.mjs';
import { failingFindings, lintVaultNotes } from '../../core/brain/lint.mjs';
import { migrateBrain, rollbackMigration } from '../../core/brain/migrate.mjs';
import { BrainUnavailableError, buildContextPack, buildRoutedPack } from '../../core/brain/pack.mjs';
import {
  brainContext, buildBrainIndex, CROSS_BRAIN_AUDIENCE, describeFreshness, getBrainNote, indexFreshnessNote,
  queryBrainStructure, searchBrainDetailed,
} from '../../core/brain/retrieval.mjs';
import { recordRetrieval, retrievalUsage, sourceSizes } from '../../core/brain/retrieval-usage.mjs';
import { resolveActiveBrain } from '../../core/brain/brains.mjs';
import { foreignProfile } from '../../core/brain/foreign.mjs';
import { reachableBrain, runBrainBridge } from './brain-bridge.mjs';
import { runBrainExchange } from './brain-exchange.mjs';
import { runBrainGarden } from './brain-garden.mjs';
import { runBrainGuard } from './brain-guard.mjs';
import { runBrainIngest } from './brain-ingest.mjs';
import { runBrainLinkRaw } from './brain-link-raw.mjs';
import { runBrainTend } from './brain-tend.mjs';
import { runBrainTemplate } from './brain-template.mjs';
import { runBrainTimeline } from './brain-timeline.mjs';
import { EXIT_BRAIN_UNAVAILABLE, idList, runBrainRoute } from './brain-route.mjs';
import { runBrainWrite } from './brain-write.mjs';
import { runBrainHandoff } from './brain-handoff.mjs';
import { runBrainSync } from './brain-sync.mjs';
import { runBrainAddGit, runBrainConnect } from './brain-connect.mjs';
import { runBrainDigest } from './brain-digest.mjs';
import { runBrainCapture } from './brain-capture.mjs';
import { runBrainImportMemory } from './brain-import-memory.mjs';
import { evaluateBrain } from '../../core/brain/eval.mjs';
import { brainDiagram, brainMap, DEFAULT_MAP_MAX, mapOmissions } from '../../core/brain/map.mjs';
import { DIAGRAM_FORMATS, toDot, toMermaid } from '../../core/diagram/render.mjs';
import { noVaultError } from '../../core/config.mjs';

function resolveVault(explicitVault) {
  const vault = explicitVault ?? findVault();
  if (!vault) throw noVaultError('Set CAIRN_BRAIN or run inside a v2 vault.');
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
  // A foreign brain (not Cairn-native) is read with best-effort parsing and its declared defaults.
  if (explicit) {
    const reachable = reachableBrain(vault, explicit);
    return { id: explicit, reachable, audience: CROSS_BRAIN_AUDIENCE, foreign: foreignProfile(reachable) };
  }
  const active = defaultBrain();
  if (!active) return { id: null, reachable: null, audience: null, foreign: null };
  const reachable = resolveActiveBrain(vault, active);
  return { id: active, reachable, audience: CROSS_BRAIN_AUDIENCE, foreign: foreignProfile(reachable) };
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
  // `add`/`list` are aliases of `brains add`/`brains list`, so registering and listing brains
  // reads naturally next to `brain use`.
  if (subcommand === 'add' || (subcommand === 'brains' && options[0] === 'add')) {
    const rest = subcommand === 'add' ? options : options.slice(1);
    const done = await runBrainAddGit(rest, { bridge: (args) => runBrainBridge('brains', ['add', ...args]) });
    if (done !== null) return done;
  }
  if (subcommand === 'add' || subcommand === 'list' || subcommand === 'update' || subcommand === 'adaptation') {
    return runBrainBridge('brains', [subcommand, ...options]);
  }
  if (subcommand === 'share' || subcommand === 'brains' || subcommand === 'use') {
    return runBrainBridge(subcommand, options);
  }
  if (subcommand === 'ingest') {
    try {
      return await runBrainIngest(resolveVault(), options);
    } catch (error) {
      process.stderr.write(`${error.message}\n`);
      return 1;
    }
  }
  if (subcommand === 'template') return runBrainTemplate(options);
  if (subcommand === 'sync') return runBrainSync(options);
  if (subcommand === 'connect') return runBrainConnect(options);
  if (['card', 'route', 'require', 'doctor'].includes(subcommand)) return runBrainRoute(subcommand, options);
  if (subcommand === 'migrate') return runMigration(options);
  if (subcommand === 'digest') {
    try {
      return runBrainDigest(resolveVault(), options, resolveBrainOption);
    } catch (error) {
      process.stderr.write(`${error.message}\n`);
      return 1;
    }
  }
  if (subcommand === 'handoff') {
    try {
      return runBrainHandoff(resolveVault(), options);
    } catch (error) {
      process.stderr.write(`${error.message}\n`);
      return 1;
    }
  }
  if (subcommand === 'capture') return runBrainCapture(options);
  if (subcommand === 'import-memory') return runBrainImportMemory(options);
  if (subcommand === 'link-raw') return runBrainLinkRaw(options);
  if (subcommand === 'map') return runBrainMap(options);
  if (subcommand === 'garden') return runBrainGarden(options);
  if (subcommand === 'tend') return runBrainTend(options);
  if (subcommand === 'guard') return runBrainGuard(options);
  if (subcommand === 'timeline') return runBrainTimeline(options);
  if (['index', 'search', 'get', 'context', 'eval', 'ask', 'query', 'usage'].includes(subcommand)) {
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
  if (state.config.schema_version > BRAIN_SCHEMA_VERSION) {
    warnings.push({ code: 'VAULT_NEWER', severity: 'warning', field: 'schema_version' });
  } else if (!state.configured || state.config.schema_version !== BRAIN_SCHEMA_VERSION) {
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
    findings.push(...lintVaultNotes(vault, { includeRaw }));
  } catch (error) {
    process.stderr.write(`Cannot lint vault: ${error.message}\n`);
    return 1;
  }

  const failing = failingFindings(findings);
  const legacy = findings.length - failing.length;
  if (json) printJson({ schemaVersion: 1, findings });
  else if (findings.length === 0) process.stdout.write('Clean.\n');
  else {
    for (const finding of failing) {
      process.stdout.write(`${finding.path ?? '<vault>'}: ${finding.code} (${finding.field})\n`);
    }
    // An adopted brain's older notes: one line, not one per note (a colleague's brain may hold thousands).
    if (legacy) {
      const sample = findings.filter((finding) => finding.code === 'LEGACY_NOTE').slice(0, 5).map((finding) => finding.path);
      process.stdout.write(`${legacy} ${legacy === 1 ? 'note predates' : 'notes predate'} Cairn's format in this adopted brain (tolerated, not an error): ${sample.join(', ')}${legacy > sample.length ? ', …' : ''}\n`);
    }
    if (!failing.length) process.stdout.write('Clean apart from tolerated notes.\n');
  }
  return failing.length === 0 ? 0 : 2;
}

const MAP_USAGE = `Usage: cairn brain map [--brain <id>] [--format ${DIAGRAM_FORMATS.join('|')}] [--max N] [--json]`;

// `cairn brain map`: zones, topic hubs and the strongest links, as Mermaid, DOT or JSON.
function runBrainMap(options) {
  try {
    let explicitBrain = null;
    let format = 'mermaid';
    let max = DEFAULT_MAP_MAX;
    for (let index = 0; index < options.length; index += 1) {
      const option = options[index];
      if (option === '--json') { format = 'json'; continue; }
      if (!['--brain', '--format', '--max'].includes(option)) throw new Error(`Unknown brain map option: ${option}\n${MAP_USAGE}`);
      const value = options[++index];
      if (!value || value.startsWith('--')) throw new Error(`brain map ${option} requires a value`);
      if (option === '--brain') explicitBrain = value;
      else if (option === '--format') format = value;
      else max = Number(value);
    }
    if (!DIAGRAM_FORMATS.includes(format)) throw new Error(`--format must be ${DIAGRAM_FORMATS.join(', ')} (${format})`);
    if (!Number.isInteger(max) || max < 1 || max > 500) throw new Error('brain map --max must be a whole number from 1 to 500');
    const vault = resolveVault();
    const { id, reachable, foreign } = resolveBrainOption(vault, explicitBrain);
    if (foreign) throw new Error(`Brain ${id} is not in Cairn's format; brain map reads Cairn brains only.`);
    const map = brainMap(reachable?.path ?? vault, { max, id: id ?? 'own' });
    if (format === 'json') printJson(map);
    else process.stdout.write((format === 'dot' ? toDot : toMermaid)(brainDiagram(map)));
    // What the map leaves out goes to stderr too, so a diagram pasted into slides is never mistaken for the whole brain.
    const omissions = mapOmissions(map);
    if (omissions && format !== 'json') process.stderr.write(`note: ${omissions}.\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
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
      // A brain may keep its own question set in _brain/eval/queries.json: it is the default there, so
      // `cairn brain eval` run on a real brain measures that brain and not the repository's fixture set.
      const own = join(vault, '_brain', 'eval', 'queries.json');
      let set = existsSync(own) ? own : 'evals/brain/queries.json';
      let k = 5;
      let min = null;
      let strategy;
      for (let index = 0; index < options.length; index += 1) {
        const option = options[index];
        if (option === '--json') continue;
        if (option === '--set') set = options[++index];
        else if (option === '--k') k = Number(options[++index]);
        else if (option === '--min') min = Number(options[++index]);
        else if (option === '--strategy') strategy = strategyOption(options[++index]);
        else throw new Error(`Unknown brain eval option: ${option}`);
      }
      if (!set) throw new Error('brain eval --set requires a file');
      if (min !== null && (!Number.isFinite(min) || min < 0 || min > 1)) {
        throw new Error('brain eval --min must be a number from 0 to 1');
      }
      const result = await evaluateBrain(vault, { set, k, strategy });
      if (json) printJson(result);
      else {
        const range = ([low, high], percent = false) => (percent
          ? `${(low * 100).toFixed(1)}-${(high * 100).toFixed(1)}%` : `${low.toFixed(4)}-${high.toFixed(4)}`);
        process.stdout.write(`Recall@${k}: ${(result.recallAtK * 100).toFixed(1)}% (95% interval ${range(result.interval.recallAtK, true)})\n`);
        process.stdout.write(`MRR: ${result.mrr.toFixed(4)} (95% interval ${range(result.interval.mrr)})\n`);
        process.stdout.write(`nDCG@${k}: ${result.ndcgAtK.toFixed(4)} (95% interval ${range(result.interval.ndcgAtK)})\n`);
        if (result.interval.note) process.stdout.write(`Note: ${result.interval.note}\n`);
        process.stdout.write(`Latency: p50 ${result.latencyMs.p50}ms, p95 ${result.latencyMs.p95}ms\n`);
        for (const [kind, value] of Object.entries(result.byKind ?? {})) {
          process.stdout.write(`  ${kind}: recall ${(value.recallAtK * 100).toFixed(1)}% over ${value.queries} question(s)\n`);
        }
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
      let strategy;
      const structure = { where: {} };
      const also = [];
      const positional = [];
      for (let index = 0; index < options.length; index += 1) {
        const option = options[index];
        if (option === '--json') continue;
        if (option === '--type') type = options[++index];
        else if (option === '--limit') limit = Number(options[++index]);
        else if (option === '--brain') explicitBrain = options[++index];
        else if (option === '--strategy') strategy = strategyOption(options[++index]);
        else if (option === '--also') also.push(alsoOption(options[++index]));
        else if (structureOption(structure, option, options[index + 1])) index += 1;
        else if (option.startsWith('--')) throw new Error(`Unknown brain search option: ${option}`);
        else positional.push(option);
      }
      const query = positional.join(' ').trim();
      if (!query) throw new Error('Usage: cairn brain search <query> [--also PHRASING]... [--brain ID] [--type T] [--where key=value] [--links-to NOTE [--rel TYPE]] [--limit N] [--json]');
      if (options.includes('--brain') && !explicitBrain) throw new Error('brain search --brain requires an id');
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('brain search --limit must be an integer from 1 to 100');
      const { id: brain, reachable, audience, foreign } = resolveBrainOption(vault, explicitBrain);
      const { results, index, confidence, ladder } = await searchBrainDetailed(reachable?.path ?? vault, query, {
        type, limit, readOnly: Boolean(reachable), audience, foreign, mcp: Boolean(brain), strategy, ...structure,
        ...(also.length ? { also } : {}),
      });
      recordRetrieval({
        op: 'search', surface: 'cli', brain: brain ?? 'own', answer: results, results: results.length,
        confidence: confidence.band, strategy: ladder.strategy, ms: index.ms, sources: sourceSizes(results, () => reachable?.path ?? vault),
      });
      // stdout stays the result list (stable for scripts); how fresh the index was goes to stderr.
      const freshness = describeFreshness(indexFreshnessNote(index));
      if (freshness) process.stderr.write(`${freshness}\n`);
      if (brain) for (const result of results) result.brain = brain;
      if (json) printJson(results);
      // No hit is said, on stderr (stdout stays the result list for scripts), never a silent blank.
      else if (results.length === 0) process.stderr.write(`No results for "${query}"${brain ? ` in brain ${brain}` : ''}. Try other words, --also <phrasing>, or cairn brain ask.\n`);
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
      const { id: brain, reachable, audience, foreign } = resolveBrainOption(vault, explicitBrain);
      const result = getBrainNote(reachable?.path ?? vault, positional[0], mode, section, {
        mcp: Boolean(brain), audience, foreign,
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
    if (subcommand === 'ask') return await runAsk(vault, options, json);
    if (subcommand === 'query') return await runQuery(vault, options, json);
    if (subcommand === 'usage') return runUsage(options, json);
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
    const { id: brain, reachable, audience, foreign } = resolveBrainOption(vault, explicitBrain);
    const result = brainContext(reachable?.path ?? vault, { mcp: Boolean(brain), audience, foreign });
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

function strategyOption(value) {
  if (!['auto', 'scan', 'fts'].includes(value)) throw new Error('--strategy must be auto, scan or fts');
  return value === 'auto' ? undefined : value;
}

// Structure options shared by search, ask and query. Returns true when `option` consumed `value`.
function structureOption(structure, option, value) {
  if (!['--where', '--links-to', '--rel'].includes(option)) return false;
  if (!value || value.startsWith('--')) throw new Error(`${option} requires a value`);
  if (option === '--where') {
    const at = value.indexOf('=');
    if (at < 1 || at === value.length - 1) throw new Error('--where expects key=value, for example --where status=active');
    const key = value.slice(0, at).trim().toLowerCase();
    (structure.where[key] ??= []).push(value.slice(at + 1).trim());
  } else if (option === '--links-to') structure.linksTo = value;
  else structure.rel = value;
  return true;
}

function describeLadder(ladder) {
  const lines = [];
  for (const { id, reason } of ladder.providerProblems ?? []) lines.push(`Index provider ${id} was not used: ${reason}.`);
  for (const problem of ladder.glossaryProblems ?? []) lines.push(`Glossary: ${problem}.`);
  return lines;
}

// One other phrasing of the question (`--also`, repeatable up to 3): searched too, then fused.
function alsoOption(value) {
  if (typeof value !== 'string' || !value.trim() || value.startsWith('--')) throw new Error('--also requires a phrasing');
  return value;
}

async function runAsk(vault, options, json) {
  let budget;
  let limit;
  let explicitBrain = null;
  let strategy;
  let type = null;
  let excerpts = true;
  let route = false;
  let maxBrains;
  const brains = [];
  const require = [];
  const also = [];
  const structure = { where: {} };
  const positional = [];
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (option === '--json') continue;
    if (option === '--budget') budget = Number(options[++index]);
    else if (option === '--limit') limit = Number(options[++index]);
    else if (option === '--type') type = options[++index];
    else if (option === '--brain') explicitBrain = options[++index];
    else if (option === '--strategy') strategy = strategyOption(options[++index]);
    else if (option === '--no-excerpts') excerpts = false;
    else if (option === '--route') route = true;
    else if (option === '--brains') brains.push(...idList(options[++index], '--brains'));
    else if (option === '--require') require.push(...idList(options[++index], '--require'));
    else if (option === '--max-brains') maxBrains = Number(options[++index]);
    else if (option === '--also') also.push(alsoOption(options[++index]));
    else if (structureOption(structure, option, options[index + 1])) index += 1;
    else if (option.startsWith('--')) throw new Error(`Unknown brain ask option: ${option}`);
    else positional.push(option);
  }
  const query = positional.join(' ').trim();
  if (!query) throw new Error('Usage: cairn brain ask <question> [--also PHRASING]... [--budget TOKENS] [--limit N] [--brain ID | --route [--brains ID,ID] [--require ID,ID] [--max-brains N]] [--type T] [--where key=value] [--links-to NOTE [--rel TYPE]] [--no-excerpts] [--json]');
  if (maxBrains !== undefined && (!Number.isInteger(maxBrains) || maxBrains < 1 || maxBrains > 20)) throw new Error('brain ask --max-brains must be an integer from 1 to 20');
  if (route || brains.length || require.length) {
    if (explicitBrain) throw new Error('Use either --brain (one brain) or --route / --brains / --require (Cairn chooses), not both.');
    return runRoutedAsk(vault, query, {
      budget, limit, type, strategy, excerpts, brains, require, maxBrains, ...structure, ...(also.length ? { also } : {}),
    }, json);
  }
  if (options.includes('--brain') && !explicitBrain) throw new Error('brain ask --brain requires an id');
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 20)) throw new Error('brain ask --limit must be an integer from 1 to 20');
  const { id: brain, reachable, audience, foreign } = resolveBrainOption(vault, explicitBrain);
  const { pack, index, ladder } = await buildContextPack(reachable?.path ?? vault, query, {
    budget, limit, type, strategy, excerpts, readOnly: Boolean(reachable), audience, foreign, mcp: Boolean(brain), ...structure,
    ...(also.length ? { also } : {}),
  });
  if (brain) pack.brain = brain;
  recordRetrieval({
    op: 'ask', surface: 'cli', brain: brain ?? 'own', answer: pack.tokens, results: pack.results.length,
    confidence: pack.confidence, strategy: ladder.strategy, ms: index.ms, sources: sourceSizes(pack.results, () => reachable?.path ?? vault),
  });
  const freshness = describeFreshness(indexFreshnessNote(index));
  for (const line of [freshness, ...describeLadder(ladder)]) if (line) process.stderr.write(`${line}\n`);
  if (json) printJson(pack);
  else {
    process.stdout.write(`Confidence: ${pack.confidence} (${Math.round(pack.coverage * 100)}% of the question's terms in the best note). About ${pack.tokens} of ${pack.budget} tokens.\n`);
    if (pack.hint) process.stdout.write(`${pack.hint}\n`);
    for (const [position, result] of pack.results.entries()) {
      process.stdout.write(`\n${position + 1}. ${brain ? `[${brain}] ` : ''}${result.title} [${result.type}] — ${result.summary}\n   ${result.path}\n`);
      if (result.excerpt) process.stdout.write(`${result.section ? `   § ${result.section}\n` : ''}${result.excerpt.split('\n').map((line) => `   ${line}`).join('\n')}\n`);
      if (result.doubt) process.stdout.write(`   ! ${result.doubt}\n`);
    }
    if (pack.more > 0) process.stdout.write(`\n${pack.more} more matching note(s) not shown (budget or limit).\n`);
  }
  return 0;
}

async function runRoutedAsk(vault, query, options, json) {
  let answer;
  try {
    answer = await buildRoutedPack(vault, query, options);
  } catch (error) {
    if (!(error instanceof BrainUnavailableError)) throw error;
    for (const line of error.lines) process.stderr.write(`${line}\n`);
    process.stderr.write('Nothing was searched: answering without a brain you counted on would be silently wrong.\n');
    return EXIT_BRAIN_UNAVAILABLE;
  }
  const { pack, route, read } = answer;
  recordRetrieval({
    op: 'ask', surface: 'cli', brain: pack.brains.join('+') || 'none', answer: pack.tokens, results: pack.results.length,
    confidence: pack.confidence, strategy: read.map(({ strategy }) => strategy).join('+'),
    sources: sourceSizes(pack.results, (result) => route.brains[result.brain]?.path),
  });
  for (const { index, ladder } of read) {
    const freshness = index ? describeFreshness(indexFreshnessNote(index)) : null;
    for (const line of [freshness, ...describeLadder(ladder)]) if (line) process.stderr.write(`${line}\n`);
  }
  if (json) {
    printJson(pack);
    return 0;
  }
  process.stdout.write(`Brains read: ${pack.brains.join(', ') || 'none'}. Confidence: ${pack.confidence}. About ${pack.tokens} of ${pack.budget} tokens.\n`);
  for (const { id, reason } of route.confirm) process.stdout.write(`Not read, waiting for your yes: ${id} (${reason}). Add --brains ${id} to include it.\n`);
  for (const { id, reason, fix } of route.unreachable) process.stdout.write(`Not read, offline: ${id} (${reason}; ${fix}).\n`);
  if (pack.hint) process.stdout.write(`${pack.hint}\n`);
  for (const [position, result] of pack.results.entries()) {
    process.stdout.write(`\n${position + 1}. [${result.brain}] ${result.title} [${result.type}] — ${result.summary}\n   ${result.path}\n`);
    if (result.excerpt) process.stdout.write(`${result.section ? `   § ${result.section}\n` : ''}${result.excerpt.split('\n').map((line) => `   ${line}`).join('\n')}\n`);
    if (result.doubt) process.stdout.write(`   ! ${result.doubt}\n`);
  }
  if (pack.more > 0) process.stdout.write(`\n${pack.more} more matching note(s) not shown (budget or limit).\n`);
  return 0;
}

async function runQuery(vault, options, json) {
  let limit = 20;
  let type = null;
  let explicitBrain = null;
  const structure = { where: {} };
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (option === '--json') continue;
    if (option === '--limit') limit = Number(options[++index]);
    else if (option === '--type') type = options[++index];
    else if (option === '--brain') explicitBrain = options[++index];
    else if (structureOption(structure, option, options[index + 1])) index += 1;
    else throw new Error(`Unknown brain query option: ${option}`);
  }
  if (options.includes('--brain') && !explicitBrain) throw new Error('brain query --brain requires an id');
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error('brain query --limit must be an integer from 1 to 200');
  const { id: brain, reachable, audience, foreign } = resolveBrainOption(vault, explicitBrain);
  const { total, results, index } = await queryBrainStructure(reachable?.path ?? vault, {
    type, limit, readOnly: Boolean(reachable), audience, foreign, mcp: Boolean(brain), ...structure,
  });
  recordRetrieval({ op: 'query', surface: 'cli', brain: brain ?? 'own', answer: results, results: results.length, ms: index.ms });
  const freshness = describeFreshness(indexFreshnessNote(index));
  if (freshness) process.stderr.write(`${freshness}\n`);
  if (brain) for (const result of results) result.brain = brain;
  if (json) printJson({ total, results });
  else {
    for (const result of results) {
      process.stdout.write(`${brain ? `[${brain}] ` : ''}${result.title} [${result.type}] — ${result.summary}\n  ${result.path}${result.status ? ` (status: ${result.status})` : ''}\n`);
    }
    process.stdout.write(`${total} note(s) match${total > results.length ? `; ${results.length} shown (--limit)` : ''}.\n`);
  }
  return 0;
}

function runUsage(options, json) {
  let days = 30;
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (option === '--json') continue;
    if (option === '--days') days = Number(options[++index]);
    else throw new Error(`Unknown brain usage option: ${option}`);
  }
  if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error('brain usage --days must be an integer from 1 to 3650');
  const report = retrievalUsage({ days });
  if (json) printJson(report);
  else if (!report.exists) process.stdout.write(`No retrieval ledger yet (${report.ledger}). It is written by brain search, ask and query.\n`);
  else {
    process.stdout.write(`Brain retrieval, last ${days} day(s): ${report.calls} call(s), about ${report.tokens} tokens returned (average ${report.average}, 95% under ${report.p95}, largest ${report.max}). Estimated, not billed.\n`);
    for (const [label, groups] of [['By operation', report.byOperation], ['By brain', report.byBrain], ['By confidence', report.byConfidence]]) {
      process.stdout.write(`${label}: ${Object.entries(groups).map(([name, value]) => `${name} ${value.calls} call(s), average ${value.average}`).join('; ') || 'none'}\n`);
    }
    if (report.invalidRows) process.stdout.write(`${report.invalidRows} unreadable ledger line(s) skipped.\n`);
  }
  return 0;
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
