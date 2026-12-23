// One part of a pack, opened: what the Packs screen shows when a person clicks an agent, a skill, a mode, an MCP
// server or a brand (GET /api/packs/item). Reads the pack folder only, whether the pack is on or off; the part is
// looked up by name among what the pack contributes, so no path ever comes from the request.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { packArtifacts, readBranding } from './packs.mjs';
import { parseJson } from './fs/json.mjs';
import { describeRecipe } from './recipes/words.mjs';

export const PACK_ITEM_KINDS = ['agent', 'skill', 'mode', 'mcp', 'rules', 'preset', 'branding', 'templates', 'models', 'recipe'];
const MAX_TEXT = 60000;
const MAX_FILES = 60;

const strings = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []);
const text = (value) => (typeof value === 'string' ? value : '');
const clipped = (value) => (value.length > MAX_TEXT ? { text: value.slice(0, MAX_TEXT), cut: true } : { text: value });
const readText = (file) => readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
// name -> text of an object of short strings (brand fonts, logos), other values left out.
const pairs = (value) => (isObject(value) ? Object.entries(value).filter(([, v]) => typeof v === 'string').map(([name, v]) => ({ name, value: v })) : []);

// The other files of a skill folder (references, scripts, assets), as paths under it; links are not followed.
function skillFiles(folder) {
  const files = [];
  const walk = (dir, prefix, depth) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (files.length >= MAX_FILES) return;
      if (entry.isDirectory() && depth < 4) walk(join(dir, entry.name), `${prefix}${entry.name}/`, depth + 1);
      else if (entry.isFile() && `${prefix}${entry.name}` !== 'SKILL.md') files.push(`${prefix}${entry.name}`);
    }
  };
  walk(folder, '', 0);
  return files;
}

function presetFiles(dir, path) {
  if (!path.endsWith('/')) return [join(dir, path)];
  const folder = join(dir, path);
  return existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith('.json')).map((name) => join(folder, name)) : [];
}

const modelId = (item) => (typeof item === 'string' ? item : item?.id);

const READERS = {
  agent({ artifacts }, name) {
    const agent = artifacts.agents.find((item) => item.name === name);
    return agent && { description: text(agent.description), tier: text(agent.tier) || null, tools: strings(agent.tools), ...clipped(text(agent.contract)) };
  },
  skill({ artifacts }, name) {
    const skill = artifacts.skills.find((item) => item.name === name);
    if (!skill) return null;
    // The frontmatter is what the list already shows (name, description); the body is what the agent reads.
    return { ...clipped(readText(skill.file).replace(/^---\n[\s\S]*?\n---\n*/, '')), files: skill.file.endsWith(join(name, 'SKILL.md')) ? skillFiles(dirname(skill.file)) : [] };
  },
  mode({ artifacts }, name) {
    const mode = artifacts.modes.find((item) => item.name === name);
    return mode && { route: text(mode.route), rules: strings(mode.rules), steps: (Array.isArray(mode.flow?.steps) ? mode.flow.steps : []).map((step) => ({ role: text(step?.role), prompt: text(step?.prompt) })) };
  },
  mcp({ artifacts }, name) {
    // A declaration never holds a credential (core/mcp/declarations.mjs refuses it), so it can be shown whole.
    const server = artifacts.servers.find((item) => item.name === name);
    return server && { purpose: text(server.purpose), transport: text(server.transport), command: [text(server.command), ...strings(server.args)].filter(Boolean), url: text(server.url) || null,
      managed: server.managed === true, configure: text(server.configure), readOnlyTools: strings(server.readOnlyTools), harnesses: strings(server.harnesses) };
  },
  recipe({ artifacts }, name) {
    const recipe = artifacts.recipes.find((item) => item.name === name);
    if (!recipe) return null;
    const { description, inputs, steps, examples } = describeRecipe(recipe);
    return { description, inputs, steps, examples };
  },
  rules({ dir, entry }) {
    const path = entry('instructions');
    return typeof path === 'string' && existsSync(join(dir, path)) ? clipped(readText(join(dir, path))) : null;
  },
  preset({ dir, entry }, name) {
    const path = entry('preset');
    for (const file of typeof path === 'string' ? presetFiles(dir, path) : []) {
      let preset;
      try { preset = parseJson(readFileSync(file, 'utf8')); } catch { continue; }
      if (preset?.name === name) return { title: text(preset.title), description: text(preset.for), packs: strings(preset.packs?.enable), highlight: strings(preset.agents?.highlight) };
    }
    return null;
  },
  branding({ dir, entry }) {
    const path = entry('branding');
    const branding = typeof path === 'string' ? readBranding(join(dir, path)) : null;
    if (!branding) return null;
    const { brand } = branding;
    return { title: text(brand.name), colors: pairs(brand.colors), fonts: pairs(brand.fonts), logos: pairs(brand.logos),
      voice: typeof brand.voice === 'string' ? [{ name: 'Voice', value: brand.voice }] : Array.isArray(brand.voice) ? strings(brand.voice).map((value) => ({ name: '', value })) : pairs(brand.voice) };
  },
  templates({ dir, entry }) {
    const path = entry('template');
    if (typeof path !== 'string' || !existsSync(join(dir, path))) return null;
    return { items: readdirSync(join(dir, path), { withFileTypes: true }).filter((item) => item.isDirectory()).map(({ name }) => name).sort((a, b) => a.localeCompare(b)) };
  },
  models({ artifacts }) {
    if (!artifacts.models) return null;
    const { catalogs, tierSets, presets } = artifacts.models;
    return {
      catalogs: Object.entries(catalogs).map(([tool, list]) => ({ tool, models: list.map(modelId).filter(Boolean) })),
      // A tier maps to one model, or to an ordered list: the first choice, then its fallbacks.
      tierSets: Object.entries(tierSets).map(([id, set]) => ({ id, title: text(set.title), tools: Object.entries(set.mappings ?? {}).map(([tool, tiers]) => ({ tool,
        tiers: Object.entries(tiers ?? {}).map(([tier, value]) => ({ tier, models: (Array.isArray(value) ? value : [value]).map(modelId).filter(Boolean) })) })) })),
      presets: Object.entries(presets).map(([id, preset]) => ({ id, title: text(preset.title), tiers: Object.entries(preset.tiers ?? {}).map(([agent, tier]) => ({ agent, tier: String(tier) })) })),
    };
  },
};

/**
 * One part of a pack record, or null when the pack has no such part or cannot be read (a pack that does not load
 * shows its problems, not its parts). `name` is ignored for the kinds a pack holds once (rules, branding,
 * templates, models).
 */
export function packItem(record, kind, name) {
  if (!record || record.skip || !Object.hasOwn(READERS, kind)) return null;
  const entry = (id) => record.contributes.find((item) => item.kind === id)?.path;
  const found = READERS[kind]({ dir: record.dir, artifacts: packArtifacts(record), entry }, name);
  return found ? { pack: record.id, kind, name: name || kind, ...found } : null;
}
