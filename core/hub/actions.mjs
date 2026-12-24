import { brainAlias, errorInfo, logEvent, logStatus, MAX_DETAILED_HOURS, writeLogConfig } from '../log/events.mjs';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { externalIndexDir } from '../brain/retrieval.mjs';
import { personalRoot } from '../personal/pack.mjs';
import {
  TIERS, allPresets, mergeModelsPatch, readModelsConfig, writeModelsConfig,
} from '../config/models.mjs';
import { acceptProposal, rejectProposal, revertProposal } from '../proposals/apply.mjs';
import { previewProposal } from '../proposals/preview.mjs';
import { readProposal } from '../proposals/store.mjs';
import { runInstall } from '../install/install.mjs';
import { assertPolicyAllows } from '../policy/org.mjs';
import { PackError, installPackNames, listPackDefinitions, packAgentToggle, packModuleChange, packSelection, packToggle, selectedPackModels, setPackAgentEnabled, setPackEnabled, setPackModules, withPacksHome, withPlannedChoices } from '../packs.mjs';
import { packPresetTiers } from '../config/pack-models.mjs';
import { packCheckArgs, packSourceArgs, packSourceError } from './packs-source.mjs';
import { readUserConfig, updateUserConfig } from '../config/user-config.mjs';
import { findBrain, BRAIN_ID_PATTERN } from '../brain/brains.mjs';
import { applyBrainsFolder, brainsFolderPlan, brainsFolderView, skipRemovedBrain } from './brains-folder.mjs';
import {
  applyBrainAdd, applyBrainRemove, applyBrainSettings, brainAddPlan, brainRemovePlan, brainSettingsPlan, applyBrainRelink, brainRelinkPlan, applyBrainAdopt, brainAdoptPlan, applyBrainAdaptation, brainAdaptationPlan,
} from './brains.mjs';
import { HubError, requireFeature } from './util.mjs';
import { checkAdaptationMap } from '../brain/adapt.mjs';
import { FEATURE_NAMES, featureStates, setEarlyFeature } from '../features.mjs';
import { AUTHOR_ACTIONS, authorAction } from './author.mjs';
import { knownBrains } from '../brain/route.mjs';
import { pullPlan, pushPlan } from '../brain/sync.mjs';
import { setBrainNote } from '../brain/write.mjs';
import { applyVaultCreate, applyVaultRepo, vaultCreatePlan, vaultPlan, vaultRepoPlan, writeVaultConfig } from './vault.mjs';
import { applyBrainRemote, applyBrainRepoCreate, brainRemotePlan, brainRepoCreatePlan } from './brain-remote.mjs';
import { looksLikeRepo } from '../brain/github-brain.mjs';
import { writeSettings } from './settings.mjs';
import { GITHUB_API_HOST, GITHUB_QUOTA_PATH } from '../usage/github-quota.mjs';
import { LEARN_ACTIONS, runLearnAction } from './learn-actions.mjs';
import { runScheduleAction, SCHEDULE_ACTIONS } from './schedule-actions.mjs';
import { MAINTENANCE_IDS, maintenanceManaged, writeMaintenanceJob } from './maintenance.mjs';
import { APP_CHECK_REQUESTED, APP_MANAGED_MESSAGE, appManaged, requestAppUpdateCheck } from '../install/update.mjs';
import { autostartEnabled, autostartPlan, disableAutostart, enableAutostart } from '../service/autostart.mjs';
import { plural } from '../plural.mjs';
import { runUninstall } from '../install/uninstall.mjs';
import { VERIFY_TOOLS, verifyInstall } from '../verify/verify.mjs';
import { collectFindings, planDoctorFixes } from '../doctor-fix.mjs';
import { brainDoctor } from '../brain/doctor.mjs';
import { writeSupportReport } from '../support/report.mjs';
import { openSupportReport, supportOpenPlan, SupportOpenError } from '../support/open.mjs';
import { readIgnoredTools, setToolIgnored } from '../tools/ignored.mjs';
import { REPAIR_FILES, applyRepair, repairPlan } from './repair.mjs';
import { assertSafeKeys } from '../security/safe-keys.mjs';

// Sign-in start of the background hub (core/service/autostart.mjs); `hub.autostart` replaces it in tests.
function autostartOf(hub) {
  if (hub.autostart) return hub.autostart;
  let plan = null;
  const current = () => { plan ??= autostartPlan({ home: hub.home }); return plan; };
  return {
    status: () => ({ kind: current().kind, enabled: autostartEnabled(current()) }),
    enable: () => enableAutostart(current()),
    disable: () => disableAutostart(current()),
  };
}

/** GET /api/maintenance: the background jobs, and how this hub runs (supervised, sign-in start). */
export function maintenanceView(hub) {
  const { notes, ...view } = hub.maintenance.view();
  let autostart;
  try {
    autostart = { available: true, ...autostartOf(hub).status() };
  } catch (error) {
    autostart = { available: false, enabled: false, reason: error.message };
  }
  return { notes, data: { ...view, service: { supervised: hub.life.supervised, app: appManaged(), version: hub.life.version, startedAt: hub.life.startedAt, autostart } } };
}

const exitSoon = (hub, code) => setTimeout(() => hub.life.requestExit?.(code), 300).unref?.();

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const bad = (message) => { throw new HubError(400, 'invalid_arguments', message); };

function validDate(value, name, required = false) {
  if (value === undefined || value === null || value === '') {
    if (required) bad(`${name} is required (YYYY-MM-DD)`);
    return undefined;
  }
  if (typeof value !== 'string' || !DATE.test(value) || !Number.isFinite(new Date(`${value}T00:00:00Z`).getTime())) bad(`${name} must be a date YYYY-MM-DD`);
  return value;
}

function requireString(body, name, pattern) {
  const value = body[name];
  if (typeof value !== 'string' || !value.trim() || (pattern && !pattern.test(value))) bad(`${name} is required`);
  return value;
}

// Long actions: run as jobs in a worker thread; preview says what would run.
// A file in this hub's Cairn home, as previews list it: the real place (the API folds the user profile to
// "~"), so a hub run with --home or CAIRN_HOME (demo, sandbox) shows where it really writes.
const inHome = (home, rel) => join(home, ...rel.split('/'));

const JOBS = {
  audit: {
    args: ['days'],
    parse: (body) => {
      const days = body.days ?? 30;
      if (!Number.isInteger(days) || days < 1 || days > 365) bad('days must be an integer from 1 to 365');
      return { days };
    },
    describe: ({ days }, { home, ledgerPath }) => ({ command: `cairn audit --days ${days}`, writes: [`${ledgerPath} (new rows)`, inHome(home, 'audit/latest.json')] }),
  },
  replay: {
    args: ['since'],
    parse: (body) => ({ since: validDate(body.since, 'since') ?? null }),
    describe: ({ since }, { home }) => ({ command: `cairn eval replay${since ? ` --since ${since}` : ''}`, writes: [inHome(home, 'evals/results/replay-<date>.json')] }),
  },
  baseline: {
    args: ['split'],
    // The split must not be in the future (UTC, as cairn eval baseline counts it): refused here, at the preview,
    // rather than as a job that starts and then fails.
    parse: (body, { now = new Date() } = {}) => {
      const split = validDate(body.split, 'split', true);
      const today = now.toISOString().slice(0, 10);
      if (split > today) bad(`split ${split} is after today (${today}); pick today or an earlier day`);
      return { split };
    },
    describe: ({ split }, { home, ledgerPath }) => ({ command: `cairn eval baseline --split ${split}`, writes: [`${ledgerPath} (new rows)`, inHome(home, 'evals/results/baseline-<date>.json')] }),
  },
  collect: {
    args: [],
    parse: () => ({}),
    describe: (args, { home, ledgerPath }) => ({ command: 'cairn usage collect', writes: [`${ledgerPath} (new rows)`, `${inHome(home, 'hub/sessions.json')} (agent names and counts per session)`] }),
  },
  // Rebuilds the brain search index in <vault>/_brain/cache; notes themselves are only read.
  'brain-index': {
    args: [],
    needsVault: true,
    parse: () => ({}),
    describe: (args, { vault }) => {
      const cache = `${String(vault).replaceAll('\\', '/')}/_brain/cache`;
      return { command: 'cairn brain index', writes: [`${cache}/index.sqlite (or index.json without SQLite)`] };
    },
  },
};

const PROPOSAL_ID = /^\d{14}-[0-9a-f]{8}$/;

