// Presets (docs/SPEC.md, "Presets"): a named starting point a pack ships, `cairn.preset/1`. A preset
// is read by the CLI only (load `never`): it never reaches a model's context. Applying one only adds
// packs (the same plan as `cairn pack enable`) and optionally sets a model preset; what it changed is
// recorded in `config.preset`, so `cairn preset revert` undoes exactly that change set.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findSecretCategory } from './brain/secrets.mjs';
import { BUILTIN_PRESETS, mergeModelsPatch, validateModelsConfig } from './config/models.mjs';
import { readUserConfig, withUserConfigLock, writeUserConfig } from './config/user-config.mjs';
import { assertPolicyAllows } from './policy/org.mjs';
import {
  BASE_PACK, PackError, dependencyView, getPacksRoot, packArtifacts, packSelection, packToggle, readPackRecords,
} from './packs.mjs';
import { formatQualifiedId, isValidArtifactName, parseQualifiedId } from './spec/ids.mjs';
import { compareLayers } from './spec/layers.mjs';
import { enablePlan } from './spec/requires.mjs';
import { parseVersion } from './spec/semver.mjs';
import { parseJson } from './fs/json.mjs';

export const PRESET_SCHEMA = 'cairn.preset/1';
export const MAX_PRESET_BYTES = 8 * 1024;
export const PRESET_RULE = 'preset-ref';
// Fields Cairn reads. The other fields of the design (template defaults, hub layout, onboarding steps,
// connections, MCP configuration) have nothing to act on yet: they are reported as not read.
export const PRESET_FIELDS = Object.freeze(['schema', 'name', 'title', 'for', 'version', 'packs', 'models', 'brain', 'agents']);
export const PRESET_FIELDS_NOT_READ = Object.freeze(['templates', 'hub', 'onboarding', 'connections', 'mcp']);

// Brain templates: read from `brain-templates/<id>/template.json` when this checkout ships them,
// else the ids Cairn's templates use (base, work, life, product). Only displayed: a preset never creates a brain.
const BRAIN_TEMPLATES_ROOT = fileURLToPath(new URL('../brain-templates/', import.meta.url));
const KNOWN_BRAIN_TEMPLATES = Object.freeze(['base', 'life', 'product', 'work']);
export function brainTemplateIds(root = BRAIN_TEMPLATES_ROOT) {
  if (!existsSync(root)) return [...KNOWN_BRAIN_TEMPLATES];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(root, entry.name, 'template.json')))
    .map(({ name }) => name).sort();
}

const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.trim() !== '' && value.length <= 400 && !/[\u0000-\u001f]/.test(value);

// The preset files a pack record contributes: [{ file, label }] (a file, or every *.json of a folder).
function presetFiles(record) {
  const entry = record.contributes?.find(({ kind }) => kind === 'preset');
  if (!entry) return { files: [], problems: [] };
  const target = join(record.dir, entry.path);
  if (!existsSync(target)) return { files: [], problems: [`presets points at ${entry.path}, which is missing`] };
  if (entry.form === 'file') return { files: [{ file: target, label: entry.path }], problems: [] };
  const files = readdirSync(target).filter((name) => name.endsWith('.json')).sort((a, b) => a.localeCompare(b))
    .map((name) => ({ file: join(target, name), label: `${entry.path}${name}` }));
  return { files, problems: [] };
}

/**
 * Checks one preset file. `pack` and `layer` are the contributing pack's; `records` are the packs a
 * reference may name (id, layer, version, requires, artifacts). `unknownPack` is the severity of a
 * reference to a pack that is not installed (an external pack may name one added later).
 * @returns {Array<{rule: 'preset-ref', severity: 'error'|'warn'|'info', message: string}>}
 */
