import { INSTALL_ADAPTERS } from '../../adapters/index.mjs';
import {
  TIERS, allPresets, mergeModelsPatch, readModelsConfig, writeModelsConfig,
} from '../../core/config/models.mjs';
import { runInstall } from '../../core/install/install.mjs';
import { packPresetTiers } from '../../core/config/pack-models.mjs';
import { installPackNames, selectedPackModels, withPacksHome } from '../../core/packs.mjs';
import { teamDiagram, teamGraph } from '../../core/agents/graph.mjs';
import { DIAGRAM_FORMATS, toDot, toMermaid } from '../../core/diagram/render.mjs';
import { assertPolicyAllows } from '../../core/policy/org.mjs';
import { readUserConfig } from '../../core/config/user-config.mjs';

// Writes a models change unless an organisation policy (core/policy/org.mjs) refuses it, with its reason.
function writeGuarded(next, { home, action }) {
  const before = readUserConfig({ home });
  assertPolicyAllows({ home, before, after: { ...before, models: next }, action });
  return writeModelsConfig(next, { home });
}

const USAGE = `Usage: cairn team model <list|set-tier|set-model|set-available|set-agent-model|use-tiers|preset|save-preset|delete-preset|apply> [options] [--home <dir>]
  cairn team model list [--json]
  cairn team model set-tier <agent> <tier|clear>
  cairn team model set-model <tool> <tier> <model-id[,fallback...]|clear>
  cairn team model set-available <tool> <model-id[=cost] ...|clear>
  cairn team model set-agent-model <agent> <tool> <model-id|clear>
  cairn team model use-tiers <pack:name|none>
  cairn team model preset <name>
  cairn team model save-preset <name> [agent=tier ...]
  cairn team model delete-preset <name>
  cairn team model apply [--dry-run]
       cairn team graph [--format mermaid|dot|json] [--home <dir>]`;

// What the enabled packs (external ones included, from the Cairn home) contribute: catalogues, tier sets, presets.
function packModelsFor(home) {
  const run = () => selectedPackModels(installPackNames({ home }));
  return home ? withPacksHome(home, run) : run();
}

function options(args) {
  let home;
  let json = false;
  let dryRun = false;
  const positional = [];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--home') {
      home = args[++index];
      if (!home || home.startsWith('--')) throw new Error('--home requires a value');
    } else if (argument === '--json') json = true;
    else if (argument === '--dry-run') dryRun = true;
    else if (argument.startsWith('--')) throw new Error(`Unknown team model option: ${argument}`);
    else positional.push(argument);
  }
  return { home, json, dryRun, positional };
}