function proposalPlan(home, action, id) {
  const proposal = readProposal(home, id);
  const expected = action === 'revert' ? 'accepted' : 'proposed';
  if (proposal.status !== expected) throw new HubError(409, 'refused', `Refused: proposal ${id} is ${proposal.status}; only a ${expected} proposal can be ${action === 'accept' ? 'accepted' : `${action}ed`}`);
  const base = { id, kind: proposal.kind, from: proposal.status, to: { accept: 'accepted', reject: 'rejected', revert: 'reverted' }[action] };
  if (action === 'reject') return { ...base, files: [] };
  const undoOperation = { 'create-file': 'remove-file', 'append-block': 'remove-block', 'remove-file': 'restore-file', 'set-key': 'restore-key', 'unset-key': 'restore-key' };
  if (action === 'revert') return { ...base, root: personalRoot(home), files: (proposal.written ?? []).map(({ file, operation, key }) => ({ file: key ? `${file}:${key}` : file, operation: undoOperation[operation] ?? operation })) };
  // The kind module describes the change (frozen descriptor); `files` keeps the shape older clients read.
  const preview = previewProposal({ home, proposal });
  return {
    ...base,
    root: personalRoot(home),
    files: preview.changes.map(({ root, target, operation }) => ({ file: root === 'config' ? `config.json:${target}` : target, operation })),
    blocked: preview.blocked,
    followUp: 'run the install action to render the personal pack',
    preview,
  };
}

function checkKeys(name, body, allowed) {
  for (const key of Object.keys(body)) if (key !== 'preview' && !allowed.includes(key)) bad(`unknown argument for ${name}: ${key}`);
  if (body.preview !== undefined && typeof body.preview !== 'boolean') bad('preview must be true or false');
}

export const ACTION_NAMES = [...Object.keys(JOBS), 'doctor', 'proposal-accept', 'proposal-reject', 'proposal-revert', 'pack-enable', 'pack-disable', 'pack-agent', 'pack-modules', 'pack-add', 'pack-update', 'pack-remove', 'pack-check', 'install', 'update-check', 'update-apply', 'config-vault', 'brain-use', 'brain-add', 'brain-remove', 'brains-folder', 'brain-sync', 'brain-remote', 'brain-settings', 'brain-relink', 'brain-adopt', 'brain-adaptation', 'brain-note-checked', 'usage-quota-access', 'usage-quota-refresh', 'team-model', 'hub-stop', 'hub-restart', 'maintenance-set', 'maintenance-run', ...SCHEDULE_ACTIONS, ...LEARN_ACTIONS, 'service-autostart', 'verify', 'uninstall', 'doctor-fix', 'support-report', 'support-open', 'diagnostics-set', 'tool-ignore', 'repair-file', 'feature-set', ...AUTHOR_ACTIONS];

// The CLI line that does the same, shown beside the preview.
function packCommand({ op, source, id, ref, sha256, org, yes }) {
  const quote = (value) => (/^[\w@%+=:,./~-]+$/.test(value) ? value : `"${value.replaceAll('"', '\\"')}"`);
  const flags = [ref ? `--ref ${quote(ref)}` : null, sha256 ? `--sha256 ${sha256}` : null, org ? '--org' : null, yes ? '--yes' : null].filter(Boolean);
  if (op === 'add') return ['cairn pack add', quote(source), ...flags].join(' ');
  if (op === 'update') return ['cairn pack update', id, ...flags].join(' ');
  return `cairn pack remove ${id}`;
}

// Update refusals from core/install/update.mjs (dirty clone, no upstream, failed fetch, moved upstream) as a 409 or 502.
function updateError(error, code) {
  if (error instanceof HubError) return error;
  const message = String(error.message ?? error);
  if (error.code === 'fetch-failed') return new HubError(502, 'fetch_failed', message, { ...(error.hint ? { hint: error.hint } : {}) });
  return new HubError(409, code, /^Refused:/.test(message) ? message : `Refused: ${message}`);
}

// An organisation policy (core/policy/org.mjs) refusing a change, as a 409 with the policy's reason.
// A refusal of packAgentToggle as a HubError: unknown pack or agent is 404, a refusal 409 with its reason and,
// for `agent-needed`, the modes that still send work to the agent.
function packAgentError(error) {
  if (!(error instanceof PackError)) return error;
  if (error.code === 'pack-unknown' || error.code === 'agent-unknown' || error.code === 'module-unknown') return new HubError(404, 'not_found', error.message);
  return new HubError(409, 'refused', error.message, { reason: error.code, ...(error.code === 'agent-needed' ? { needs: error.problems } : {}) });
}

function guardPolicy({ home, after, action }) {
  try {
    assertPolicyAllows({ home, after, action });
  } catch (error) {
    if (error.code === 'policy-refused') throw new HubError(409, 'policy_refused', error.message);
    throw error;
  }
}

function teamModelPlan(body) {
  assertSafeKeys(body, 'team-model', { fail: bad });
  checkKeys('team-model', body, ['tierOverrides', 'modelMappings', 'agentModels', 'available', 'tierSet', 'preset', 'savePreset', 'deletePreset']);
  const patch = {};
  if (body.tierOverrides !== undefined) {
    if (typeof body.tierOverrides !== 'object' || body.tierOverrides === null || Array.isArray(body.tierOverrides)) bad('tierOverrides must be an object of agent -> tier (or null to clear)');
    for (const [agent, tier] of Object.entries(body.tierOverrides)) if (tier !== null && !TIERS.includes(tier)) bad(`tierOverrides.${agent} must be one of ${TIERS.join(', ')}, or null to clear`);
    patch.tierOverrides = body.tierOverrides;
  }
  if (body.modelMappings !== undefined) {
    if (typeof body.modelMappings !== 'object' || body.modelMappings === null || Array.isArray(body.modelMappings)) bad('modelMappings must be an object of tool -> { tier: model | [model, fallback...] | null }');
    patch.modelMappings = body.modelMappings;
  }
  if (body.agentModels !== undefined) {
    if (typeof body.agentModels !== 'object' || body.agentModels === null || Array.isArray(body.agentModels)) bad('agentModels must be an object of agent -> { tool: model | null } (or null to clear the agent)');
    patch.agentModels = body.agentModels;
  }
  if (body.available !== undefined) {
    if (typeof body.available !== 'object' || body.available === null || Array.isArray(body.available)) bad('available must be an object of tool -> [model | { id, cost }] (or null to clear the tool)');
    patch.available = body.available;
  }
  if (body.tierSet !== undefined) {
    if (body.tierSet !== null && (typeof body.tierSet !== 'string' || !body.tierSet)) bad('tierSet must be a pack tier set name (<pack>:<name>) or null');
    patch.tierSet = body.tierSet;
  }
  if (body.preset !== undefined) {
    if (typeof body.preset !== 'string' || !body.preset) bad('preset must be a non-empty string');
    patch.preset = body.preset;
  }
  if (body.savePreset !== undefined) {
    const { name, overrides, ...rest } = body.savePreset ?? {};
    if (typeof body.savePreset !== 'object' || body.savePreset === null || Array.isArray(body.savePreset) || Object.keys(rest).length > 0) bad('savePreset must be an object of { name, overrides? }');
    if (typeof name !== 'string' || !name) bad('savePreset.name must be a non-empty string');
    if (overrides !== undefined && (typeof overrides !== 'object' || overrides === null || Array.isArray(overrides))) bad('savePreset.overrides must be an object of agent -> tier');
    patch.savePreset = { name, ...(overrides !== undefined ? { overrides } : {}) };
  }
  if (body.deletePreset !== undefined) {
    if (typeof body.deletePreset !== 'string' || !body.deletePreset) bad('deletePreset must be a non-empty string');
    patch.deletePreset = body.deletePreset;
  }
  if (Object.keys(patch).length === 0) bad('team-model needs at least one of tierOverrides, modelMappings, agentModels, available, tierSet, preset, savePreset, deletePreset');
  return patch;
}

// What granting GitHub access means, shown in the preview before the user confirms.
const GITHUB_ACCESS_PLAN = Object.freeze({
  calls: `GET https://${GITHUB_API_HOST}${GITHUB_QUOTA_PATH}`,
  undocumented: 'The endpoint copilot_internal/user is an internal GitHub API: it is not documented and may change or stop working.',
  token: 'The token of the GitHub CLI you are signed in with is read with `gh auth token` at each call; it is never stored, never logged, and sent only to api.github.com over HTTPS.',
  frequency: 'It runs when you press Refresh, or at most every 15 minutes while the hub runs and the Usage screen is read.',
  proxy: 'HTTPS_PROXY and NO_PROXY are honoured.',
  stores: 'Only the quota numbers and dates are kept, in ~/.cairn/usage/github-quota.json.',
  fallback: 'On any failure the hub uses the quota you entered by hand and says why.',
  revoke: 'Revoke turns it off and deletes the cached numbers; nothing else is called.',
});

