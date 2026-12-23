// Organisation policy (docs/SPEC.md, "Organisation policy"): an org pack, one whose org layer its user
// granted (`cairn pack add --org`) or that Cairn ships as an org pack, may ship `policy.json`
// (`cairn.org-policy/1`) at its root. The policy says which packs are allowed, required or forbidden,
// which models each tool may run or the highest tier, which presets one must have applied, and the
// lowest Cairn version. It applies while the org pack is installed and loads, enabled or not: disabling
// the pack does not lift it, removing the pack does. Only org packs may declare a policy: a policy.json
// in any other pack is ignored and reported (`org-policy-not-org`), never applied.
//
// `cairn policy` shows the effective policy and every violation of the current config; `cairn pack
// enable|disable`, `cairn preset apply` and `cairn team model set-*` refuse a change that adds a
// violation, with the policy's reason; `cairn doctor` and `cairn check` report the violations.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readUserConfig } from '../config/user-config.mjs';
import { MODEL_TOOLS, TIERS, agentModel, defaultModelsConfig, effectiveTier, validateModelsConfig } from '../config/models.mjs';
import { withPackModels } from '../config/pack-models.mjs';
import { cairnHome } from '../install/state.mjs';
import {
  BASE_PACK, PackError, packSelection, readPackRecords, selectedPackAgents, selectedPackModels, withPacksHome, withPlannedChoices,
} from '../packs.mjs';
import { PERSONAL_PACK } from '../personal/pack.mjs';
import { compareVersions, parseVersion } from '../spec/semver.mjs';
import { currentVersion } from '../version.mjs';
import { parseJson } from '../fs/json.mjs';

export const ORG_POLICY_SCHEMA = 'cairn.org-policy/1';
export const POLICY_FILE = 'policy.json';
const MAX_POLICY_BYTES = 64 * 1024;
const MAX_REASON = 500;
const PACK_ID = /^[a-z][a-z0-9-]{0,63}$/;
const PRESET_ID = /^[a-z][a-z0-9-]{0,63}(:[a-z][a-z0-9-]{0,63})?$/;
const SECTIONS = Object.freeze({
  packs: ['allowed', 'required', 'forbidden', 'reason'],
  models: ['maxTier', 'allowed', 'reason'],
  presets: ['required', 'reason'],
  cairn: ['minVersion', 'reason'],
});

const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * Checks a parsed policy.json: `{ policy, problems }`. `policy` is null when there is any problem (a
 * policy that cannot be read whole is not half-applied: the problem is an error finding instead).
 */
export function checkPolicy(value) {
  const problems = [];
  const reasonOk = (reason, label) => {
    if (reason !== undefined && (typeof reason !== 'string' || !reason.trim() || reason.length > MAX_REASON)) problems.push(`${label} must be a non-empty string of at most ${MAX_REASON} characters`);
  };
  const ids = (list, label, pattern) => {
    if (list === undefined) return;
    if (!Array.isArray(list) || list.some((item) => typeof item !== 'string' || !pattern.test(item))) problems.push(`${label} must be a list of ids`);
  };
  if (!isObject(value)) return { policy: null, problems: ['policy.json must be a JSON object'] };
  if (value.schema !== ORG_POLICY_SCHEMA) problems.push(`"schema" must be "${ORG_POLICY_SCHEMA}"`);
  for (const key of Object.keys(value)) {
    if (!['schema', 'reason', ...Object.keys(SECTIONS)].includes(key) && !key.startsWith('x-')) problems.push(`unknown key "${key}"`);
  }
  reasonOk(value.reason, 'reason');
  for (const [section, keys] of Object.entries(SECTIONS)) {
    const body = value[section];
    if (body === undefined) continue;
    if (!isObject(body)) { problems.push(`${section} must be an object`); continue; }
    for (const key of Object.keys(body)) if (!keys.includes(key)) problems.push(`${section}: unknown key "${key}"`);
    reasonOk(body.reason, `${section}.reason`);
  }
  ids(value.packs?.allowed, 'packs.allowed', PACK_ID);
  ids(value.packs?.required, 'packs.required', PACK_ID);
  ids(value.packs?.forbidden, 'packs.forbidden', PACK_ID);
  const listed = (list) => (Array.isArray(list) ? list : []);
  const both = listed(value.packs?.required).filter((id) => listed(value.packs?.forbidden).includes(id));
  if (both.length > 0) problems.push(`packs ${both.join(', ')} are both required and forbidden`);
  ids(value.presets?.required, 'presets.required', PRESET_ID);
  if (value.models?.maxTier !== undefined && !TIERS.includes(value.models.maxTier)) problems.push(`models.maxTier must be one of ${TIERS.join(', ')}`);
  if (value.models?.allowed !== undefined) {
    if (!isObject(value.models.allowed)) problems.push('models.allowed must be an object keyed by tool');
    else {
      for (const [tool, list] of Object.entries(value.models.allowed)) {
        if (!MODEL_TOOLS.includes(tool)) problems.push(`models.allowed: unknown tool "${tool}" (expected ${MODEL_TOOLS.join(', ')})`);
        if (!Array.isArray(list) || list.some((id) => typeof id !== 'string' || !id.trim() || id.length > 200)) problems.push(`models.allowed.${tool} must be a list of model ids`);
      }
    }
  }
  if (value.cairn?.minVersion !== undefined && (typeof value.cairn.minVersion !== 'string' || !parseVersion(value.cairn.minVersion))) {
    problems.push('cairn.minVersion must be a version (for example 0.12.0)');
  }
  return { policy: problems.length === 0 ? value : null, problems };
}