async function runTeamModel(args) {
  try {
    const { home, json, dryRun, positional } = options(args);
    const [sub, ...rest] = positional;
    if (sub === 'list') {
      if (rest.length > 0) throw new Error(USAGE);
      const models = readModelsConfig({ home });
      const packModels = packModelsFor(home);
      console.log(JSON.stringify({
        ...models, presets: allPresets(models, packPresetTiers(packModels)), tiers: [...TIERS],
        packTierSets: packModels.tierSets, packCatalogs: packModels.catalogs,
      }, null, 2));
      return 0;
    }
    if (sub === 'set-tier') {
      const [agent, tier] = rest;
      if (!agent || !tier || rest.length !== 2) throw new Error(USAGE);
      if (tier !== 'clear' && !TIERS.includes(tier)) throw new Error(`tier must be ${TIERS.join(', ')} or "clear" (${tier})`);
      const next = mergeModelsPatch(readModelsConfig({ home }), { tierOverrides: { [agent]: tier === 'clear' ? null : tier } });
      console.log(JSON.stringify(writeGuarded(next, { home, action: 'team model set-tier' }), null, 2));
      console.log('Run `cairn team model apply` to render it for Copilot and Kiro.');
      return 0;
    }
    if (sub === 'set-model') {
      const [tool, tier, model] = rest;
      if (!tool || !tier || !model || rest.length !== 3) throw new Error(USAGE);
      if (!TIERS.includes(tier)) throw new Error(`tier must be ${TIERS.join(', ')} (${tier})`);
      // "a,b,c": first choice, then fallbacks in order.
      const list = model.split(',').map((item) => item.trim()).filter(Boolean);
      const value = model === 'clear' ? null : list.length === 1 ? list[0] : list;
      const next = mergeModelsPatch(readModelsConfig({ home }), { modelMappings: { [tool]: { [tier]: value } } });
      console.log(JSON.stringify(writeGuarded(next, { home, action: 'team model set-model' }), null, 2));
      console.log('Run `cairn team model apply` to render it for Copilot and Kiro.');
      return 0;
    }
    if (sub === 'set-available') {
      const [tool, ...items] = rest;
      if (!tool || items.length === 0) throw new Error(USAGE);
      const list = items.length === 1 && items[0] === 'clear' ? null : items.map((item) => {
        const at = item.indexOf('=');
        return at === -1 ? item : { id: item.slice(0, at), cost: item.slice(at + 1) };
      });
      const next = mergeModelsPatch(readModelsConfig({ home }), { available: { [tool]: list } });
      console.log(JSON.stringify(writeGuarded(next, { home, action: 'team model set-available' }), null, 2));
      console.log('Run `cairn team model apply` to render it for Copilot and Kiro.');
      return 0;
    }
    if (sub === 'set-agent-model') {
      const [agent, tool, model] = rest;
      if (!agent || !tool || !model || rest.length !== 3) throw new Error(USAGE);
      const next = mergeModelsPatch(readModelsConfig({ home }), { agentModels: { [agent]: { [tool]: model === 'clear' ? null : model } } });
      console.log(JSON.stringify(writeGuarded(next, { home, action: 'team model set-agent-model' }), null, 2));
      console.log('Run `cairn team model apply` to render it for Copilot and Kiro.');
      return 0;
    }
    if (sub === 'use-tiers') {
      const [name] = rest;
      if (!name || rest.length !== 1) throw new Error(USAGE);
      const packModels = packModelsFor(home);
      const next = mergeModelsPatch(readModelsConfig({ home }), { tierSet: name === 'none' ? null : name }, { packTierSets: Object.keys(packModels.tierSets) });
      console.log(JSON.stringify(writeGuarded(next, { home, action: 'team model use-tiers' }), null, 2));
      console.log('Run `cairn team model apply` to render it for Copilot and Kiro.');
      return 0;
    }
    if (sub === 'preset') {
      const [name] = rest;
      if (!name || rest.length !== 1) throw new Error(USAGE);
      const next = mergeModelsPatch(readModelsConfig({ home }), { preset: name }, { packPresets: packPresetTiers(packModelsFor(home)) });
      console.log(JSON.stringify(writeGuarded(next, { home, action: 'team model preset' }), null, 2));
      console.log('Run `cairn team model apply` to render it for Copilot and Kiro.');
      return 0;
    }
    if (sub === 'save-preset') {
      const [name, ...pairs] = rest;
      if (!name) throw new Error(USAGE);
      let overrides;
      if (pairs.length > 0) {
        overrides = {};
        for (const pair of pairs) {
          const [agent, tier] = pair.split('=');
          if (!agent || !tier || !TIERS.includes(tier)) throw new Error(`save-preset overrides must be agent=tier (tier one of ${TIERS.join(', ')}); got "${pair}"`);
          overrides[agent] = tier;
        }
      }
      const next = mergeModelsPatch(readModelsConfig({ home }), { savePreset: { name, ...(overrides ? { overrides } : {}) } });
      console.log(JSON.stringify(writeGuarded(next, { home, action: 'team model save-preset' }), null, 2));
      return 0;
    }
    if (sub === 'delete-preset') {
      const [name] = rest;
      if (!name || rest.length !== 1) throw new Error(USAGE);
      const next = mergeModelsPatch(readModelsConfig({ home }), { deletePreset: name });
      console.log(JSON.stringify(writeGuarded(next, { home, action: 'team model delete-preset' }), null, 2));
      return 0;
    }
    if (sub === 'apply') {
      if (rest.length > 0) throw new Error(USAGE);
      const adapters = [...INSTALL_ADAPTERS];
      const result = await runInstall({ home, adapters, apply: !dryRun });
      if (json) console.log(JSON.stringify(result, null, 2));
      else {
        console.log(`${dryRun ? 'Would change' : 'Changed'} ${result.changed.length} file(s)${result.skipped.length ? `; skipped ${result.skipped.length}` : ''}.`);
        for (const item of result.changed) console.log(`  ${item.action}: ${item.path}`);
        for (const item of result.skipped) console.log(`  skip: ${item.path} (${item.reason})`);
      }
      return 0;
    }
    throw new Error(USAGE);
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}

const GRAPH_USAGE = 'Usage: cairn team graph [--format mermaid|dot|json] [--home <dir>]';

// `cairn team graph`: who the coordinator may dispatch to, each role's tier and model per tool, and its pack.
function runTeamGraph(args) {
  try {
    let home;
    let format = 'mermaid';
    for (let index = 0; index < args.length; index += 1) {
      const argument = args[index];
      if (argument === '--home' || argument === '--format') {
        const value = args[++index];
        if (!value || value.startsWith('--')) throw new Error(`${argument} requires a value`);
        if (argument === '--home') home = value; else format = value;
      } else if (argument === '--json') format = 'json';
      else throw new Error(`Unknown team graph option: ${argument}\n${GRAPH_USAGE}`);
    }
    if (!DIAGRAM_FORMATS.includes(format)) throw new Error(`--format must be ${DIAGRAM_FORMATS.join(', ')} (${format})`);
    const graph = home ? withPacksHome(home, () => teamGraph({ home })) : teamGraph({});
    if (format === 'json') process.stdout.write(`${JSON.stringify(graph, null, 2)}\n`);
    else process.stdout.write((format === 'dot' ? toDot : toMermaid)(teamDiagram(graph)));
    // Packs that are enabled but not loaded leave their roles out: say so, never silently.
    for (const { pack, rules } of graph.packs.skipped) process.stderr.write(`note: pack ${pack} is enabled but not loaded (${rules.join(', ')}); its roles are not in the graph.\n`);
    if (!graph.coordinator) process.stderr.write('note: no coordinator is loaded (is the core pack enabled?); the graph has no dispatch edges.\n');
    return 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}

export async function runTeam(args) {
  const [sub, ...rest] = args;
  if (sub === 'model') return runTeamModel(rest);
  if (sub === 'graph') return runTeamGraph(rest);
  console.error(USAGE);
  return 1;
}
