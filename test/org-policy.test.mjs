// Organisation policy (core/policy/org.mjs): only an org pack declares it; violations are listed;
// pack enable, preset apply and team model set-* refuse a change that breaks it, with its reason.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { main } from '../cli/bin/cairn.mjs';
import { doctorReport } from '../core/doctor.mjs';
import { addPack } from '../core/pack-source/add.mjs';
import { scaffoldPack } from '../core/pack-source/scaffold.mjs';
import { validatePack } from '../core/pack-source/validate.mjs';
import { setPackEnabled, withPacksHome } from '../core/packs.mjs';
import { ORG_POLICY_SCHEMA, checkPolicy, policyReport, policyViolations, readPolicies } from '../core/policy/org.mjs';
import { planPreset } from '../core/presets.mjs';
import { policyCheckFindings } from '../core/check/check.mjs';

const REASON = 'Acme security review 2026-11';
const POLICY = {
  schema: ORG_POLICY_SCHEMA,
  reason: REASON,
  packs: { required: ['acme-org'], forbidden: ['life', 'creative'] },
  models: { maxTier: 'standard', allowed: { kiro: ['k-standard', 'k-light'] }, reason: 'Only the approved Kiro models' },
  presets: { required: ['developer'] },
  cairn: { minVersion: '0.1.0' },
};