function readPolicyFile(path) {
  const text = readFileSync(path, 'utf8').replace(/^﻿/, '');
  if (Buffer.byteLength(text) > MAX_POLICY_BYTES) return { policy: null, problems: [`policy.json is over ${MAX_POLICY_BYTES} bytes`] };
  let value;
  try { value = parseJson(text); } catch (error) { return { policy: null, problems: [`policy.json is not valid JSON: ${error.message}`] }; }
  return checkPolicy(value);
}

/** Findings for one pack folder (`cairn pack validate`): a policy in a non-org pack, or an invalid one. */
export function packPolicyFindings(dir, { layer }) {
  const path = join(dir, POLICY_FILE);
  if (!existsSync(path)) return [];
  if (layer !== 'org') {
    return [{ rule: 'org-policy-not-org', severity: 'warn', file: POLICY_FILE, message: 'policy.json is ignored: only an organisation pack (added with `cairn pack add --org`) may declare a policy.' }];
  }
  const { problems } = readPolicyFile(path);
  return problems.map((problem) => ({ rule: 'org-policy-invalid', severity: 'error', file: POLICY_FILE, message: `policy.json: ${problem}.` }));
}

/**
 * The policies of the installed packs: `{ policies: [{pack, policy}], findings }`. Only a pack whose
 * layer is org and that loads contributes one; any other pack's policy.json, and an org policy that
 * is not valid, is a finding (and is not applied).
 */
export function readPolicies({ home } = {}) {
  const root = cairnHome(home);
  return withPacksHome(root, () => {
    const policies = [];
    const findings = [];
    for (const record of readPackRecords({ home: root })) {
      const path = join(record.dir, POLICY_FILE);
      if (!existsSync(path)) continue;
      if (record.layer !== 'org') {
        findings.push({ rule: 'org-policy-not-org', severity: 'warn', pack: record.id, message: `Pack ${record.id} ships policy.json but is not an organisation pack; its policy is ignored. Only a pack added with \`cairn pack add --org\` may declare one.` });
        continue;
      }
      if (record.skip) {
        findings.push({ rule: 'org-policy-not-loaded', severity: 'warn', pack: record.id, message: `The policy of org pack ${record.id} is not applied: the pack does not load (${record.skipRules.join(', ')}).` });
        continue;
      }
      let read;
      try { read = readPolicyFile(path); } catch (error) { read = { policy: null, problems: [`cannot be read (${error.code ?? error.message})`] }; }
      if (!read.policy) {
        findings.push({ rule: 'org-policy-invalid', severity: 'error', pack: record.id, message: `The policy of org pack ${record.id} is not applied: ${read.problems.join('; ')}.` });
        continue;
      }
      policies.push({ pack: record.id, policy: read.policy });
    }
    return { policies, findings };
  });
}

const reasonOf = (policy, section) => policy[section]?.reason ?? policy.reason ?? null;

function modelsOf(config) {
  try { return validateModelsConfig(config.models); } catch { return defaultModelsConfig(); }
}

/**
 * Every violation of `policies` by `config` (default: the config file of `home`):
 * `[{pack, rule, subject, message, reason}]`, sorted. Rules: `policy-pack-forbidden`,
 * `policy-pack-not-allowed`, `policy-pack-required`, `policy-model-tier`, `policy-model-not-allowed`,
 * `policy-preset-required`, `policy-cairn-version`.
 */
export function policyViolations(options = {}) {
  // A config not written yet is judged with the agents and modules it chooses, not with those of the file.
  return options.config ? withPlannedChoices(options.config, () => violationsOf(options)) : violationsOf(options);
}

