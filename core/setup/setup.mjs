// `cairn setup`: the guided first run. Six steps, each one a call to the core function that already
// does the job (never a copy of it): checks (doctor), brain (template compose + materialize, config),
// preset (core/presets.mjs), install (planInstall/runInstall), verify (verifyInstall), next steps.
// Each step returns { id, title, status: done|skipped|failed, already, message, written, wouldWrite }:
// nothing it writes or leaves out goes unsaid, in the text output and in --json.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { INSTALL_ADAPTERS } from '../../adapters/index.mjs';
import { composeTemplate } from '../brain/templates/compose.mjs';
import { materializeTemplate } from '../brain/templates/materialize.mjs';
import { DEFAULT_TEMPLATE, shippedTemplateIds } from '../brain/templates/registry.mjs';
import { configPath, loadConfig, saveConfig, setConfigValue } from '../config.mjs';
import { doctorReport } from '../doctor.mjs';
import { planInstall, runInstall } from '../install/install.mjs';
import { userHome } from '../install/paths.mjs';
import { cairnHome, readJson } from '../install/state.mjs';
import { appliedPreset, applyPreset, listPresets, planPreset } from '../presets.mjs';
import { NEUTRAL_NAME, TOOL_IDS } from '../tools/presence.mjs';
import { verifyInstall } from '../verify/verify.mjs';

export const SETUP_SCHEMA = 'cairn.setup/1';
export const SETUP_STEPS = Object.freeze(['checks', 'brain', 'preset', 'install', 'verify', 'next']);
const TITLES = { checks: 'Checks', brain: 'Brain', preset: 'Preset', install: 'Install', verify: 'Verify', next: 'Next steps' };
export const DEFAULT_BRAIN_FOLDER = 'cairn-brain';

