import { appliedPreset, applyPreset, findPreset, listPresets, planPreset, revertPreset } from '../../core/presets.mjs';

const USAGE = `preset requires one of:
  list [--json] [--home <dir>]
  show <id> [--json] [--home <dir>]
  apply <id> [--apply] [--json] [--home <dir>]     (a dry run unless --apply)
  revert [--dry-run] [--json] [--home <dir>]`;
const ALLOWED = {
  list: ['--json', '--home'],
  show: ['--json', '--home'],
  apply: ['--apply', '--json', '--home'],
  revert: ['--dry-run', '--json', '--home'],
};

function options(args) {
  const values = {};
  const positional = [];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--home') {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error('--home requires a value');
      values[argument] = value;
    } else if (['--json', '--apply', '--dry-run'].includes(argument)) values[argument] = true;
    else if (argument.startsWith('--')) throw new Error(`Unknown preset option: ${argument}`);
    else positional.push(argument);
  }
  return { values, positional };
}

const mark = { error: 'ERROR', warn: 'warn ', info: 'info ' };
const list = (items) => (items.length > 0 ? items.join(', ') : 'none');

function printPlan(plan, { applied }) {
  const lines = [`${applied ? 'Applied' : 'Would apply'} preset ${plan.id} ${plan.version}: ${plan.title}.`];
  lines.push(`  Packs to add: ${list(plan.packs.added)}${plan.packs.added.length > 0 ? ` (enabled after: ${plan.packs.after.join(', ')})` : ' (all already enabled)'}`);
  if (plan.models) lines.push(`  Model preset: ${plan.models.from ?? 'none'} -> ${plan.models.to}`);
  if (plan.brain) lines.push(`  Brain template: ${plan.brain.template} (not created by the preset; run \`${plan.brain.command}\` for a new brain)`);
  if (plan.highlight.length > 0) lines.push(`  Agents to start with: ${plan.highlight.join(', ')}`);
  if (plan.notRead.length > 0) lines.push(`  Not read by this version: ${plan.notRead.join(', ')}`);
  for (const warning of plan.warnings) lines.push(`  warn ${warning.rule}: ${warning.message}`);
  lines.push(applied
    ? '  Recorded in config.preset; `cairn preset revert` undoes exactly this. Run `cairn install --apply` to render the packs into your tools.'
    : '  Dry run: nothing written. Add --apply to write the config.');
  console.log(lines.join('\n'));
}

export async function runPreset(args) {
  try {
    const { values, positional } = options(args);
    const [command, id, ...extra] = positional;
    if (!Object.hasOwn(ALLOWED, command ?? '')) throw new Error(USAGE);
    const unknown = Object.keys(values).filter((key) => !ALLOWED[command].includes(key));
    if (unknown.length > 0) throw new Error(`${unknown.join(', ')} does not apply to preset ${command}`);
    if (extra.length > 0) throw new Error(USAGE);
    const home = values['--home'];
    const json = Boolean(values['--json']);
    const print = (value) => console.log(JSON.stringify(value, null, 2));

    if (command === 'list' || command === 'revert') {
      if (id) throw new Error(`preset ${command} takes no id`);
    } else if (!id) throw new Error(`preset ${command} requires a preset id (\`cairn preset list\` shows them)`);

    if (command === 'list') {
      const current = appliedPreset({ home });
      const presets = listPresets({ home }).filter(({ id: presetId }) => presetId).map((entry) => ({
        id: entry.id, pack: entry.pack, name: entry.name, title: entry.preset?.title ?? null, for: entry.preset?.for ?? null,
        version: entry.preset?.version ?? null, packs: entry.preset?.packs?.enable ?? [], applied: current?.id === entry.id,
        valid: !entry.findings.some(({ severity }) => severity === 'error'),
      }));
      if (json) print({ schema: 'cairn.preset-list/1', applied: current?.id ?? null, presets });
      else if (presets.length === 0) console.log('No presets: no installed pack ships one.');
      else {
        const width = Math.max(...presets.map(({ id: presetId }) => presetId.length));
        for (const item of presets) console.log(`${item.applied ? '*' : ' '} ${item.id.padEnd(width)}  ${item.title ?? '?'}${item.valid ? '' : '  (invalid: see cairn lint)'}`);
        console.log(current ? `\n* applied. \`cairn preset revert\` undoes it.` : '\nApply one with `cairn preset apply <id>` (a dry run first).');
      }
      return 0;
    }
    if (command === 'show') {
      const entry = findPreset(id, { home });
      const applied = appliedPreset({ home })?.id === entry.id;
      if (json) { print({ schema: 'cairn.preset-show/1', id: entry.id, pack: entry.pack, file: entry.file, applied, preset: entry.preset, findings: entry.findings }); return 0; }
      const preset = entry.preset ?? {};
      console.log([
        `${entry.id} ${preset.version ?? '?'}${applied ? ' (applied)' : ''}`,
        `  ${preset.title ?? '?'}: ${preset.for ?? ''}`,
        `  Packs: ${list(preset.packs?.enable ?? [])}`,
        ...(preset.models ? [`  Model preset: ${preset.models}`] : []),
        ...(preset.brain?.template ? [`  Brain template: ${preset.brain.template}`] : []),
        ...(preset.agents?.highlight ? [`  Agents to start with: ${list(preset.agents.highlight)}`] : []),
        `  File: ${entry.file}`,
        ...entry.findings.map((finding) => `  ${mark[finding.severity]} ${finding.rule}: ${finding.message}`),
      ].join('\n'));
      return 0;
    }
    if (command === 'apply') {
      const write = Boolean(values['--apply']);
      try {
        if (write) {
          const plan = applyPreset(id, { home });
          if (json) print({ schema: 'cairn.preset-apply/1', ...plan, applied: true }); else printPlan(plan, { applied: true });
        } else {
          const { config, ...plan } = planPreset(id, { home });
          if (json) print({ schema: 'cairn.preset-apply/1', ...plan, applied: false, dryRun: true }); else printPlan(plan, { applied: false });
        }
      } catch (error) {
        // Re-running the same apply is idempotent: nothing to do, exit 0.
        if (!error.alreadyApplied) throw error;
        const { id: applied, version } = error.alreadyApplied;
        if (json) print({ schema: 'cairn.preset-apply/1', id: applied, version, applied: true, changed: false, alreadyApplied: true });
        else console.log(`Preset ${applied} ${version} is already applied: nothing to do. \`cairn preset revert\` undoes it.`);
      }
      return 0;
    }
    const result = revertPreset({ home, dryRun: Boolean(values['--dry-run']) });
    if (json) print({ schema: 'cairn.preset-revert/1', ...result });
    else {
      console.log([
        `${result.dryRun ? 'Would revert' : 'Reverted'} preset ${result.id}.`,
        `  Packs disabled: ${list(result.removed)} (enabled now: ${result.packs.join(', ')})`,
        ...(result.models ? [`  Model preset: ${result.models.from} -> ${result.models.to ?? 'none'}`] : []),
        ...result.notes.map((note) => `  note: ${note}`),
        ...(result.dryRun ? ['  Dry run: nothing written.'] : []),
      ].join('\n'));
    }
    return 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}