function githubAccessAction(body, hub, preview) {
  checkKeys('usage-quota-access', body, ['grant']);
  if (typeof body.grant !== 'boolean') bad('grant must be true (allow) or false (revoke)');
  const { home, data } = hub;
  const writes = [`${inHome(home, 'hub/settings.json')} (usage.copilot.github)`, ...(body.grant ? [inHome(home, 'usage/github-quota.json')] : [`removes ${inHome(home, 'usage/github-quota.json')}`])];
  if (preview) {
    return { status: 200, notes: [], data: { action: 'usage-quota-access', preview: true, command: body.grant ? GITHUB_ACCESS_PLAN.calls : null, writes, plan: { grant: body.grant, ...(body.grant ? GITHUB_ACCESS_PLAN : { revoke: GITHUB_ACCESS_PLAN.revoke }), writes } } };
  }
  return { grant: body.grant, apply: async () => {
    const grantedAt = body.grant ? data.now().toISOString() : null;
    const settings = writeSettings(home, { usage: { copilot: { github: { enabled: body.grant, grantedAt } } } }, { allowGithub: true });
    if (!body.grant) {
      await data.githubQuota.revoke();
      return { status: 200, notes: ['GitHub access revoked; the Copilot quota now comes from the values you entered'], data: { action: 'usage-quota-access', preview: false, result: { github: settings.usage.copilot.github } } };
    }
    const fetched = await data.githubQuota.refresh();
    const notes = fetched.lastAttempt.ok ? [] : [`the first fetch failed (${fetched.lastAttempt.error}); the quota you entered is used until a refresh works`];
    return { status: 200, notes, data: { action: 'usage-quota-access', preview: false, result: { github: settings.usage.copilot.github, lastAttempt: fetched.lastAttempt, lastSuccessAt: fetched.lastSuccess?.at ?? null } } };
  } };
}

// What a support report holds, said before it is written (core/support/report.mjs).
const SUPPORT_PARTS = Object.freeze([
  'Versions: Cairn, Node.js, the operating system',
  'The doctor report: tools found, install state, findings',
  'Enabled packs with their versions',
  'A brain summary: kinds and counts, brains named by an alias, never note titles or text',
  'The diagnostic journal of the last 7 days: problems found (LOG-01 ...) and event codes, timings and versions, never notes, paths or messages',
  'The last 50 lines of the background hub log, and the last background job results',
]);
const SUPPORT_NEVER = Object.freeze([
  'Brain names and folders, and packs, agents and skills that do not ship with Cairn, are replaced by aliases',
  'Your home folder, user and machine names, emails, tokens and logins in addresses are replaced',
  'The file is scanned for secrets before it is written; any finding refuses the write',
  'Nothing is sent anywhere: you choose whether to share the file',
]);

// Doctor and brain doctor findings, as `cairn doctor --fix` reads them (cli/commands/doctor.mjs).
async function doctorFixFindings(data) {
  data.recheckDoctor();
  const { value: report, error } = await data.doctor.get();
  if (error) throw error;
  const brainPath = report.vault?.v2 ? report.vault.path : null;
  let brain = null;
  if (brainPath) {
    try {
      brain = await brainDoctor(brainPath);
    } catch (error) {
      brain = { findings: [{ rule: 'brain-doctor-failed', severity: 'warn', message: `The brain doctor could not run: ${error.message}` }] };
    }
  }
  return { findings: collectFindings(report, brain), brainPath };
}

function toolArg(name, body, required) {
  checkKeys(name, body, ['tool']);
  if (body.tool === undefined && !required) return undefined;
  const tool = requireString(body, 'tool');
  if (!VERIFY_TOOLS.includes(tool)) bad(`tool must be one of ${VERIFY_TOOLS.join(', ')}`);
  return tool;
}

/**
 * Setup actions from the CLI: verify (read-only), uninstall from one tool, doctor --fix and the support
 * report. Each write previews first; uninstall and the install fix take the install backup.
 */
async function setupAction(name, body, hub, preview) {
  const { home, data } = hub;
  if (name === 'verify') {
    const tool = toolArg(name, body, false);
    const command = `cairn verify${tool ? ` ${tool}` : ''} --json`;
    if (preview) return { status: 200, notes: [], data: { action: name, preview: true, command, writes: [] } };
    return { status: 200, notes: [], data: { action: name, preview: false, command, result: verifyInstall({ home, ...(tool ? { tool } : {}) }) } };
  }
  if (name === 'uninstall') {
    const tool = toolArg(name, body, true);
    const command = `cairn uninstall --tool ${tool} --apply`;
    if (preview) {
      const plan = runUninstall({ home, tool });
      if (!plan.installed) return { status: 200, notes: ['Cairn is not installed: nothing to remove'], data: { action: name, preview: true, command, plan } };
      return { status: 200, notes: [], data: { action: name, preview: true, command, writes: [...new Set(plan.remove.map((item) => item.path))], plan } };
    }
    const result = runUninstall({ home, tool, apply: true });
    data.invalidate('installSnapshot', 'doctor', 'checks');
    const notes = result.keep.length ? [`${plural(result.keep.length, 'item')} kept: edited since the install, or outside the folders Cairn writes to`] : [];
    return { status: 200, notes, data: { action: name, preview: false, command, result } };
  }
  if (name === 'doctor-fix') {
    checkKeys(name, body, []);
    const before = await doctorFixFindings(data);
    const plan = planDoctorFixes(before.findings, { brainAvailable: Boolean(before.brainPath) });
    if (preview) {
      return { status: 200, notes: [], data: { action: name, preview: true, command: 'cairn doctor --fix --apply',
        writes: plan.steps.map((step) => step.writes), plan: { findings: before.findings.length, steps: plan.steps, manual: plan.manual } } };
    }
    // Apply runs as a job (worker thread): the hub keeps answering and the jobs dock shows each step.
    const started = hub.jobs.start('doctor-fix', { plan, vault: before.brainPath ?? data.vault ?? null });
    return { status: 202, notes: [], data: { action: name, preview: false, command: 'cairn doctor --fix --apply', jobId: started.id, kind: 'doctor-fix', status: started.status, poll: `/api/jobs/${started.id}` } };
  }
  // support-report
  checkKeys(name, body, []);
  const where = inHome(home, 'support/cairn-report-<time>.json');
  if (preview) {
    return { status: 200, notes: [], data: { action: name, preview: true, command: 'cairn doctor --report', writes: [where], plan: { contains: SUPPORT_PARTS, never: SUPPORT_NEVER, where } } };
  }
  let written;
  try {
    written = writeSupportReport({ home, vault: data.vault ?? undefined, ...(hub.supportSeams ?? {}) });
  } catch (error) {
    throw new HubError(409, 'report_refused', String(error.message));
  }
  return { status: 200, notes: ['Read it before you share it: only you know what else in it is private.'],
    data: { action: name, preview: false, command: 'cairn doctor --report', result: { path: written.path, bytes: written.bytes, redaction: written.redaction, contains: SUPPORT_PARTS } } };
}

// Settings › Help and support › Diagnostic journal: on or off, and detailed mode for some hours.
function diagnosticsAction(name, body, { home }, preview) {
  checkKeys(name, body, ['enabled', 'detailedHours']);
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') bad('enabled must be true or false');
  if (body.detailedHours !== undefined && (!Number.isInteger(body.detailedHours) || body.detailedHours < 0 || body.detailedHours > MAX_DETAILED_HOURS)) bad(`detailedHours must be a whole number from 0 to ${MAX_DETAILED_HOURS}`);
  const command = body.detailedHours !== undefined ? `cairn logs detailed --hours ${body.detailedHours}` : `cairn logs ${body.enabled === false ? 'off' : 'on'}`;
  if (preview) return { status: 200, notes: [], data: { action: name, preview: true, command, writes: [inHome(home, 'logs/config.json')] } };
  writeLogConfig(home, { enabled: body.enabled, detailedHours: body.detailedHours });
  const status = logStatus(home);
  logEvent('log.config', { enabled: status.enabled, detailed: status.detailed, hours: body.detailedHours }, { home });
  return { status: 200, notes: [], data: { action: name, preview: false, command, result: status } };
}

// The support report drawer: show the report in its folder (selected) or open the file itself.
function supportOpenAction(name, body, { home, supportOpen }, preview) {
  checkKeys(name, body, ['file', 'open']);
  const seams = supportOpen ?? {};
  try {
    if (preview) {
      const plan = supportOpenPlan(home, body, seams);
      return { status: 200, notes: [], data: { action: name, preview: true, command: [plan.program, ...plan.args].join(' '), writes: [] } };
    }
    return { status: 200, notes: [], data: { action: name, preview: false, result: openSupportReport(home, body, seams) } };
  } catch (error) {
    if (!(error instanceof SupportOpenError)) throw error;
    if (error.code === 'not_found') throw new HubError(404, 'not_found', error.message);
    if (error.code === 'no_program') throw new HubError(409, 'no_program', error.message);
    bad(error.message);
  }
}