/** A path as a command argument: quoted when it holds a space or a quote (Windows paths often do). */
export const quoteArg = (value) => (/[\s"'&|<>^]/.test(String(value)) ? `"${String(value).replace(/"/g, '\\"')}"` : String(value));

/** A folder the user typed, with surrounding quotes (a pasted Windows path) removed, made absolute. */
export function folderArg(raw, cwd = process.cwd()) {
  const text = String(raw ?? '').trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
  if (!text) throw new Error('A brain folder is required');
  if (text.includes('\0')) throw new Error('The brain folder contains a NUL character');
  return resolve(cwd, text);
}

const inside = (parent, child) => {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../') && !isAbsolute(rel));
};
const looksLikeBrain = (path) => existsSync(join(path, '_brain', 'config.json')) || existsSync(join(path, '.obsidian'));

/** Where a new brain goes when none is named: Documents/cairn-brain when Documents exists, else the home folder. */
export function defaultBrainPath(user) {
  const documents = join(user, 'Documents');
  return join(existsSync(documents) ? documents : user, DEFAULT_BRAIN_FOLDER);
}

/** Parses `--tools copilot,claude-code`; throws on an unknown id. */
export function parseTools(raw) {
  const ids = String(raw).split(',').map((item) => item.trim()).filter(Boolean);
  if (ids.length === 0) throw new Error('--tools requires at least one tool id');
  const unknown = ids.filter((id) => !TOOL_IDS.includes(id));
  if (unknown.length > 0) throw new Error(`Unknown tool: ${unknown.join(', ')} (one of ${TOOL_IDS.join(', ')})`);
  return [...new Set(ids)];
}

const step = (id, fields) => ({ id, title: TITLES[id], status: 'done', already: false, message: '', written: [], wouldWrite: [], notes: [], ...fields });

/**
 * Runs the guided setup. `mode` is `apply` (writes, after asking when `ask` is given), `dry-run`
 * (never writes) or `plan` (no terminal to ask in and no --yes: never writes, exit 2).
 * Seams: `ask(question, fallback)` returns the answer (only given when stdin is a terminal and
 * --yes is not set); `log(line)` prints progress; `env`, `platform`, `detectTools`, `adapters`, `cwd`.
 * @returns {Promise<{schema: string, mode: string, home: string, tools: string[], steps: object[], exitCode: number}>}
 */
export async function runSetupFlow(options = {}, seams = {}) {
  const {
    home: homeOption, brain: brainOption, template: templateOption, preset: presetOption, tools: toolsOption,
    mode = 'apply',
  } = options;
  const {
    ask = null, log = () => {}, env = process.env, platform = process.platform, detectTools,
    adapters: allAdapters = INSTALL_ADAPTERS, cwd = process.cwd(),
  } = seams;
  const write = mode === 'apply';
  const notWritten = mode === 'dry-run' ? 'dry run: nothing written' : 'plan only: nothing written';
  const root = cairnHome(homeOption, env);
  const user = userHome(root);
  const homeFlag = homeOption === undefined ? '' : ` --home ${quoteArg(root)}`;
  const steps = [];
  const report = (result) => {
    steps.push(result);
    log(result);
    return result;
  };
  const skipRest = (from, why) => {
    for (const id of SETUP_STEPS.slice(SETUP_STEPS.indexOf(from))) report(step(id, { status: 'skipped', message: why }));
  };

  // 1. Checks: Node and the tools doctor finds, the leading tool first, only the tools present.
  let config;
  try {
    config = loadConfig({ home: root, env });
  } catch (error) {
    report(step('checks', { status: 'failed', message: error.message, fix: `Fix or delete ${configPath({ home: root, env })}` }));
    skipRest('brain', 'skipped: the checks failed');
    return finish();
  }
  const doctor = doctorReport({
    home: root, env, platform,
    ...(config.vault && existsSync(config.vault) ? { vault: config.vault } : {}),
    ...(detectTools ? { detectTools } : {}),
  });
  const { node } = doctor;
  const present = doctor.tools.filter(({ present: found }) => found);
  const ordered = [...present].sort((a, b) => (a.id === doctor.leadTool ? -1 : b.id === doctor.leadTool ? 1 : TOOL_IDS.indexOf(a.id) - TOOL_IDS.indexOf(b.id)));
  const detected = ordered.map(({ id, name, via }) => ({ id, name, via, lead: id === doctor.leadTool }));
  const selected = toolsOption ?? ordered.map(({ id }) => id);
  const named = selected.filter((id) => !present.some((tool) => tool.id === id));
  const checks = step('checks', {
    node: { version: node.version, supported: node.supported, minimum: node.minimum },
    detected,
    lead: doctor.leadTool,
    selected,
    message: `Node ${node.version}${node.supported ? '' : ` (unsupported: ${node.message})`}; ${detected.length === 0 ? 'no AI tool detected' : `tools found: ${detected.map(({ name, lead }) => `${name}${lead ? ' (leading)' : ''}`).join(', ')}`}.`,
  });
  if (toolsOption) checks.notes.push(`--tools: installing for ${selected.map((id) => NEUTRAL_NAME[id] ?? id).join(', ')}.`);
  for (const id of named) checks.notes.push(`${NEUTRAL_NAME[id] ?? id} was not detected on this computer; it is installed because --tools names it.`);
  if (!node.supported) {
    report({ ...checks, status: 'failed', fix: 'Install a patched Node 22, 24 or 26, then run cairn setup again.' });
    skipRest('brain', 'skipped: Node is not supported');
    return finish();
  }
  report(checks);

  // 2. Brain: the configured one, an existing folder to attach, or a new one from a template.
  let brainPath = null;
  report(await brainStep());

  // 3. Preset.
  let presetPlan = null;
  report(await presetStep());

  // 4. Install, previewed per tool, applied after confirmation.
  const install = report(await installStep());

  // 5. Verify, per tool.
  report(verifyStep(install));

  // 6. Next steps.
  const next = [`cairn hub${homeFlag}`, `cairn brief${homeFlag}`];
  const lead = selected[0];
  const nextStep = step('next', {
    commands: next,
    message: `Open the hub, then read today's brief.${lead ? ` Then start a new session in ${NEUTRAL_NAME[lead] ?? lead} and ask the coordinator to search your brain.` : ''}`,
  });
  if (mode === 'plan') nextStep.notes.push('Nothing was written: there is no terminal to ask in. Run `cairn setup` in a terminal, or add --yes to apply this plan.');
  if (mode === 'dry-run') nextStep.notes.push('Dry run: nothing was written. Run without --dry-run to apply.');
  report(nextStep);
  return finish();

  function finish() {
    const failed = steps.some(({ status }) => status === 'failed');
    return {
      schema: SETUP_SCHEMA,
      mode,
      home: root,
      tools: selected ?? [],
      steps,
      exitCode: failed ? 1 : mode === 'plan' ? 2 : 0,
    };
  }

  async function brainStep() {
    const file = configPath({ home: root, env });
    const configured = config.vault && existsSync(config.vault) ? resolve(config.vault) : null;
    const fromEnv = env.CAIRN_BRAIN && existsSync(env.CAIRN_BRAIN) ? resolve(env.CAIRN_BRAIN) : null;
    let target;
    let chosenBy;
    try {
      if (brainOption !== undefined) { target = folderArg(brainOption, cwd); chosenBy = '--brain'; }
      else if (configured) { brainPath = configured; return step('brain', { already: true, path: configured, action: 'configured', message: `Already set up: ${configured}.` }); }
      else if (fromEnv) { brainPath = fromEnv; return step('brain', { already: true, path: fromEnv, action: 'env', message: `Already set up: CAIRN_BRAIN=${fromEnv}.` }); }
      else if (ask) {
        const fallback = defaultBrainPath(user);
        target = folderArg(await ask(`Brain folder: an existing brain to attach, or a new or empty folder to create one in`, fallback), cwd);
        chosenBy = 'you';
      } else { target = defaultBrainPath(user); chosenBy = 'default'; }
    } catch (error) {
      return step('brain', { status: 'failed', message: error.message });
    }
    if (configured && resolve(target) === configured) {
      brainPath = configured;
      return step('brain', { already: true, path: configured, action: 'configured', message: `Already set up: ${configured}.` });
    }
    if (inside(root, target) || inside(target, root)) {
      return step('brain', { status: 'failed', path: target, message: `A brain cannot live inside the Cairn home (${root}), nor contain it. Pick another folder with --brain.` });
    }
    const where = chosenBy === 'default' ? ' (the default place; --brain <folder> picks another)' : '';
    const notes = [];
    if (configured) notes.push(`The configured brain was ${configured}; it is replaced in the config (the folder is not touched).`);
    let action;
    let template = null;
    if (existsSync(target) && !statSync(target).isDirectory()) {
      return step('brain', { status: 'failed', path: target, message: `${target} is a file, not a folder.` });
    }
    if (existsSync(target) && looksLikeBrain(target)) {
      action = 'attach';
      if (templateOption) notes.push(`--template ${templateOption} is not used: ${target} is already a brain.`);
    } else if (existsSync(target) && readdirSync(target).length > 0) {
      return step('brain', { status: 'failed', path: target, message: `${target} is not empty and is not a brain (no _brain or .obsidian folder). Pick an empty folder, a new one, or an existing brain with --brain.` });
    } else {
      action = 'create';
      const ids = shippedTemplateIds();
      template = templateOption ?? (ask ? (await ask(`Template (${ids.join(', ')})`, DEFAULT_TEMPLATE)).trim() || DEFAULT_TEMPLATE : DEFAULT_TEMPLATE);
      if (!ids.includes(template)) return step('brain', { status: 'failed', message: `Unknown brain template ${template}; pick one of ${ids.join(', ')}.` });
    }
    const configWrite = `${file} (vault = ${target})`;
    const wouldWrite = action === 'create' ? [`${target} (a new brain from the ${template} template)`, configWrite] : [configWrite];
    const verb = action === 'create' ? `Create a ${template} brain in ${target}${where}` : `Attach the brain in ${target}${where}`;
    if (!write) return step('brain', { status: 'skipped', action, path: target, template, wouldWrite, notes, message: `Would ${verb[0].toLowerCase()}${verb.slice(1)}; ${notWritten}.` });
    try {
      const written = [];
      if (action === 'create') {
        const composed = composeTemplate(template);
        if (composed.findings.length > 0) throw new Error(`Brain template ${template} is not usable: ${composed.findings.map(({ message }) => message).join('; ')}`);
        const owner = env.USERNAME ?? env.USER ?? 'me';
        materializeTemplate(composed, target, { owner, record: true });
        written.push(target);
      }
      saveConfig(setConfigValue(loadConfig({ home: root, env }), 'vault', target), { home: root, env });
      config = loadConfig({ home: root, env });
      written.push(file);
      brainPath = target;
      return step('brain', { action, path: target, template, written, notes, message: `${action === 'create' ? `Created a ${template} brain in` : 'Attached the brain in'} ${target}${where}.` });
    } catch (error) {
      return step('brain', { status: 'failed', action, path: target, notes, message: error.message });
    }
  }

  async function presetStep() {
    const file = configPath({ home: root, env });
    const current = appliedPreset({ home: root });
    let presets;
    try {
      presets = listPresets({ home: root }).filter(({ id, findings }) => id && !findings.some(({ severity }) => severity === 'error'))
        .map(({ id, preset }) => ({ id, title: preset?.title ?? id, for: preset?.for ?? '' }));
    } catch (error) {
      return step('preset', { status: 'failed', message: `Presets not read: ${error.message}` });
    }
    if (current) {
      if (presetOption && presetOption !== current.id && presetOption !== current.id.split(':').pop()) {
        return step('preset', { status: 'skipped', applied: current.id, presets, message: `Preset ${current.id} is applied; ${presetOption} was not applied. Run \`cairn preset revert${homeFlag}\` first to switch.` });
      }
      return step('preset', { already: true, applied: current.id, presets, message: `Already set up: preset ${current.id}.` });
    }
    let chosen = presetOption ?? null;
    if (!chosen && ask && presets.length > 0) {
      log({ list: presets.map(({ id, title, for: audience }, index) => `${String(index + 1).padStart(2)}. ${id}  ${title}${audience ? `: ${audience}` : ''}`) });
      const answer = (await ask('Preset number or id (empty: none, keep the default packs)', '')).trim();
      if (answer) chosen = /^\d+$/.test(answer) ? presets[Number(answer) - 1]?.id ?? answer : answer;
    }
    if (!chosen) {
      return step('preset', { status: 'skipped', presets, message: `No preset chosen: the default packs stay.${presets.length > 0 ? ' --preset <id> picks one.' : ''}` });
    }
    try {
      const plan = planPreset(chosen, { home: root });
      presetPlan = plan;
      const summary = `${plan.id} (${plan.title}; packs added: ${plan.packs.added.join(', ') || 'none'}${plan.models ? `; model preset ${plan.models.to}` : ''})`;
      const notes = plan.warnings.map(({ rule, message }) => `${rule}: ${message}`);
      if (!write) return step('preset', { status: 'skipped', preset: plan.id, presets, notes, wouldWrite: [`${file} (preset ${plan.id})`], message: `Would apply preset ${summary}; ${notWritten}.` });
      applyPreset(chosen, { home: root });
      return step('preset', { preset: plan.id, presets, notes, written: [file], message: `Applied preset ${summary}. \`cairn preset revert\` undoes it.` });
    } catch (error) {
      return step('preset', { status: 'failed', presets, message: error.message });
    }
  }

  async function installStep() {
    let installedBefore = [];
    try {
      installedBefore = (readJson(join(root, 'rendered', 'install', 'manifest.json'))?.files ?? []).map(({ adapter }) => adapter);
    } catch { installedBefore = []; }
    // Tools Cairn installed earlier stay in the render: leaving one out would remove its files.
    const ids = new Set([...selected, ...installedBefore.filter((id) => TOOL_IDS.includes(id))]);
    if (ids.has('vscode')) ids.add('copilot'); // VS Code reads the files the Copilot adapter writes.
    const adapters = allAdapters.filter(({ id }) => ids.has(id));
    if (selected.length === 0) {
      return step('install', { status: 'skipped', message: `No AI tool detected: nothing to install into. Install Copilot, VS Code, Kiro or Claude Code (or name one with --tools), then run cairn setup again.` });
    }
    const kept = [...ids].filter((id) => !selected.includes(id) && id !== 'copilot');
    const notes = kept.length > 0 ? [`Also kept up to date because Cairn is installed there already: ${kept.map((id) => NEUTRAL_NAME[id] ?? id).join(', ')}.`] : [];
    if (ids.has('copilot') && !selected.includes('copilot')) notes.push('The Copilot files in ~/.copilot are rendered too: VS Code reads them.');
    let plan;
    try {
      // A preset previewed but not applied (dry run, plan) is previewed with its packs and models.
      const preview = !write && presetPlan ? { packs: presetPlan.packs.after, ...(presetPlan.models ? { models: presetPlan.config.models } : {}) } : {};
      plan = await planInstall({ home: root, adapters, ...preview });
    } catch (error) {
      return step('install', { status: 'failed', notes, message: `Install preview failed: ${error.message}` });
    }
    const byTool = new Map();
    for (const change of plan.changes) {
      const key = TOOL_IDS.includes(change.adapter) ? change.adapter : 'cairn';
      if (!byTool.has(key)) byTool.set(key, []);
      byTool.get(key).push({ path: change.path, action: change.operation === 'delete' ? 'delete' : change.previousExists ? 'update' : 'create' });
    }
    const previewRows = [...byTool].map(([tool, files]) => ({ tool, files }));
    const skipped = plan.skipped.map(({ path, reason }) => `${path}: ${reason} (left as it is; cairn install --force overwrites it)`);
    notes.push(...skipped, ...plan.warnings.map(({ rule, message }) => `${rule}: ${message}`));
    if (plan.changes.length === 0) {
      return step('install', { already: true, preview: [], notes, message: `Already set up: Cairn is installed for ${[...ids].map((id) => NEUTRAL_NAME[id] ?? id).join(', ')}; nothing to change.` });
    }
    const wouldWrite = plan.changes.map(({ path }) => path);
    const count = `${plan.changes.length} file(s) for ${previewRows.map(({ tool }) => (tool === 'cairn' ? 'Cairn' : NEUTRAL_NAME[tool] ?? tool)).join(', ')}`;
    if (!write) return step('install', { status: 'skipped', preview: previewRows, wouldWrite, notes, message: `Would write ${count}; ${notWritten}.` });
    if (ask) {
      log({ preview: previewRows });
      const answer = (await ask(`Apply these ${plan.changes.length} change(s)? A backup is made first (y/N)`, 'n')).trim().toLowerCase();
      if (!['y', 'yes', 'o', 'oui'].includes(answer)) {
        return step('install', { status: 'skipped', preview: previewRows, wouldWrite, notes, message: `Not applied (you said no). \`cairn install --apply${homeFlag}\` applies it later.` });
      }
    }
    try {
      const result = await runInstall({ home: root, apply: true, adapters });
      return step('install', { preview: previewRows, written: result.changed, backup: result.backup, notes, message: `Wrote ${count}. Backup ${result.backup}; \`cairn rollback${homeFlag}\` restores it.` });
    } catch (error) {
      return step('install', { status: 'failed', preview: previewRows, notes, message: `Install failed: ${error.message}` });
    }
  }

  function verifyStep(install) {
    if (!write) return step('verify', { status: 'skipped', message: `Not run (${notWritten}).` });
    if (install.status === 'failed') return step('verify', { status: 'skipped', message: 'Not run: the install failed.' });
    if (install.status === 'skipped') return step('verify', { status: 'skipped', message: `Not run: the install was not applied. \`cairn verify${homeFlag}\` checks it later.` });
    if (selected.length === 0) return step('verify', { status: 'skipped', message: 'Not run: Cairn is installed in no tool.' });
    let result;
    try {
      result = verifyInstall({ home: root, env, platform });
    } catch (error) {
      return step('verify', { status: 'failed', message: `Verify failed to run: ${error.message}` });
    }
    const tools = result.tools.filter(({ id, installed }) => installed && selected.includes(id)).map(({ id, name, status, checks: rows }) => ({
      id, name, status, failing: rows.filter((row) => row.status !== 'ok').map(({ check, status: rowStatus, message, fix }) => ({ check, status: rowStatus, message, ...(fix ? { fix } : {}) })),
    }));
    const missing = selected.filter((id) => !tools.some((tool) => tool.id === id));
    const failed = tools.some(({ status }) => status === 'fail') || missing.length > 0;
    const notes = missing.map((id) => `${NEUTRAL_NAME[id] ?? id}: not installed, nothing to verify.`);
    return step('verify', {
      status: failed ? 'failed' : 'done',
      tools,
      notes,
      message: `${tools.map(({ name, status }) => `${name} ${status}`).join(', ') || 'nothing verified'}. Details: cairn verify${homeFlag}.`,
    });
  }
}
