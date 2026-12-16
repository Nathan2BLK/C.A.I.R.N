// `cairn brain template <list|show|validate|new>`: the brain templates `cairn init --template` uses.
// In Cairn the word "template" alone names a creative template (a pack kind), so brain templates
// are always addressed under `cairn brain template`.
import { composeTemplate } from '../../core/brain/templates/compose.mjs';
import { availableTemplateIds, packTemplates } from '../../core/brain/templates/registry.mjs';
import { DEFAULT_EXTENDS, scaffoldTemplate } from '../../core/brain/templates/scaffold.mjs';
import { describeTemplate, validateTemplate } from '../../core/brain/templates/validate.mjs';

const USAGE = `Usage:
  cairn brain template list [--json]
  cairn brain template show <id|folder> [--json]
  cairn brain template validate <id|folder> [--json]
  cairn brain template new <id> [--dir <folder>] [--extends <id>] [--zones "Admin,Health,..."]
`;

const printJson = (value) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);

function parse(args, valued = []) {
  const options = { json: false, positional: [] };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--json') options.json = true;
    else if (valued.includes(argument)) {
      const next = args[index + 1];
      if (next === undefined || next.startsWith('--')) throw new Error(`${argument} requires a value`);
      options[argument.slice(2)] = next;
      index += 1;
    } else if (argument.startsWith('--')) throw new Error(`Unknown brain template option: ${argument}`);
    else options.positional.push(argument);
  }
  return options;
}

function table(rows) {
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => String(row[column]).length)));
  return rows.map((row) => row.map((cell, column) => String(cell).padEnd(widths[column])).join('  ').trimEnd()).join('\n');
}

const labels = (zone) => (zone.defaults ? [zone.defaults.classification, zone.defaults.privacy].filter(Boolean).join('/') : '-');

function list(options) {
  if (options.positional.length > 0) throw new Error('brain template list takes no argument');
  const fromPacks = new Map(packTemplates().map((found) => [found.ref, found.pack]));
  const templates = availableTemplateIds().map((ref) => ({ ...describeTemplate(composeTemplate(ref)), id: ref, pack: fromPacks.get(ref) ?? null }));
  if (options.json) {
    printJson({
      schemaVersion: 1,
      templates: templates.map(({ id, pack, title, description, version, extends: base, zones, ownZones, files }) => ({
        id, pack, title, description, version, extends: base, zones: zones.length, ownZones, files,
      })),
    });
    return 0;
  }
  process.stdout.write(`${table([
    ['ID', 'TITLE', 'VERSION', 'ZONES', 'EXTENDS', 'FROM'],
    ...templates.map((template) => [template.id, template.title, template.version, template.zones.length, template.extends ?? '-', template.pack ? `${template.pack} pack` : 'Cairn']),
  ])}\n\n`);
  for (const template of templates) process.stdout.write(`${template.id}: ${template.description}\n`);
  process.stdout.write('\nCreate a vault from one: cairn init --template <id> --vault <dir>\n');
  return 0;
}

function show(options) {
  if (options.positional.length !== 1) throw new Error('Usage: cairn brain template show <id|folder> [--json]');
  const composed = composeTemplate(options.positional[0]);
  const template = describeTemplate(composed);
  if (options.json) {
    printJson({ schemaVersion: 1, template, findings: composed.findings });
    return composed.findings.length === 0 ? 0 : 2;
  }
  if (composed.findings.length > 0) {
    for (const finding of composed.findings) process.stdout.write(`${finding.code}: ${finding.message}\n`);
    process.stdout.write('This template has findings; run cairn brain template validate for the full report.\n');
    return 2;
  }
  process.stdout.write(`${template.title} (${template.id} ${template.version})\n${template.description}\n\n`);
  process.stdout.write(`Extends: ${template.extends ? template.chain.slice(0, -1).reverse().join(' <- ') : 'nothing'}\n`);
  if (template.omitted.length > 0) process.stdout.write(`Omits:   ${template.omitted.join(', ')}\n`);
  process.stdout.write(`Files:   ${template.files} (${template.ownFiles} of its own)\n`);
  process.stdout.write(`Zones:   ${template.zones.length} (${template.ownZones} of its own)\n\n`);
  process.stdout.write(`${table([
    ['ZONE', 'COLOUR', 'LABELS', 'TYPES', 'FROM', 'PURPOSE'],
    ...template.zones.map((zone) => [zone.folder, zone.colour, labels(zone), zone.types.join(',') || '-', zone.from, zone.purpose]),
  ])}\n`);
  const routed = template.zones.filter((zone) => zone.roles.length > 0);
  if (routed.length > 0) {
    process.stdout.write('\nDefault folder of a new note, by type role:\n');
    for (const zone of routed) process.stdout.write(`  ${zone.roles.join(', ')} -> ${zone.folder}/\n`);
  }
  return 0;
}

function validate(options) {
  if (options.positional.length !== 1) throw new Error('Usage: cairn brain template validate <id|folder> [--json]');
  const report = validateTemplate(options.positional[0]);
  if (options.json) printJson({ schemaVersion: 1, ...report });
  else if (report.ok) {
    process.stdout.write(`Valid: ${report.template.id} ${report.template.version} (${report.template.zones.length} zones, ${report.template.files} files).\n`);
  } else {
    for (const finding of report.findings) process.stdout.write(`${finding.code}: ${finding.message}\n`);
    process.stdout.write(`${report.findings.length} finding(s); the template is refused.\n`);
  }
  return report.ok ? 0 : 2;
}

function create(options) {
  if (options.positional.length !== 1) throw new Error('Usage: cairn brain template new <id> [--dir <folder>] [--extends <id>] [--zones "A,B"]');
  const zones = (options.zones ?? '').split(',').map((zone) => zone.trim()).filter(Boolean);
  const result = scaffoldTemplate({
    id: options.positional[0], dir: options.dir, extends: options.extends ?? DEFAULT_EXTENDS, zones,
  });
  if (options.json) printJson({ schemaVersion: 1, dir: result.dir, written: result.written, template: result.report.template });
  else {
    process.stdout.write(`Created brain template ${options.positional[0]} at ${result.dir}\n`);
    for (const file of result.written) process.stdout.write(`  ${file}\n`);
    process.stdout.write(`Next steps:\n  edit template.json and the index notes\n  cairn brain template validate ${result.dir}\n  cairn init --template ${result.dir} --vault <dir>\n`);
  }
  return 0;
}

/** Exit codes: 0 done, 1 usage or unknown template, 2 the template has findings. */
export function runBrainTemplate(args = []) {
  const [action, ...rest] = args;
  try {
    if (action === 'list') return list(parse(rest));
    if (action === 'show') return show(parse(rest));
    if (action === 'validate') return validate(parse(rest));
    if (action === 'new') return create(parse(rest, ['--dir', '--extends', '--zones']));
    process.stderr.write(action ? `Unknown brain template command: ${action}\n${USAGE}` : USAGE);
    return 1;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}