/**
 * POST /api/actions/<name>. `hub` carries home, data (HubData), jobs (JobManager), adapters and
 * checkUpdate. Returns { status, notes, data }. Arguments are validated; none reaches a shell.
 */
export async function runAction(name, body, hub) {
  const preview = body.preview === true;
  const { home, data } = hub;
  if (JOBS[name]) {
    const job = JOBS[name];
    checkKeys(name, body, job.args);
    if (job.needsVault) data.requireVault();
    const args = job.parse(body, { now: typeof data.now === 'function' ? data.now() : new Date() });
    if (preview) return { status: 200, notes: [], data: { action: name, preview: true, job: true, args, ...job.describe(args, { vault: data.vault, home, ledgerPath: data.ledgerPath ?? inHome(home, 'usage/ledger.jsonl') }) } };
    const started = hub.jobs.start(name, args);
    return { status: 202, notes: [], data: { action: name, preview: false, jobId: started.id, kind: name, status: started.status, poll: `/api/jobs/${started.id}` } };
  }
  if (['verify', 'uninstall', 'doctor-fix', 'support-report'].includes(name)) return setupAction(name, body, hub, preview);
  if (name === 'diagnostics-set') return diagnosticsAction(name, body, hub, preview);
  if (name === 'support-open') return supportOpenAction(name, body, hub, preview);
  if (AUTHOR_ACTIONS.includes(name)) {
    return authorAction(name, body, hub);
  }
  if (name === 'feature-set') {
    // Turn a switched-off feature on early, or back off: config.json preferences.earlyFeatures.
    checkKeys(name, body, ['feature', 'on']);
    const feature = requireString(body, 'feature');
    if (!FEATURE_NAMES.includes(feature)) bad(`feature must be one of ${FEATURE_NAMES.join(', ')}`);
    if (typeof body.on !== 'boolean') bad('on must be true or false');
    const command = `cairn config set preferences.earlyFeatures ${[...featureStates({ home }).filter((s) => s.early && s.name !== feature).map((s) => s.name), ...(body.on ? [feature] : [])].join(',') || 'null'}`;
    if (preview) return { status: 200, notes: [], data: { action: name, preview: true, command, writes: [inHome(home, 'config.json')] } };
    setEarlyFeature(feature, body.on, { home });
    return { status: 200, notes: [], data: { action: name, preview: false, command, result: { features: featureStates({ home }) } } };
  }
  if (name === 'tool-ignore') {
    // Leave one tool alone (or use it again): config.json ignoredTools.
    checkKeys(name, body, ['tool', 'ignore']);
    const tool = requireString(body, 'tool');
    if (!VERIFY_TOOLS.includes(tool)) bad(`tool must be one of ${VERIFY_TOOLS.join(', ')}`);
    if (typeof body.ignore !== 'boolean') bad('ignore must be true or false');
    const list = readIgnoredTools({ home });
    const next = body.ignore ? [...new Set([...list, tool])] : list.filter((id) => id !== tool);
    // Switching a tool off also takes out at once what Cairn wrote there (the same plan as Remove…, so
    // edited files are kept), so the tool is really left alone, not only at the next install.
    const removal = body.ignore ? runUninstall({ home, tool }) : null;
    const removes = removal && removal.installed ? removal.remove : [];
    const command = [`cairn config set ignoredTools ${next.length ? next.join(',') : 'null'}`, ...(removes.length ? [`cairn uninstall --tool ${tool} --apply`] : [])].join(' && ');
    if (preview) {
      return { status: 200, notes: [], data: { action: name, preview: true, command, writes: [inHome(home, 'config.json'), ...new Set(removes.map((item) => item.path))], ignored: next, remove: removes.map((item) => item.path) } };
    }
    const ignored = setToolIgnored(tool, body.ignore, { home });
    const removed = removes.length ? runUninstall({ home, tool, apply: true }) : null;
    data.invalidate('installSnapshot', 'doctor', 'checks');
    const notes = removed && removed.keep.length ? [`${plural(removed.keep.length, 'item')} kept: edited since the install, or outside the folders Cairn writes to`] : [];
    return { status: 200, notes, data: { action: name, preview: false, command, ignored, removed: removed ? removed.removed.length : 0 } };
  }
  if (name === 'repair-file') {
    // An unreadable config.json, hub settings or maintenance.json: moved aside as <file>.broken-<time>, then
    // the defaults apply for that file only (core/hub/repair.mjs). A file that reads fine is never moved.
    checkKeys(name, body, ['file']);
    const file = requireString(body, 'file');
    if (!REPAIR_FILES.includes(file)) bad(`file must be one of ${REPAIR_FILES.join(', ')}`);
    const now = typeof data.now === 'function' ? data.now() : new Date();
    if (preview) {
      const plan = repairPlan(home, file, { now });
      return { status: 200, notes: [], data: { action: name, preview: true, plan, writes: [plan.path, plan.moveTo] } };
    }
    const result = applyRepair(home, file, { now });
    if (file === 'config') data.invalidate('installSnapshot', 'doctor', 'checks', 'brain');
    return { status: 200, notes: [`${result.path} was moved to ${result.movedTo}`], data: { action: name, preview: false, result } };
  }
  if (name === 'doctor') {
    checkKeys(name, body, []);
    if (preview) return { status: 200, notes: [], data: { action: name, preview: true, command: 'cairn doctor --json', writes: [] } };
    data.recheckDoctor();
    const { value, error } = await data.doctor.get();
    if (error) throw error;
    return { status: 200, notes: [], data: { action: name, preview: false, result: value } };
  }
  if (name.startsWith('proposal-')) {
    const action = name.slice('proposal-'.length);
    if (!['accept', 'reject', 'revert'].includes(action)) throw new HubError(404, 'unknown_action', `Unknown action: ${name}`);
    checkKeys(name, body, action === 'reject' ? ['id', 'reason'] : ['id']);
    const id = requireString(body, 'id', PROPOSAL_ID);
    if (body.reason !== undefined && (typeof body.reason !== 'string' || body.reason.length > 500)) bad('reason must be a string of at most 500 characters');
    const plan = proposalPlan(home, action, id);
    if (preview) return { status: 200, notes: plan.blocked ? [`accept would be refused: ${plan.blocked}`] : [], data: { action: name, preview: true, plan } };
    const result = action === 'accept' ? acceptProposal({ home, id })
      : action === 'reject' ? rejectProposal({ home, id, reason: body.reason ?? null }) : revertProposal({ home, id });
    data.invalidate('installSnapshot', 'checks');
    const { content, ...proposal } = result.proposal;
    return { status: 200, notes: action === 'reject' ? [] : ['run the install action to update the rendered files'], data: { action: name, preview: false, result: proposal } };
  }
  if (name === 'pack-enable' || name === 'pack-disable') {
    checkKeys(name, body, ['name']);
    const pack = requireString(body, 'name');
    if (!listPackDefinitions({ home }).some((entry) => entry.name === pack)) throw new HubError(404, 'not_found', `Unknown pack: ${pack}`);
    const enabled = name === 'pack-enable';
    const toggle = packToggle({ home, name: pack, enabled });
    guardPolicy({ home, after: toggle.config, action: `${enabled ? 'enabling' : 'disabling'} pack ${pack}` });
    if (preview) {
      const install = await runInstall({ home, adapters: hub.adapters, packs: toggle.install });
      return { status: 200, notes: [...toggle.warnings.map(({ message }) => message), ...install.skipped.map((item) => `install would skip ${item.path}: ${item.reason}`)],
        data: { action: name, preview: true, plan: { pack, enabled, added: toggle.added, packs: toggle.config.packs, install: { changed: install.changed, skipped: install.skipped } } } };
    }
    setPackEnabled({ home, name: pack, enabled });
    const install = await runInstall({ home, adapters: hub.adapters, apply: true });
    data.invalidate('installSnapshot', 'doctor', 'checks');
    return { status: 200, notes: install.skipped.map((item) => `install skipped ${item.path}: ${item.reason}`),
      data: { action: name, preview: false, result: { pack, enabled, added: toggle.added, packs: toggle.config.packs, install: { changed: install.changed, skipped: install.skipped, backup: install.backup } } } };
  }
  if (name === 'pack-agent') {
    // One agent of a pack on or off (config packChoices). Refusals (core pack, policy, a mode that needs it)
    // come back as 409 with the reason; an enabled pack is installed again so the tools follow at once.
    checkKeys(name, body, ['pack', 'agent', 'enabled']);
    const pack = requireString(body, 'pack');
    const agent = requireString(body, 'agent');
    if (typeof body.enabled !== 'boolean') bad('enabled must be true or false');
    let plan;
    try { plan = packAgentToggle({ home, pack, agent, enabled: body.enabled }); } catch (error) { throw packAgentError(error); }
    if (preview) {
      const install = plan.enabledPack && !plan.unchanged ? await withPlannedChoices(plan.config, () => runInstall({ home, adapters: hub.adapters })) : null;
      return { status: 200, notes: install ? install.skipped.map((item) => `install would skip ${item.path}: ${item.reason}`) : [],
        data: { action: name, preview: true, command: `cairn pack agent ${pack} ${agent} ${body.enabled ? 'on' : 'off'}`,
          plan: { pack, agent, enabled: body.enabled, unchanged: plan.unchanged, enabledPack: plan.enabledPack, ...(plan.named ? { named: plan.named } : {}), ...(install ? { install: { changed: install.changed, skipped: install.skipped } } : {}) } } };
    }
    try { setPackAgentEnabled({ home, pack, agent, enabled: body.enabled }); } catch (error) { throw packAgentError(error); }
    const install = plan.enabledPack && !plan.unchanged ? await runInstall({ home, adapters: hub.adapters, apply: true }) : null;
    data.invalidate('installSnapshot', 'doctor', 'checks');
    return { status: 200, notes: install ? install.skipped.map((item) => `install skipped ${item.path}: ${item.reason}`) : [],
      data: { action: name, preview: false, result: { pack, agent, enabled: body.enabled, unchanged: plan.unchanged, ...(install ? { install: { changed: install.changed, skipped: install.skipped, backup: install.backup } } : {}) } } };
  }
  if (name === 'pack-modules') {
    // Optional modules of a pack: one on or off (`module`, `enabled`), or all of them with a `profile`.
    requireFeature('pack-modules', { home });
    checkKeys(name, body, ['pack', 'module', 'enabled', 'profile']);
    const pack = requireString(body, 'pack');
    const byProfile = body.profile !== undefined;
    if (byProfile && (body.module !== undefined || body.enabled !== undefined)) bad('give a profile, or a module with enabled, not both');
    if (!byProfile && typeof body.enabled !== 'boolean') bad('enabled must be true or false');
    const choice = byProfile ? { pack, profile: requireString(body, 'profile') } : { pack, module: requireString(body, 'module'), enabled: body.enabled };
    let plan;
    try { plan = packModuleChange({ home, ...choice }); } catch (error) { throw packAgentError(error); }
    const { config, ...shown } = plan;
    const moves = plan.enabledPack && plan.changed.length > 0;
    if (preview) {
      const install = moves ? await withPlannedChoices(config, () => runInstall({ home, adapters: hub.adapters })) : null;
      return { status: 200, notes: install ? install.skipped.map((item) => `install would skip ${item.path}: ${item.reason}`) : [],
        data: { action: name, preview: true, command: byProfile ? `cairn pack profile ${pack} ${choice.profile}` : `cairn pack module ${pack} ${choice.module} ${body.enabled ? 'on' : 'off'}`,
          plan: { ...shown, ...(install ? { install: { changed: install.changed, skipped: install.skipped } } : {}) } } };
    }
    try { setPackModules({ home, ...choice }); } catch (error) { throw packAgentError(error); }
    const install = moves ? await runInstall({ home, adapters: hub.adapters, apply: true }) : null;
    data.invalidate('installSnapshot', 'doctor', 'checks');
    return { status: 200, notes: install ? install.skipped.map((item) => `install skipped ${item.path}: ${item.reason}`) : [],
      data: { action: name, preview: false, result: { ...shown, ...(install ? { install: { changed: install.changed, skipped: install.skipped, backup: install.backup } } : {}) } } };
  }
  if (name === 'pack-add' || name === 'pack-update' || name === 'pack-remove') {
    const args = packSourceArgs(name, body);
    let outcome;
    try {
      outcome = await data.packSource({ ...args, dryRun: preview });
    } catch (error) {
      throw packSourceError(error);
    }
    const command = packCommand(args);
    // What the pack can make the user's tools do (core/pack-source/capabilities.mjs): the whole list for an
    // add, the diff for an update (`grew`: applying it needs `yes`, the user's confirmation of that diff).
    const capabilities = args.op === 'add' ? outcome.added?.capabilities : args.op === 'update' ? outcome.capabilities : undefined;
    if (preview) return { status: 200, notes: [], data: { action: name, preview: true, command, plan: outcome, ...(capabilities ? { capabilities } : {}) } };
    const notes = [];
    let install = null;
    // An enabled pack that changed is installed again at once, as a pack switch does; an added pack waits to be turned on.
    if (args.op === 'update' && outcome.changed && packSelection({ home }).names.includes(args.id)) {
      const applied = await runInstall({ home, adapters: hub.adapters, apply: true });
      install = { changed: applied.changed, skipped: applied.skipped, backup: applied.backup };
      notes.push(...applied.skipped.map((item) => `install skipped ${item.path}: ${item.reason}`));
    }
    data.invalidate('installSnapshot', 'doctor', 'checks');
    return { status: 200, notes, data: { action: name, preview: false, command, result: { ...outcome, ...(install ? { install } : {}) } } };
  }
  if (name === 'pack-check') {
    // Read-only: asks each pack repository what it holds (git ls-remote) and keeps the answer for Setup › Packs.
    const args = packCheckArgs(body);
    const command = `cairn pack outdated${args.id ? ` ${args.id}` : ''}`;
    if (preview) return { status: 200, notes: [], data: { action: name, preview: true, command, writes: [inHome(home, 'packs-updates.json')] } };
    let outcome;
    try {
      outcome = await data.packSource(args);
    } catch (error) {
      throw packSourceError(error);
    }
    data.invalidate('installSnapshot');
    return { status: 200, notes: outcome.failed ? [`pack repositories not read: ${outcome.failed}`] : [], data: { action: name, preview: false, command, result: outcome } };
  }
  if (name === 'install') {
    checkKeys(name, body, []);
    const result = await runInstall({ home, adapters: hub.adapters, apply: !preview });
    if (!preview) data.invalidate('installSnapshot', 'doctor', 'checks');
    return { status: 200, notes: result.skipped.map((item) => `install ${preview ? 'would skip' : 'skipped'} ${item.path}: ${item.reason}`), data: { action: name, preview, result } };
  }
  if (name === 'team-model') {
    const patch = teamModelPlan(body);
    const current = readModelsConfig({ home });
    const packModels = withPacksHome(home, () => selectedPackModels(installPackNames({ home })));
    let next;
    try {
      next = mergeModelsPatch(current, patch, { packPresets: packPresetTiers(packModels), packTierSets: Object.keys(packModels.tierSets) });
    } catch (error) {
      throw new HubError(400, 'invalid_arguments', error.message);
    }
    const tierChanges = Object.keys({ ...current.tierOverrides, ...next.tierOverrides })
      .filter((agent) => (current.tierOverrides[agent] ?? null) !== (next.tierOverrides[agent] ?? null)).length;
    const same = (left, right) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
    let mappingChanges = 0;
    for (const tool of new Set([...Object.keys(current.modelMappings), ...Object.keys(next.modelMappings)])) {
      const tiers = new Set([...Object.keys(current.modelMappings[tool] ?? {}), ...Object.keys(next.modelMappings[tool] ?? {})]);
      for (const tier of tiers) if (!same(current.modelMappings[tool]?.[tier], next.modelMappings[tool]?.[tier])) mappingChanges += 1;
    }
    let agentModelChanges = 0;
    for (const agent of new Set([...Object.keys(current.agentModels), ...Object.keys(next.agentModels)])) {
      const tools = new Set([...Object.keys(current.agentModels[agent] ?? {}), ...Object.keys(next.agentModels[agent] ?? {})]);
      for (const tool of tools) if (!same(current.agentModels[agent]?.[tool], next.agentModels[agent]?.[tool])) agentModelChanges += 1;
    }
    const availableChanges = [...new Set([...Object.keys(current.available), ...Object.keys(next.available)])]
      .filter((tool) => !same(current.available[tool], next.available[tool])).length;
    const tierSetChanged = (current.tierSet ?? null) !== (next.tierSet ?? null);
    const counts = { tierChanges, mappingChanges, agentModelChanges, availableChanges, tierSetChanged };
    guardPolicy({ home, after: { ...readUserConfig({ home }), models: next }, action: 'the team model change' });
    if (preview) {
      const install = await runInstall({ home, adapters: hub.adapters, models: next });
      return { status: 200, notes: install.skipped.map((item) => `install would skip ${item.path}: ${item.reason}`),
        data: { action: name, preview: true, plan: { ...counts, presets: Object.keys(allPresets(next, packPresetTiers(packModels))), models: next, install: { changed: install.changed, skipped: install.skipped } } } };
    }
    writeModelsConfig(next, { home });
    const install = await runInstall({ home, adapters: hub.adapters, apply: true });
    data.invalidate('installSnapshot', 'doctor', 'checks');
    return { status: 200, notes: install.skipped.map((item) => `install skipped ${item.path}: ${item.reason}`),
      data: { action: name, preview: false, result: { ...counts, models: next, install: { changed: install.changed, skipped: install.skipped, backup: install.backup } } } };
  }
  if (name === 'update-check') {
    checkKeys(name, body, ['fetch']);
    if (body.fetch !== undefined && typeof body.fetch !== 'boolean') bad('fetch must be true or false');
    const fetch = body.fetch === true;
    const notes = fetch
      ? ['online check: git fetched the upstream of your Cairn clone (nothing in it changed)']
      : ['offline check: compared with the upstream as last fetched (no network call); check online to fetch first'];
    if (preview) return { status: 200, notes, data: { action: name, preview: true, command: fetch ? 'cairn update --check' : 'cairn update --check (without fetch)', writes: [] } };
    if (fetch && appManaged()) {
      // Under the desktop app the app checks and installs (signed updates): ask it, it opens its update window.
      requestAppUpdateCheck({ home });
      return { status: 200, notes: ['asked the Cairn app to check for a new version'], data: { action: name, preview: false, result: { current: hub.checkUpdate({ fetch: false }).current, managed: 'desktop-app', requested: true, update: false, tone: 'info', ...APP_CHECK_REQUESTED } } };
    }
    try {
      return { status: 200, notes, data: { action: name, preview: false, result: hub.checkUpdate({ fetch }) } };
    } catch (error) {
      throw updateError(error, 'update_check_failed');
    }
  }
  if (name === 'update-apply') {
    checkKeys(name, body, ['target']);
    let check;
    try {
      check = hub.checkUpdate({ fetch: false });
    } catch (error) {
      throw updateError(error, 'update_refused');
    }
    if (check.managed) throw new HubError(409, 'update_managed', `Refused: ${check.message}`);
    if (check.offline) throw new HubError(409, 'update_refused', 'Refused: this Cairn is not a git clone, so the hub cannot update it; update it the way it was installed.');
    const blocked = check.ahead > 0 ? `your clone has ${plural(check.ahead, 'commit')} that the upstream does not have; only a fast-forward is done, so push or move them first`
      : !(check.behind > 0) ? 'already up to date with the upstream as last fetched; check online first to see newer versions' : null;
    if (preview) {
      return { status: 200, notes: [], data: { action: name, preview: true, command: 'cairn update --apply', writes: ['the Cairn clone (fast-forward)', `${home} and your tools (cairn install --apply, with backup)`],
        plan: { current: check.current, available: check.available, upstream: check.upstream, branch: check.branch, behind: check.behind, ahead: check.ahead,
          target: check.upstreamCommit, incoming: check.incoming ?? [], changelog: check.changelog ?? [], blocked } } };
    }
    if (blocked) throw new HubError(409, 'update_refused', `Refused: ${blocked}.`);
    const target = requireString(body, 'target', /^[0-9a-f]{40}$/);
    let result;
    try {
      result = await hub.applyUpdate({ fetch: false, target, install: () => runInstall({ home, adapters: hub.adapters, apply: true }) });
    } catch (error) {
      throw updateError(error, 'update_refused');
    }
    data.invalidate('installSnapshot', 'doctor', 'checks');
    const install = result.install ? { changed: result.install.changed, skipped: result.install.skipped, backup: result.install.backup } : null;
    // The background hub restarts itself on the new version; a hub started by hand is restarted by hand.
    const automatic = Boolean(hub.life?.supervised && hub.life.requestExit);
    if (automatic) exitSoon(hub, 75);
    return { status: 200, notes: [automatic ? 'the hub restarts on the new version in a few seconds; this page reloads by itself'
      : 'restart the hub (Ctrl+C, then cairn hub) to run the new version: this window still runs the old one'],
    data: { action: name, preview: false, result: { applied: result.applied, from: check.current, available: check.available, target, incoming: check.incoming ?? [], install, restart: automatic ? 'automatic' : true } } };
  }
  if (name === 'hub-stop' || name === 'hub-restart') {
    checkKeys(name, body, []);
    const restart = name === 'hub-restart';
    if (restart && !hub.life?.supervised) throw new HubError(409, 'not_supervised', 'Refused: this hub was started by hand (cairn hub), so nothing would start it again. Stop it with Ctrl+C and run cairn hub, or run it in the background with cairn service start.');
    if (!hub.life?.requestExit) throw new HubError(409, 'not_supported', 'This hub cannot be stopped from the page.');
    if (preview) return { status: 200, notes: [], data: { action: name, preview: true, command: restart ? 'cairn service restart' : 'cairn service stop', writes: [] } };
    exitSoon(hub, restart ? 75 : 0);
    return { status: 200, notes: [restart ? 'the hub restarts in a few seconds; this page reloads by itself' : 'the hub stops in a moment'], data: { action: name, preview: false, result: { [restart ? 'restarting' : 'stopping']: true } } };
  }
  if (SCHEDULE_ACTIONS.includes(name)) return runScheduleAction(name, body, hub, preview);
  if (LEARN_ACTIONS.includes(name)) return runLearnAction(name, body, hub, preview);
  if (name === 'maintenance-set') {
    checkKeys(name, body, ['job', 'enabled', 'everyHours', 'cron', 'settings']);
    const job = requireString(body, 'job');
    if (!MAINTENANCE_IDS.includes(job)) bad(`job must be one of ${MAINTENANCE_IDS.join(', ')}`);
    if (body.enabled === true && maintenanceManaged(job)) throw new HubError(409, 'update_managed', `Refused: ${APP_MANAGED_MESSAGE}`);
    if (preview) return { status: 200, notes: [], data: { action: name, preview: true, writes: [inHome(home, 'hub/maintenance.json')] } };
    const saved = writeMaintenanceJob(home, job, { enabled: body.enabled, everyHours: body.everyHours, cron: body.cron, settings: body.settings });
    return { status: 200, notes: [], data: { action: name, preview: false, result: { job, ...saved } } };
  }
  if (name === 'maintenance-run') {
    checkKeys(name, body, ['job']);
    const job = requireString(body, 'job');
    if (!MAINTENANCE_IDS.includes(job)) bad(`job must be one of ${MAINTENANCE_IDS.join(', ')}`);
    if (maintenanceManaged(job)) throw new HubError(409, 'update_managed', `Refused: ${APP_MANAGED_MESSAGE}`);
    if (preview) return { status: 200, notes: [], data: { action: name, preview: true, writes: [inHome(home, 'hub/maintenance-state.json')] } };
    const started = hub.maintenance.run(job);
    return { status: 202, notes: [], data: { action: name, preview: false, jobId: started.id, kind: started.kind, maintenance: job, status: started.status, poll: `/api/jobs/${started.id}` } };
  }
  if (name === 'service-autostart') {
    checkKeys(name, body, ['enabled']);
    if (typeof body.enabled !== 'boolean') bad('enabled must be true or false');
    const control = autostartOf(hub);
    if (preview) return { status: 200, notes: [], data: { action: name, preview: true, command: body.enabled ? 'cairn service install' : 'cairn service uninstall', writes: [control.status().kind] } };
    let done;
    try {
      done = body.enabled ? control.enable() : control.disable();
    } catch (error) {
      throw new HubError(409, 'autostart_failed', `Sign-in start was not changed: ${error.message}`);
    }
    return { status: 200, notes: body.enabled && !hub.life?.supervised ? ['from your next sign-in Cairn runs in the background; run cairn service start to switch now'] : [],
      data: { action: name, preview: false, result: { enabled: body.enabled, changed: done } } };
  }
  if (name === 'config-vault') {
    checkKeys(name, body, ['path', 'repo', 'ref', 'into', 'keepPulled', 'template', 'name', 'owner']);
    // No brain yet: a new one is made from a shipped template in ~/Cairn/brains/<name> (or `into`), given a git
    // history, then connected. The guided setup's "I have no brain yet".
    if (body.template !== undefined) {
      if (body.path || body.repo) bad('give template (a new brain), or path or repo (an existing one), not both');
      if (body.ref !== undefined || body.keepPulled !== undefined) bad('ref and keepPulled apply to a repository (repo), not to a new brain');
      const seams = hub.brainRepos ?? {};
      const plan = await vaultCreatePlan(body, { home, ...(seams.userHome ? { userHome: seams.userHome } : {}) });
      if (preview) return { status: 200, notes: plan.notes, data: { action: name, preview: true, plan, command: plan.command, writes: plan.writes } };
      const { result, notes } = await applyVaultCreate(plan, { home });
      data.setVault(plan.path);
      hub.jobs.context.vault = plan.path;
      return { status: 200, notes, data: { action: name, preview: false, command: plan.command, result: { ...result, live: true } } };
    }
    if (body.name !== undefined || body.owner !== undefined) bad('name and owner apply to a new brain (template)');
    // A repository (owner/name, a URL) instead of a folder: cloned into ~/Cairn/brains/<name> (or `into`),
    // checked for access first (git ls-remote), then connected. The same field may hold either.
    const repoAsked = typeof body.repo === 'string' && body.repo.trim() ? body.repo : (!body.repo && looksLikeRepo(body.path) ? body.path : null);
    if (repoAsked) {
      if (body.repo && body.path) bad('give path or repo, not both');
      const seams = hub.brainRepos ?? {};
      const plan = await vaultRepoPlan({ ...body, repo: repoAsked }, { home, ...seams, checkAccess: preview || seams.checkAccess === true });
      if (preview) return { status: 200, notes: plan.notes, data: { action: name, preview: true, plan, command: plan.command, writes: plan.writes } };
      const { result, notes } = await applyVaultRepo(plan, { home, ...(seams.git ? { git: seams.git } : {}) });
      data.setVault(plan.path);
      hub.jobs.context.vault = plan.path;
      return { status: 200, notes: [...plan.notes.filter((note) => !/^Cairn clones|^Git signs in/.test(note)), ...notes], data: { action: name, preview: false, command: plan.command, result: { ...result, live: true } } };
    }
    if (body.ref !== undefined || body.into !== undefined || body.keepPulled !== undefined) bad('ref, into and keepPulled apply to a repository (repo), not to a folder');
    // Validates the folder (exists, is a vault or empty) before anything else; refusals are 400 with a plain message.
    const plan = vaultPlan(body.path, { home });
    if (preview) {
      return { status: 200, notes: plan.notes, data: { action: name, preview: true, plan, command: `cairn config set vault "${plan.path}"`, writes: [plan.configFile] } };
    }
    const written = writeVaultConfig(plan.path, { home });
    // The running hub reads the new brain at once (no restart): drop what was computed for the old one.
    data.setVault(plan.path);
    hub.jobs.context.vault = plan.path;
    return { status: 200, notes: plan.notes, data: { action: name, preview: false, result: { ...written, kind: plan.kind, live: true } } };
  }
  if (name === 'brain-use') {
    checkKeys(name, body, ['id']);
    const id = requireString(body, 'id', BRAIN_ID_PATTERN);
    data.requireVault();
    if (id !== 'own') {
      let brain;
      try {
        brain = findBrain(id, data.vault);
      } catch (error) {
        throw new HubError(404, 'not_found', error.message);
      }
      if (brain.url) throw new HubError(400, 'url_unsupported', `Brain ${id} is URL-backed and is not supported (file-only, local brains only).`);
    }
    const activeBrain = id === 'own' ? null : id;
    // Equivalent to core/config.mjs's own field check (that module's full-object schema would reject
    // any legacy or hub-only key already in this file, such as `packs`, so it is not used here): the
    // value written is either null or a string matching the same id pattern every registered brain id does.
    if (activeBrain !== null && (typeof activeBrain !== 'string' || !BRAIN_ID_PATTERN.test(activeBrain))) {
      throw new HubError(500, 'internal', 'Refused: computed an invalid activeBrain value.');
    }
    if (preview) {
      return { status: 200, notes: [], data: { action: name, preview: true, plan: { activeBrain }, command: `cairn brain use ${id}`, writes: [`${inHome(home, 'config.json')} (activeBrain, 0600)`] } };
    }
    updateUserConfig((config) => ({ ...config, activeBrain }), { home });
    data.invalidate('brain');
    return { status: 200, notes: [], data: { action: name, preview: false, result: { activeBrain: data.activeBrainInfo() } } };
  }
  if (name === 'brain-add') {
    checkKeys(name, body, ['id', 'path', 'template', 'owner', 'kind', 'access', 'policy', 'privacyCeiling', 'location', 'encryption', 'repo', 'git', 'source', 'url', 'ref', 'format', 'classification', 'into']);
    if (body.git !== undefined && typeof body.git !== 'boolean') bad('git must be true or false');
    data.requireVault();
    const seams = hub.brainRepos ?? {};
    const plan = brainAddPlan(body, { vault: data.vault, home, ...(seams.userHome ? { userHome: seams.userHome } : {}) });
    // A clone is checked for access first (git ls-remote, nothing downloaded): a missing sign-in is said here.
    if (preview && body.source === 'git' && seams.checkAccess !== false) {
      const { checkRepoAccess } = await import('../brain/github-brain.mjs');
      try {
        await checkRepoAccess({ url: plan.url, ref: plan.ref ?? null, ...(seams.git ? { git: seams.git } : {}) });
      } catch (error) {
        throw new HubError(error.code === 'ref-missing' ? 404 : 502, String(error.code ?? 'repo_failed').replace(/-/g, '_'), String(error.message), error.hint ? { hint: error.hint } : {});
      }
    }
    if (preview) return { status: 200, notes: plan.notes, data: { action: name, preview: true, plan, command: plan.command, writes: plan.writes } };
    const { result, notes } = await applyBrainAdd(plan, { vault: data.vault, home, ...(seams.git ? { git: seams.git } : {}) });
    data.invalidate('brain');
    return { status: 200, notes, data: { action: name, preview: false, command: plan.command, result } };
  }
  if (name === 'brain-remove') {
    checkKeys(name, body, ['id']);
    const id = requireString(body, 'id', BRAIN_ID_PATTERN);
    data.requireVault();
    const activeId = data.activeBrainInfo().id;
    const plan = brainRemovePlan(id, { vault: data.vault, activeId });
    if (preview) return { status: 200, notes: plan.notes, data: { action: name, preview: true, plan, command: plan.command, writes: plan.writes } };
    const result = applyBrainRemove(plan, { vault: data.vault });
    if (!/^https?:/i.test(plan.path ?? '')) {
      skipRemovedBrain(plan.path, { home });
      // The search index the hub kept for it in the Cairn home (read-only brains) goes with the registration.
      if (plan.path) rmSync(externalIndexDir(join(home, 'cache', 'brain-index'), plan.path), { recursive: true, force: true });
    }
    if (plan.active) updateUserConfig((config) => ({ ...config, activeBrain: null }), { home });
    data.invalidate('brain');
    return { status: 200, notes: plan.notes, data: { action: name, preview: false, command: plan.command, result } };
  }
  if (name === 'brains-folder') {
    // One folder that holds every brain: connect those found in it now, and the ones added later at each start.
    checkKeys(name, body, ['path', 'main', 'keepRemoved']);
    if (body.keepRemoved !== undefined && typeof body.keepRemoved !== 'boolean') bad('keepRemoved must be true or false');
    const keepSkipped = body.keepRemoved === true; // only what is new: the brains taken off the list stay off
    const plan = brainsFolderPlan(body, { vault: data.vault, home, keepSkipped });
    if (preview) return { status: 200, notes: plan.notes, data: { action: name, preview: true, plan: brainsFolderView(plan), command: plan.command, writes: plan.writes } };
    const result = await applyBrainsFolder(plan, { home, keepSkipped });
    if (plan.main) {
      data.setVault(plan.root);
      hub.jobs.context.vault = plan.root;
    }
    data.invalidate('brain');
    return { status: 200, notes: result.failed.map(({ id, reason }) => `${id} was not connected: ${reason}`), data: { action: name, preview: false, command: plan.command, result } };
  }
  if (name === 'brain-settings') {
    // What a brain is about (its card: scope, topics, vocabulary, languages) and how Cairn treats it
    // (policy, privacy ceiling, encryption, access). Previewed first, as every change.
    checkKeys(name, body, ['id', 'scope', 'topics', 'vocabulary', 'languages', 'policy', 'privacyCeiling', 'encryption', 'privateNotes', 'access', 'kind', 'collaboration', 'sharesHere']);
    requireString(body, 'id', BRAIN_ID_PATTERN);
    data.requireVault();
    const plan = brainSettingsPlan(body, { vault: data.vault, home });
    if (preview) return { status: 200, notes: plan.notes, data: { action: name, preview: true, plan, command: plan.command, writes: plan.writes } };
    const result = plan.unchanged ? { id: plan.id, changed: [], cardTarget: plan.cardTarget } : applyBrainSettings(plan, { vault: data.vault, home });
    data.invalidate('brain');
    return { status: 200, notes: plan.notes, data: { action: name, preview: false, result } };
  }
  if (name === 'brain-remote') {
    // Where a brain is backed up: sets its git remote `origin` (a private, empty repository the person made).
    // Nothing is pushed here; the first backup is brain-sync, with its own checks.
    checkKeys(name, body, ['id', 'repo', 'create', 'name']);
    const id = requireString(body, 'id', BRAIN_ID_PATTERN);
    const create = body.create === true;
    if (body.create !== undefined && typeof body.create !== 'boolean') bad('create must be true or false');
    if (create && body.repo !== undefined) bad('give either repo (one you made) or create: true (Cairn makes a private one), not both');
    if (body.name !== undefined && (!create || typeof body.name !== 'string' || body.name.length > 100)) bad('name is the new repository\'s name, with create: true');
    if (!create && (typeof body.repo !== 'string' || !body.repo.trim())) bad('repo is required: owner/name (GitHub), or the https address of the repository');
    data.requireVault();
    const found = knownBrains(data.vault).find((brain) => brain.id === id);
    if (!found) throw new HubError(404, 'not_found', `No brain named ${id}.`);
    if (!found.state?.reachable || !found.path) throw new HubError(409, 'refused', `Refused: ${id} is not on this computer.`);
    const seams = hub.brainRepos ?? {};
    const planSeams = { ...(seams.git ? { git: seams.git } : {}), ...(seams.visibility ? { visibility: seams.visibility } : {}) };
    // `create`: the GitHub CLI already signed in on this computer makes the private repository (never a token in Cairn).
    const plan = create ? await brainRepoCreatePlan(found, { name: body.name }, { ...planSeams, ...(seams.gh ? { gh: seams.gh } : {}) }) : await brainRemotePlan(found, body.repo, planSeams);
    // Checked again on apply: the repository may have changed (made public, filled) since the preview.
    if (preview) return { status: 200, notes: plan.notes, data: { action: name, preview: true, plan, command: plan.command, writes: plan.writes } };
    const result = create ? await applyBrainRepoCreate(plan, { ...(seams.gh ? { gh: seams.gh } : {}) }) : applyBrainRemote(plan);
    data.invalidate('brain');
    return { status: 200, notes: [], data: { action: name, preview: false, result } };
  }
  if (name === 'brain-sync') {
    // Save a brain to its git remote (push), bring the remote's commits (pull), or only check it (fetch).
    // `reason` is the commit message (the confirm dialog's optional text field).
    checkKeys(name, body, ['id', 'op', 'reason', 'keepPrivateLocal', 'trustEncryption']);
    const id = requireString(body, 'id', BRAIN_ID_PATTERN);
    const op = body.op ?? 'push';
    if (!['push', 'pull', 'fetch'].includes(op)) bad('op must be push, pull or fetch');
    if (body.reason !== undefined && body.reason !== null && (typeof body.reason !== 'string' || body.reason.length > 500)) bad('reason must be a short text');
    if (body.keepPrivateLocal !== undefined && typeof body.keepPrivateLocal !== 'boolean') bad('keepPrivateLocal must be true or false');
    const keepPrivateLocal = body.keepPrivateLocal === true;
    if (body.trustEncryption !== undefined && typeof body.trustEncryption !== 'boolean') bad('trustEncryption must be true or false');
    const trustEncryption = body.trustEncryption === true;
    data.requireVault();
    const found = knownBrains(data.vault).find((brain) => brain.id === id);
    if (!found) throw new HubError(404, 'not_found', `No brain named ${id}.`);
    if (!found.state?.reachable || !found.path) throw new HubError(409, 'refused', `Refused: ${id} is not on this computer.`);
    const brain = { ...found, encryption: found.encryption ?? found.card?.encryption ?? 'none' };
    const fail = (error) => {
      throw new HubError(409, error.code === 'refused' ? 'refused' : error.code || 'git_failed', error.message);
    };
    if (op === 'fetch') {
      if (preview) return { status: 200, notes: [], data: { action: name, preview: true, plan: { op, id }, command: `git -C "${brain.path}" fetch`, writes: ['nothing: only the remote-tracking refs'] } };
      let result;
      const started = performance.now();
      try { result = await data.gitWork('fetch', brain, null); } catch (error) {
        logEvent('brain.sync', { op, brain: brainAlias(home, id), ok: false, ms: performance.now() - started, ...errorInfo(error) }, { home, level: 'warn' });
        fail(error);
      }
      data.invalidate('brain');
      return { status: 200, notes: [], data: { action: name, preview: false, result } };
    }
    const planOf = op === 'push' ? pushPlan : pullPlan;
    if (preview) {
      const plan = planOf(brain, { message: body.reason, keepPrivateLocal, trustEncryption });
      return { status: 200, notes: plan.notes, data: { action: name, preview: true, plan, command: plan.command ?? null, writes: plan.blocked ? [] : [op === 'push' ? `${plan.target} (the remote)` : brain.path] } };
    }
    let result;
    const started = performance.now();
    try { result = await data.gitWork(op, brain, body.reason, { keepPrivateLocal, trustEncryption }); } catch (error) {
      logEvent('brain.sync', { op, brain: brainAlias(home, id), ok: false, ms: performance.now() - started, ...errorInfo(error) }, { home, level: 'error' });
      fail(error);
    }
    logEvent('brain.sync', { op, brain: brainAlias(home, id), ok: true, ms: performance.now() - started }, { home });
    data.invalidate('brain');
    return { status: 200, notes: [], data: { action: name, preview: false, result } };
  }
  if (name === 'brain-adopt') {
    checkKeys(name, body, ['id', 'privacyCeiling', 'classification']);
    data.requireVault();
    const plan = brainAdoptPlan(body, { vault: data.vault });
    if (preview) return { status: 200, notes: plan.notes, data: { action: name, preview: true, plan, command: plan.command, writes: plan.writes } };
    const result = applyBrainAdopt(plan, { vault: data.vault });
    data.invalidate('brain');
    return { status: 200, notes: plan.notes, data: { action: name, preview: false, result } };
  }
  if (name === 'brain-adaptation') {
    checkKeys(name, body, ['id', 'map']);
    data.requireVault();
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    let map;
    try { map = checkAdaptationMap(body.map ?? {}); } catch (error) { bad(error.message); }
    const before = await data.measureBrain(id);
    const after = Object.keys(map).length ? await data.measureBrain(id, map) : before;
    const plan = brainAdaptationPlan(id, map, { before: before.entry, now: before.card, after, vault: data.vault });
    if (preview) return { status: 200, notes: plan.notes, data: { action: name, preview: true, plan, command: plan.command, writes: plan.writes } };
    const kept = after.changed ? applyBrainAdaptation(id, after.card, { vault: data.vault }) : { cardKept: false };
    data.invalidate('brain');
    return { status: 200, notes: plan.notes, data: { action: name, preview: false, result: { id, written: after.changed, ...kept } } };
  }
  if (name === 'brain-relink') {
    checkKeys(name, body, ['id', 'path']);
    data.requireVault();
    const plan = brainRelinkPlan(body, { vault: data.vault, home });
    if (preview) return { status: 200, notes: plan.notes, data: { action: name, preview: true, plan, command: plan.command, writes: plan.writes } };
    const result = applyBrainRelink(plan, { vault: data.vault });
    data.invalidate('brain');
    return { status: 200, notes: plan.notes, data: { action: name, preview: false, result } };
  }
  if (name === 'brain-note-checked') {
    // "Still true": the date in `verified`, on a note the garden asked to read again. The path comes from that list.
    checkKeys(name, body, ['path']);
    if (typeof body.path !== 'string' || !body.path || body.path.length > 1024) bad('path is required: the note, as the list gives it');
    const { root, plan } = data.brainNoteChecked(body.path);
    if (preview) return { status: 200, notes: [], data: { action: name, preview: true, plan, command: plan.command, writes: [plan.path] } };
    // Only a date is added: what the note already lacked (a source, say) is for the garden, not a reason to refuse.
    try { setBrainNote(root, plan.path, [plan.set], { keepFindings: true }); } catch (error) { throw new HubError(409, 'refused', `The note was not changed: ${error.message}`); }
    data.invalidate('brain');
    return { status: 200, notes: [], data: { action: name, preview: false, result: { path: plan.path, title: plan.title } } };
  }
  if (name === 'usage-quota-access') {
    const plan = githubAccessAction(body, hub, preview);
    return plan.apply ? plan.apply() : plan;
  }
  if (name === 'usage-quota-refresh') {
    checkKeys(name, body, []);
    if (!data.settings().settings.usage.copilot.github.enabled) {
      throw new HubError(409, 'refused', 'Refused: GitHub access for the Copilot quota is off; grant it first (usage-quota-access) or enter the quota by hand');
    }
    if (preview) return { status: 200, notes: [], data: { action: name, preview: true, command: GITHUB_ACCESS_PLAN.calls, writes: [inHome(home, 'usage/github-quota.json')] } };
    const fetched = await data.githubQuota.refresh();
    return {
      status: 200,
      notes: fetched.lastAttempt.ok ? [] : [`GitHub quota not refreshed (${fetched.lastAttempt.error}); ${fetched.lastSuccess ? `the quota fetched ${fetched.lastSuccess.at} is kept` : 'the quota you entered is used'}`],
      data: { action: name, preview: false, result: { lastAttempt: fetched.lastAttempt, lastSuccessAt: fetched.lastSuccess?.at ?? null } },
    };
  }
  throw new HubError(404, 'unknown_action', `Unknown action: ${name}`);
}