export function checkPreset({ text, stem, pack, layer, records, unknownPack = 'error' }) {
  const findings = [];
  const add = (severity, message) => findings.push({ rule: PRESET_RULE, severity, message });
  const bytes = Buffer.byteLength(text);
  if (bytes > MAX_PRESET_BYTES) add('error', `The preset is ${bytes} bytes; the limit is ${MAX_PRESET_BYTES}.`);
  const secret = text.split(/\r?\n/).map(findSecretCategory).find(Boolean);
  if (secret) add('error', `The preset looks like it contains a ${secret}; a preset never holds a secret.`);
  let value;
  try { value = parseJson(text.replace(/^﻿/, '')); } catch (error) {
    add('error', `The preset is not valid JSON: ${error.message}`);
    return findings;
  }
  if (!isObject(value)) { add('error', 'The preset must be a JSON object.'); return findings; }
  if (value.schema !== PRESET_SCHEMA) add('error', `"schema" must be "${PRESET_SCHEMA}".`);
  if (!isValidArtifactName(value.name)) add('error', `"name" ${JSON.stringify(value.name)} must be a kebab-case name.`);
  else if (stem !== undefined && value.name !== stem) add('error', `"name" is "${value.name}" but the file is ${stem}.json; they must match.`);
  for (const key of ['title', 'for']) if (!isText(value[key])) add('error', `"${key}" must be one line of text.`);
  if (!parseVersion(value.version)) add('error', `"version" ${JSON.stringify(value.version)} must be a semantic version.`);
  for (const key of Object.keys(value)) {
    if (key.startsWith('x-') || PRESET_FIELDS.includes(key)) continue;
    if (PRESET_FIELDS_NOT_READ.includes(key)) add('info', `"${key}" is not read yet by this version of Cairn; it is kept and ignored.`);
    else add('warn', `Unknown field "${key}"; it is ignored.`);
  }

  const byId = new Map(records.map((record) => [record.id, record]));
  const enable = [];
  if (value.packs !== undefined) {
    if (!isObject(value.packs)) add('error', '"packs" must be an object with "enable".');
    else {
      for (const key of Object.keys(value.packs)) {
        if (key === 'enable') continue;
        add('error', key === 'disable'
          ? `A preset only adds packs; it never disables one (and never ${BASE_PACK}, which is always on).`
          : `"packs.${key}" is not a preset field; use "packs.enable".`);
      }
      if (value.packs.enable !== undefined && (!Array.isArray(value.packs.enable) || value.packs.enable.some((id) => typeof id !== 'string'))) {
        add('error', '"packs.enable" must be an array of pack ids.');
      } else enable.push(...new Set(value.packs.enable ?? []));
    }
  }
  const view = dependencyView(records.filter((record) => !record.skip));
  for (const id of enable) {
    const target = byId.get(id);
    if (!target) { add(unknownPack, `"packs.enable" names ${id}, which is not installed.`); continue; }
    if (target.skip) { add('error', `"packs.enable" names ${id}, which cannot load (${target.skipRules.join(', ')}).`); continue; }
    if (layer && compareLayers(target.layer, layer) > 0) add('error', `A ${layer} preset cannot enable ${id} from the later ${target.layer} layer.`);
    const plan = enablePlan(id, view, new Set([BASE_PACK]));
    for (const problem of plan.problems) add(problem.rule === 'pack-unknown' ? unknownPack : 'error', `"packs.enable" names ${id}, whose requirements cannot be met: ${problem.message}`);
  }

  if (value.models !== undefined) {
    if (typeof value.models !== 'string' || !Object.hasOwn(BUILTIN_PRESETS, value.models)) {
      add('error', `"models" ${JSON.stringify(value.models)} must name a built-in model preset (${Object.keys(BUILTIN_PRESETS).join(', ')}).`);
    }
  }
  if (value.brain !== undefined) {
    const templates = brainTemplateIds();
    if (!isObject(value.brain) || Object.keys(value.brain).some((key) => key !== 'template')) add('error', '"brain" must be an object with "template" only.');
    else if (!templates.includes(value.brain.template)) add('error', `"brain.template" ${JSON.stringify(value.brain.template)} must be a brain template (${templates.join(', ')}).`);
  }
  if (value.agents !== undefined) {
    if (!isObject(value.agents) || Object.keys(value.agents).some((key) => key !== 'highlight')
      || !Array.isArray(value.agents.highlight) || value.agents.highlight.some((name) => typeof name !== 'string')) {
      add('error', '"agents" must be an object with "highlight", an array of agent names.');
    } else {
      // An agent a highlight names comes from the base pack, the pack itself or a pack the preset enables.
      const reach = new Set([BASE_PACK, pack, ...enable]);
      for (const id of enable) for (const required of enablePlan(id, view, new Set()).add) reach.add(required);
      const agents = new Set([...reach].flatMap((id) => byId.get(id)?.artifacts?.agents?.map(({ name }) => name) ?? []));
      for (const name of value.agents.highlight) {
        if (!agents.has(name)) add('error', `"agents.highlight" names ${name}, which no pack of this preset defines (${[...reach].sort().join(', ')}).`);
      }
    }
  }
  return findings;
}

// Records with their artifacts, for reference checks (agents of a highlight).
const withArtifacts = (records) => records.map((record) => (record.skip ? record : { ...record, artifacts: packArtifacts(record) }));

/**
 * Every preset the installed packs ship (skipped packs contribute none), as
 * { id: '<pack>:<name>', pack, name, file, preset, findings }. `preset` is null when the file is unreadable.
 */