const temporary = (t, name) => {
  const dir = mkdtempSync(join(tmpdir(), `cairn-${name}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

function packWithPolicy(t, id, policy, { org = false } = {}) {
  const dir = scaffoldPack({ id, dir: join(temporary(t, 'policy-pack'), id), kinds: ['skills'] }).path;
  if (org) {
    const manifest = JSON.parse(readFileSync(join(dir, 'pack.json'), 'utf8'));
    writeFileSync(join(dir, 'pack.json'), `${JSON.stringify({ ...manifest, layer: 'org' }, null, 2)}\n`);
  }
  writeFileSync(join(dir, 'policy.json'), `${JSON.stringify(policy, null, 2)}\n`);
  return dir;
}

// A Cairn home with core and dev enabled, the org pack acme-org (added with --org, not enabled) and a
// contribution pack river-tools that also ships a policy.json (ignored, reported).
function homeWithPolicy(t, policy = POLICY) {
  const home = join(temporary(t, 'policy-home'), '.cairn');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ packs: ['core', 'dev'] }));
  addPack({ home, source: packWithPolicy(t, 'acme-org', policy, { org: true }), org: true });
  addPack({ home, source: packWithPolicy(t, 'river-tools', { schema: ORG_POLICY_SCHEMA, packs: { forbidden: ['dev'] } }) });
  return home;
}

async function quiet(args) {
  const out = [];
  const err = [];
  const { log, error } = console;
  console.log = (text) => out.push(String(text));
  console.error = (text) => err.push(String(text));
  try { return { code: await main(args), out: out.join('\n'), err: err.join('\n') }; } finally { console.log = log; console.error = error; }
}

const config = (home) => JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));

test('policy.json schema: unknown keys, bad tiers, tools, versions and contradictions are problems', () => {
  assert.deepEqual(checkPolicy(POLICY).problems, []);
  const problems = checkPolicy({
    schema: 'cairn.org-policy/2', extra: 1, packs: { required: ['a'], forbidden: ['a'], other: [] },
    models: { maxTier: 'huge', allowed: { cursor: ['x'] } }, cairn: { minVersion: 'soon' },
  }).problems.join('\n');
  for (const text of ['"schema" must be', 'unknown key "extra"', 'packs: unknown key "other"', 'both required and forbidden', 'maxTier', 'unknown tool "cursor"', 'minVersion']) {
    assert.ok(problems.includes(text), text);
  }
  assert.equal(checkPolicy({ ...POLICY, 'x-note': 'kept' }).policy !== null, true);
});

test('only an org pack declares a policy: a contribution pack\'s policy.json is ignored with a finding', (t) => {
  const home = homeWithPolicy(t);
  const { policies, findings } = readPolicies({ home });
  assert.deepEqual(policies.map(({ pack }) => pack), ['acme-org']);
  assert.deepEqual(findings.map(({ rule, pack }) => `${rule}:${pack}`), ['org-policy-not-org:river-tools']);
  // The same rule in the pack contract (`cairn pack validate`), and an invalid org policy is an error.
  const contribution = validatePack(packWithPolicy(t, 'plain-pack', POLICY));
  assert.ok(contribution.findings.some(({ rule, severity }) => rule === 'org-policy-not-org' && severity === 'warn'));
  const invalid = validatePack(packWithPolicy(t, 'bad-org', { schema: ORG_POLICY_SCHEMA, packs: 'all' }, { org: true }), { layer: 'org' });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.findings.some(({ rule }) => rule === 'org-policy-invalid'));
  assert.equal(validatePack(packWithPolicy(t, 'good-org', POLICY, { org: true }), { layer: 'org' }).ok, true);
});

test('cairn policy lists the effective policy and every violation of the current config', async (t) => {
  const home = homeWithPolicy(t);
  const violations = policyViolations({ home });
  const keys = violations.map(({ rule, subject }) => `${rule}:${subject}`);
  assert.deepEqual(keys, [
    'policy-model-tier:coach', 'policy-model-tier:planner', 'policy-pack-required:acme-org', 'policy-preset-required:none',
  ]);
  assert.ok(violations.every(({ pack, reason }) => pack === 'acme-org' && reason));
  assert.equal(violations.find(({ rule }) => rule === 'policy-model-tier').reason, 'Only the approved Kiro models');
  assert.equal(violations.find(({ rule }) => rule === 'policy-pack-required').reason, REASON);
  // A forbidden pack, a model outside the allowed list and a too-recent minimum version are listed too.
  const more = policyViolations({
    home, version: '0.0.9',
    config: { packs: ['core', 'dev', 'creative'], models: { tierOverrides: {}, agentModels: { qa: { kiro: 'k-other' } } } },
  }).map(({ rule, subject }) => `${rule}:${subject}`);
  for (const key of ['policy-pack-forbidden:creative', 'policy-model-not-allowed:qa/kiro', 'policy-cairn-version:0.0.9']) assert.ok(more.includes(key), key);

  const json = await quiet(['policy', '--json', '--home', home]);
  assert.equal(json.code, 1);
  const report = JSON.parse(json.out);
  assert.equal(report.schema, ORG_POLICY_SCHEMA);
  assert.equal(report.violations.length, 4);
  assert.equal(report.findings[0].rule, 'org-policy-not-org');
  const text = await quiet(['policy', '--home', home]);
  assert.match(text.out, /Policy of acme-org: Acme security review/);
  assert.match(text.out, /4 violation\(s\)/);
});

test('pack enable, preset apply and team model set-* refuse a change that breaks the policy, with its reason', async (t) => {
  const home = homeWithPolicy(t);
  const before = readFileSync(join(home, 'config.json'), 'utf8');
  withPacksHome(home, () => {
    assert.throws(() => setPackEnabled({ home, name: 'creative', enabled: true }),
      (error) => error.code === 'policy-refused' && /Pack creative is forbidden/.test(error.message) && error.message.includes(REASON));
    // The preset `life` enables the forbidden pack life.
    assert.throws(() => planPreset('life', { home }), (error) => error.code === 'policy-refused' && /Pack life is forbidden/.test(error.message));
    // A preset that is not one of the required presets is refused too; the required one goes through.
    assert.throws(() => planPreset('manager', { home }), (error) => error.code === 'policy-refused' && /Preset developer must be applied \(core:manager is applied\)/.test(error.message));
    assert.equal(planPreset('developer', { home }).id, 'core:developer');
  });
  const enable = await quiet(['pack', 'enable', 'creative', '--dry-run', '--home', home]);
  assert.equal(enable.code, 1);
  assert.match(enable.err, /Refused: enabling pack creative would break the organisation policy/);
  const tier = await quiet(['team', 'model', 'set-tier', 'developer', 'deep', '--home', home]);
  assert.equal(tier.code, 1);
  assert.match(tier.err, /developer uses tier deep, above the maximum standard.*Only the approved Kiro models/);
  const model = await quiet(['team', 'model', 'set-agent-model', 'qa', 'kiro', 'k-other', '--home', home]);
  assert.equal(model.code, 1);
  assert.match(model.err, /runs k-other on kiro/);
  assert.equal(readFileSync(join(home, 'config.json'), 'utf8'), before);
  // A change that keeps the policy goes through, even while older violations remain.
  assert.equal((await quiet(['team', 'model', 'set-model', 'kiro', 'standard', 'k-standard', '--home', home])).code, 0);
  assert.equal((await quiet(['team', 'model', 'set-tier', 'committer', 'standard', '--home', home])).code, 0);
  assert.equal(config(home).models.tierOverrides.committer, 'standard');
  // Disabling a required pack is refused too.
  assert.equal((await quiet(['pack', 'enable', 'acme-org', '--home', home])).code, 0);
  const disable = await quiet(['pack', 'disable', 'acme-org', '--home', home]);
  assert.equal(disable.code, 1);
  assert.match(disable.err, /Pack acme-org is required/);
});

test('doctor and check report the violations and the ignored policy; no org policy means nothing', (t) => {
  const home = homeWithPolicy(t);
  const report = doctorReport({ home, detectEngine: () => null, detectTools: () => [] });
  assert.deepEqual(report.policy, { policies: ['acme-org'], violations: 4 });
  const rules = report.findings.filter(({ check }) => check === 'policy').map(({ rule }) => rule);
  assert.ok(rules.includes('org-policy-not-org'));
  assert.ok(rules.includes('policy-pack-required'));
  const check = policyCheckFindings({ home });
  assert.ok(check.some(({ rule, file }) => rule === 'org-policy-not-org' && file === 'packs/river-tools/policy.json'));
  assert.equal(check.filter(({ rule }) => rule.startsWith('policy-')).length, 4);

  const plain = join(temporary(t, 'policy-none'), '.cairn');
  mkdirSync(plain, { recursive: true });
  assert.deepEqual(policyReport({ home: plain }), { schema: ORG_POLICY_SCHEMA, policies: [], violations: [], findings: [] });
});