function violationsOf({ home, config, policies, version = currentVersion() }) {
  const root = cairnHome(home);
  return withPacksHome(root, () => {
    const list = policies ?? readPolicies({ home: root }).policies;
    if (list.length === 0) return [];
    const current = config ?? readUserConfig({ home: root });
    const enabled = packSelection({ home: root, config: current }).names;
    const owners = new Set(list.map(({ pack }) => pack));
    const models = withPackModels(modelsOf(current), selectedPackModels(enabled));
    const agents = selectedPackAgents(enabled);
    const violations = [];
    for (const { pack, policy } of list) {
      const add = (section, rule, subject, message) => violations.push({ pack, rule, subject, message, reason: reasonOf(policy, section) });
      const packs = policy.packs ?? {};
      for (const id of enabled) {
        if ((packs.forbidden ?? []).includes(id)) add('packs', 'policy-pack-forbidden', id, `Pack ${id} is forbidden.`);
        else if (packs.allowed && !packs.allowed.includes(id) && id !== BASE_PACK && id !== PERSONAL_PACK && !owners.has(id)) {
          add('packs', 'policy-pack-not-allowed', id, `Pack ${id} is not in the allowed list (${packs.allowed.join(', ')}).`);
        }
      }
      for (const id of packs.required ?? []) if (!enabled.includes(id)) add('packs', 'policy-pack-required', id, `Pack ${id} is required and not enabled.`);
      const max = policy.models?.maxTier;
      for (const agent of agents) {
        const tier = effectiveTier(agent.name, agent.tier, models);
        if (max && tier && TIERS.indexOf(tier) > TIERS.indexOf(max)) add('models', 'policy-model-tier', agent.name, `Agent ${agent.name} uses tier ${tier}, above the maximum ${max}.`);
        for (const [tool, allowed] of Object.entries(policy.models?.allowed ?? {})) {
          // No model rendered means the tool's own default, which Cairn does not know: not checked.
          const model = agentModel(tool, agent.name, tier, models);
          if (model && !allowed.includes(model)) add('models', 'policy-model-not-allowed', `${agent.name}/${tool}`, `Agent ${agent.name} runs ${model} on ${tool}, which is not in the allowed models (${allowed.join(', ')}).`);
        }
      }
      const presets = policy.presets?.required ?? [];
      const applied = isObject(current.preset) ? current.preset.id : null;
      // A required `name` matches the preset `<pack>:name` of any pack; `<pack>:name` matches only itself.
      const matches = (required) => required === applied || (!required.includes(':') && typeof applied === 'string' && applied.split(':')[1] === required);
      if (presets.length > 0 && !presets.some(matches)) {
        // The subject is the applied preset, so applying another preset that is not required is a new violation.
        add('presets', 'policy-preset-required', applied ?? 'none', `${presets.length > 1 ? `One of the presets ${presets.join(', ')}` : `Preset ${presets[0]}`} must be applied (${applied ? `${applied} is applied` : 'none is applied'}).`);
      }
      const min = policy.cairn?.minVersion;
      if (min && parseVersion(version) && compareVersions(parseVersion(version), parseVersion(min)) < 0) {
        add('cairn', 'policy-cairn-version', version, `Cairn ${version} is older than the minimum ${min}; update Cairn.`);
      }
    }
    const key = (item) => `${item.pack}\u0000${item.rule}\u0000${item.subject}`;
    return violations.sort((left, right) => (key(left) < key(right) ? -1 : key(left) > key(right) ? 1 : 0));
  });
}

/** The full policy report `cairn policy` prints: policies, violations of the current config, findings. */
export function policyReport({ home } = {}) {
  const { policies, findings } = readPolicies({ home });
  const violations = policyViolations({ home, policies });
  return { schema: ORG_POLICY_SCHEMA, policies, violations, findings };
}

/**
 * Refuses (PackError `policy-refused`) a config change that adds a violation `before` did not have.
 * A violation the current config already has does not block an unrelated change.
 */
export function assertPolicyAllows({ home, before, after, action }) {
  const { policies } = readPolicies({ home });
  if (policies.length === 0) return;
  const key = (item) => `${item.pack}\u0000${item.rule}\u0000${item.subject}`;
  const existing = new Set(policyViolations({ home, config: before ?? readUserConfig({ home: cairnHome(home) }), policies }).map(key));
  const added = policyViolations({ home, config: after, policies }).filter((item) => !existing.has(key(item)));
  if (added.length === 0) return;
  const lines = added.map((item) => `${item.message} (org policy of ${item.pack}${item.reason ? `: ${item.reason}` : ''})`);
  throw new PackError('policy-refused', `Refused: ${action} would break the organisation policy. ${lines.join(' ')}`, added);
}