export function listPresets({ home, root = getPacksRoot(), records } = {}) {
  const all = withArtifacts((records ?? readPackRecords({ root, home })).filter((record) => !record.skipRules?.includes('pack-id-taken')));
  const presets = [];
  for (const record of all) {
    if (record.skip) continue;
    const { files, problems } = presetFiles(record);
    for (const problem of problems) presets.push({ id: null, pack: record.id, name: null, file: null, preset: null, findings: [{ rule: PRESET_RULE, severity: 'error', message: problem }] });
    for (const { file, label } of files) {
      const stem = basename(file, '.json');
      const text = readFileSync(file, 'utf8');
      const findings = checkPreset({ text, stem, pack: record.id, layer: record.layer, records: all });
      let preset = null;
      try { preset = parseJson(text.replace(/^﻿/, '')); } catch { preset = null; }
      const name = isValidArtifactName(stem) ? stem : null;
      presets.push({ id: name ? formatQualifiedId(record.id, name) : null, pack: record.id, name, file: `packs/${record.id}/${label}`, path: file, preset, findings });
    }
  }
  return presets.sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

/** The lint findings of the presets of one pack folder (`cairn lint`, `cairn check`, `cairn pack validate`). */
export function packPresetFindings({ dir, pack, layer, records, unknownPack = 'error' }) {
  const record = { id: pack, dir, contributes: [] };
  const manifest = (() => { try { return parseJson(readFileSync(join(dir, 'pack.json'), 'utf8').replace(/^﻿/, '')); } catch { return null; } })();
  const path = manifest?.contributes?.presets;
  if (typeof path !== 'string') return [];
  record.contributes = [{ kind: 'preset', path, form: path.endsWith('/') ? 'folder' : 'file' }];
  const { files, problems } = presetFiles(record);
  const findings = problems.map((message) => ({ rule: PRESET_RULE, severity: 'error', file: `${pack}/${path}`, message }));
  const known = withArtifacts(records);
  for (const { file, label } of files) {
    const text = readFileSync(file, 'utf8');
    for (const finding of checkPreset({ text, stem: basename(file, '.json'), pack, layer, records: known, unknownPack })) {
      findings.push({ ...finding, file: `${pack}/${label}` });
    }
  }
  return findings;
}

/** A preset by `<pack>:<name>`, or by bare name when only one pack ships it. Throws a PackError otherwise. */
export function findPreset(reference, { home, records } = {}) {
  const presets = listPresets({ home, records });
  const qualified = parseQualifiedId(reference);
  const matches = qualified
    ? presets.filter(({ pack, name }) => pack === qualified.pack && name === qualified.name)
    : presets.filter(({ name }) => name === reference);
  if (matches.length === 0) throw new PackError('preset-unknown', `Unknown preset: ${reference}. \`cairn preset list\` shows the presets of the installed packs.`);
  if (matches.length > 1) throw new PackError('preset-ambiguous', `Preset ${reference} is shipped by ${matches.map(({ pack }) => pack).join(' and ')}; name one: ${matches.map(({ id }) => id).join(', ')}.`);
  return matches[0];
}

const ownCopy = (value) => (value === undefined ? undefined : parseJson(JSON.stringify(value)));

/**
 * What applying a preset changes on a Cairn home, without writing: the packs it adds (requirements
 * included, the `cairn pack enable` plan), the model preset it sets, and the config to write.
 * Refuses (PackError) when the preset has errors, when another preset is recorded (revert it first),
 * or when enabling a pack is refused.
 */
export function planPreset(reference, { home } = {}) {
  const entry = findPreset(reference, { home });
  const errors = entry.findings.filter(({ severity }) => severity === 'error');
  if (errors.length > 0 || !entry.preset) {
    throw new PackError('preset-invalid', `Refused: preset ${entry.id} is not valid: ${errors.map(({ message }) => message).join(' ')}`, errors);
  }
  const preset = entry.preset;
  const original = readUserConfig({ home });
  let config = { ...original };
  if (isObject(config.preset)) {
    const same = config.preset.id === entry.id;
    const error = new PackError('preset-applied', same
      ? `Preset ${entry.id} is already applied. \`cairn preset revert\` undoes it.`
      : `Preset ${config.preset.id} is applied. Run \`cairn preset revert\` first, then apply ${entry.id}.`);
    // The same preset at the same version: re-running the command has nothing to do (the CLI exits 0).
    error.alreadyApplied = same && config.preset.version === preset.version ? { id: entry.id, version: preset.version } : null;
    throw error;
  }
  const before = packSelection({ home, config }).names;
  const packsWereSet = Object.hasOwn(config, 'packs');
  const warnings = [];
  for (const name of preset.packs?.enable ?? []) {
    if (packSelection({ home, config }).names.includes(name)) continue;
    const plan = packToggle({ home, name, enabled: true, config });
    config = plan.config;
    warnings.push(...plan.warnings.map(({ rule, message }) => ({ rule, message })));
  }
  const after = packSelection({ home, config }).names;
  const added = after.filter((name) => !before.includes(name));
  const changeSet = { packs: { added, wereSet: packsWereSet, ...(packsWereSet ? { before: ownCopy(original.packs) } : {}) } };
  let models = null;
  if (typeof preset.models === 'string') {
    let current;
    try { current = validateModelsConfig(config.models); } catch (error) {
      throw new PackError('preset-models', `Refused: the current "models" config is not valid (${error.message}); fix it with \`cairn team model\` first.`);
    }
    if (current.activePreset !== preset.models) {
      models = { from: current.activePreset, to: preset.models };
      changeSet.models = { wereSet: Object.hasOwn(config, 'models'), before: ownCopy(config.models), after: preset.models };
      config = { ...config, models: mergeModelsPatch(current, { preset: preset.models }) };
    }
  }
  if (!packsWereSet && added.length === 0) delete config.packs;
  const record = { id: entry.id, version: preset.version, changeSet };
  // An organisation policy (core/policy/org.mjs) refuses a preset that would break it, with its reason.
  assertPolicyAllows({ home, before: original, after: { ...config, preset: record }, action: `applying preset ${entry.id}` });
  return {
    id: entry.id,
    title: preset.title,
    for: preset.for,
    version: preset.version,
    packs: { before, after, added },
    models,
    brain: preset.brain?.template ? { template: preset.brain.template, command: `cairn init --template ${preset.brain.template}` } : null,
    highlight: preset.agents?.highlight ?? [],
    notRead: Object.keys(preset).filter((key) => PRESET_FIELDS_NOT_READ.includes(key)),
    warnings,
    changed: added.length > 0 || models !== null,
    config: { ...config, preset: record },
  };
}

/** Applies a preset: writes the planned config (packs, models, `preset`). Returns the plan without `config`. */
export function applyPreset(reference, { home } = {}) {
  return withUserConfigLock({ home }, () => {
    const { config, ...plan } = planPreset(reference, { home });
    writeUserConfig(config, { home });
    return plan;
  });
}

const sameList = (left, right) => left.length === right.length && [...left].sort().every((item, index) => item === [...right].sort()[index]);

/**
 * Undoes the change set `config.preset` recorded: disables the packs the preset added (refused while
 * a pack outside the change set requires one), restores the models config it replaced when it is
 * still the preset's, and removes `config.preset`. `dryRun` returns the plan without writing.
 */
export function revertPreset({ home, dryRun = false } = {}) {
  return dryRun ? revertPresetPlan({ home, dryRun }) : withUserConfigLock({ home }, () => revertPresetPlan({ home, dryRun }));
}

function revertPresetPlan({ home, dryRun }) {
  const original = readUserConfig({ home });
  const recorded = original.preset;
  if (!isObject(recorded) || typeof recorded.id !== 'string') throw new PackError('preset-none', 'No preset is applied: nothing to revert.');
  const changeSet = isObject(recorded.changeSet) ? recorded.changeSet : {};
  let config = { ...original };
  const removed = [];
  const notes = [];
  const added = Array.isArray(changeSet.packs?.added) ? changeSet.packs.added : [];
  const enabled = () => packSelection({ home, config }).names;
  // Dependents first: a pack the preset added for another one goes after it.
  for (const name of [...added].reverse()) {
    if (!enabled().includes(name)) { notes.push(`${name} is already disabled.`); continue; }
    const plan = packToggle({ home, name, enabled: false, config });
    config = plan.config;
    removed.push(name);
  }
  if (changeSet.packs?.wereSet === false) {
    const defaults = packSelection({ home, config: {} }).names;
    if (sameList(enabled(), defaults)) delete config.packs;
  } else if (Array.isArray(changeSet.packs?.before) && sameList(enabled(), packSelection({ home, config: { packs: changeSet.packs.before } }).names)) {
    config.packs = changeSet.packs.before;
  }
  let models = null;
  if (isObject(changeSet.models)) {
    if (config.models?.activePreset === changeSet.models.after) {
      models = { from: changeSet.models.after, to: changeSet.models.before?.activePreset ?? null };
      if (changeSet.models.wereSet) config.models = changeSet.models.before;
      else delete config.models;
    } else notes.push(`The model preset was changed after ${recorded.id} was applied; it is left as it is.`);
  }
  delete config.preset;
  if (!dryRun) writeUserConfig(config, { home });
  return { id: recorded.id, version: recorded.version ?? null, dryRun, removed, models, notes, packs: enabled() };
}

/** The preset recorded in the config of a Cairn home, or null. */
export function appliedPreset({ home } = {}) {
  try {
    const value = readUserConfig({ home }).preset;
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}
