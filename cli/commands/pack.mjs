import { assertPolicyAllows } from '../../core/policy/org.mjs';
import { listPackDefinitions, packAgentToggle, packFindings, packModuleChange, packModuleStates, modulesOn, packStatus, packToggle, readPackRecords, renamedPackMessage, setPackAgentEnabled, setPackEnabled, setPackModules } from '../../core/packs.mjs';
import { PackSourceError, addPack, removePack, updatePack } from '../../core/pack-source/add.mjs';
import { SCAFFOLD_KINDS, scaffoldPack } from '../../core/pack-source/scaffold.mjs';
import { applyPackUpdates, checkPackUpdates, syncPacks } from '../../core/pack-source/updates.mjs';
import { validatePack } from '../../core/pack-source/validate.mjs';
import { formatReview, reviewPack } from '../../core/pack-source/review.mjs';
import { formatNeeds, needsReport } from '../../core/pack-source/needs.mjs';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { PackIndexError, loadPackIndex, searchPackIndex, shippedPackIds } from '../../core/pack-source/pack-index.mjs';
import { featureOffMessage } from '../../core/features.mjs';
import { currentVersion } from '../../core/version.mjs';
import { findVault } from '../../core/brain/config.mjs';
import { migratePack } from '../../core/pack-source/migrate.mjs';
import { syncPackBrains } from '../../core/brain/pack-brains.mjs';

// A pack may bring a brain: after a pack changes, its brain joins, follows or leaves the list of brains.
function followPackBrains(home, dryRun) {
  if (dryRun) return;
  let vault = null;
  try { vault = findVault(); } catch { vault = null; }
  if (!vault) return;
  try {
    const plan = syncPackBrains(vault, { home });
    for (const { id, pack } of plan.add) process.stderr.write(`Brain ${id} added: it comes with the pack ${pack} (read-only).\n`);
    for (const { id } of plan.update) process.stderr.write(`Brain ${id} follows its pack.\n`);
    for (const { id, pack } of plan.remove) process.stderr.write(`Brain ${id} removed with the pack ${pack}.\n`);
    for (const { pack, by } of plan.shadowed) process.stderr.write(`The pack ${pack} brings a brain you already have as ${by}: yours is kept.\n`);
  } catch (error) {
    process.stderr.write(`The brains that come with packs were not updated: ${error.message}\n`);
  }
}

// The modules of a pack as text: what is on, what each brings and what it costs every turn.
const PART_LABELS = { agents: 'agent', skills: 'skill', modes: 'mode', mcp: 'MCP server', recipes: 'recipe' };
function formatModules({ modules, profiles, profile }) {
  const brings = (counts) => Object.entries(counts).filter(([, count]) => count).map(([kind, count]) => `${count} ${PART_LABELS[kind]}${count > 1 ? 's' : ''}`).join(', ');
  return [
    ...modules.flatMap((module) => [
      `${module.on ? '[on] ' : '[off]'} ${module.id}: ${module.title}${module.chosen ? '' : ' (as the author proposes)'}`,
      `      ${module.description}`,
      `      ${brings(module.counts)}; about ${module.words} words on every turn.${module.needed.length ? ` Needed by the mode ${module.needed.join(', ')}.` : ''}`,
    ]),
    ...(profiles.length ? ['', 'Profiles:', ...profiles.map((item) => `${item.id === profile ? '*' : ' '} ${item.id}: ${item.title} (${item.modules.join(', ') || 'the base only'})`)] : []),
    '', 'What no module names is always there.',
  ];
}

const USAGE = `pack requires one of:
  list | info <name> | enable <name> [--force] | disable <name>      [--dry-run] [--home <dir>]
  agent <pack> <agent> on|off                                        [--dry-run] [--home <dir>]
  modules <pack>                                                     [--json] [--home <dir>]
  module <pack> <module> on|off                                      [--dry-run] [--home <dir>]
  profile <pack> <profile | default>                                 [--dry-run] [--home <dir>]
  new <id> [--dir <folder>] [--title <text>] [--description <text>] [--kinds ${SCAFFOLD_KINDS.join(',')}]
  validate [<folder>] [--strict] [--json] [--org]
  card <name | folder> [--check] [--json] [--org] [--home <dir>]
  review <name | folder> [--json] [--home <dir>]
  migrate <folder> [--write] [--json]
  add <git https URL | folder> [--ref <tag|commit>] [--sha256 <hash>] [--org] [--strict] [--dry-run] [--home <dir>]
  update <name> [<folder>] [--ref <tag|commit>] [--sha256 <hash>] [--strict] [--dry-run] [--yes] [--home <dir>]
  update --all [--strict] [--dry-run] [--yes] [--home <dir>]
  outdated [<name>...] [--json] [--home <dir>]
  search [terms] [--index <file|https URL>] [--json]
  sync [--dry-run] [--home <dir>]
  remove <name> [--dry-run] [--home <dir>]`;
const VALUE_OPTIONS = new Set(['--home', '--dir', '--title', '--description', '--kinds', '--ref', '--sha256', '--index']);
const FLAG_OPTIONS = new Set(['--dry-run', '--strict', '--json', '--org', '--all', '--force', '--yes', '--check', '--write']);
const ALLOWED = {
  list: ['--home'], info: ['--home'], agent: ['--home', '--dry-run'], enable: ['--home', '--dry-run', '--force'], disable: ['--home', '--dry-run'],
  modules: ['--home', '--json'], module: ['--home', '--dry-run'], profile: ['--home', '--dry-run'],
  new: ['--dir', '--title', '--description', '--kinds'],
  validate: ['--strict', '--json', '--org'],
  card: ['--home', '--check', '--json', '--org'],
  review: ['--home', '--json'],
  migrate: ['--write', '--json'],
  add: ['--home', '--ref', '--sha256', '--strict', '--dry-run', '--org'],
  update: ['--home', '--ref', '--sha256', '--strict', '--dry-run', '--all', '--yes'],
  remove: ['--home', '--dry-run'],
  outdated: ['--home', '--json'],
  sync: ['--home', '--dry-run'],
  search: ['--index', '--json'],
};

function options(args) {
  const values = {};
  const positional = [];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (VALUE_OPTIONS.has(argument)) {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error(`${argument} requires a value`);
      values[argument] = value;
    } else if (FLAG_OPTIONS.has(argument)) {
      values[argument] = true;
    } else if (argument.startsWith('--')) {
      throw new Error(`Unknown pack option: ${argument}`);
    } else {
      positional.push(argument);
    }
  }
  return { values, positional };
}

function printOutdated(result) {
  if (result.packs.length === 0) {
    console.log('No pack added from a git repository. Add one with: cairn pack add <https URL> [--ref <tag>]');
    return;
  }
  for (const row of result.packs) {
    const pinned = `${row.version}${row.ref ? ` (${row.ref})` : ''}`;
    if (row.error) console.log(`${row.id}  ${pinned}  could not check: ${row.error.text}`);
    else if (row.update) console.log(`${row.id}  ${pinned}  ->  ${row.latest.ref ?? row.latest.commit.slice(0, 12)}${row.latest.ref && row.track !== 'version-tag' ? ` (${row.latest.commit.slice(0, 12)})` : ''}${row.major ? '  major version: read its changelog first' : ''}`);
    else console.log(`${row.id}  ${pinned}  up to date${row.track === 'commit' ? ` (pinned to a commit${row.newestTag ? `; newest tag ${row.newestTag}` : ''})` : ''}`);
  }
  console.log(result.available ? `${result.available} update(s) available: cairn pack update --all (or cairn pack update <name>).` : 'Every pack is up to date.');
}

const STATUS = { shipped: 'shipped with Cairn', 'shipped-elsewhere': 'shipped with another Cairn version', installable: 'installable' };

function printSearch(result) {
  console.log(`Pack index: ${result.source}${result.remote ? ' (fetched)' : ''}`);
  if (result.packs.length === 0) {
    console.log(`No pack matches ${result.terms.map((term) => `"${term}"`).join(' ')} (${result.total} in the index).`);
    return;
  }
  for (const pack of result.packs) {
    console.log(`${pack.id}  ${pack.title}  [${STATUS[pack.status]}]`);
    console.log(`  ${pack.description}`);
    console.log(`  tags: ${pack.tags.join(', ')}; Cairn ${pack.cairn}; maintainer: ${pack.maintainer}`);
    console.log(`  ${pack.command}`);
  }
  console.log(`${result.packs.length} of ${result.total} pack(s). An index lists packs; it does not vouch for them: read a pack before you add it (cairn pack validate).`);
}

// `cairn pack search`: the public pack index, searched offline unless --index is an https URL.
async function packSearch(terms, values) {
  let loaded;
  try {
    loaded = await loadPackIndex(values['--index']);
  } catch (error) {
    if (error instanceof PackIndexError) {
      console.error(error.message);
      return 1;
    }
    throw error;
  }
  const packs = searchPackIndex(loaded.index, terms, { shipped: shippedPackIds() });
  const result = { schema: 'cairn.pack-search/1', source: loaded.source, remote: loaded.remote, terms, total: loaded.index.packs.length, packs };
  if (values['--json']) console.log(JSON.stringify(result, null, 2)); else printSearch(result);
  return 0;
}

function printValidation(report) {
  const mark = { error: 'ERROR', warn: 'warn ', info: 'info ' };
  if (report.pack) console.log(`${report.pack.id} ${report.pack.version ?? '?'}  ${report.pack.sha256 ?? ''}`);
  for (const finding of report.findings) console.log(`${mark[finding.severity]} ${finding.rule}${finding.file ? ` (${finding.file})` : ''}: ${finding.message}`);
  console.log(report.ok ? `Valid: meets ${report.contract}.` : `Not valid: does not meet ${report.contract}.`);
}

// What a pack can make your tools do (core/pack-source/capabilities.mjs), on stderr beside the JSON.
function printCapabilities(id, facts) {
  if (!facts.length) { console.error(`${id}: no MCP command, auto-approve request, skill with pre-approved tools or commands, or agent tool.`); return; }
  console.error(`What ${id} can make your tools do once enabled:`);
  for (const fact of facts) console.error(`  - ${fact}`);
}

function printCapabilityChange(id, diff) {
  if (!diff || (!diff.added.length && !diff.removed.length)) return;
  console.error(`${id}: capabilities changed:`);
  for (const fact of diff.added) console.error(`  + ${fact}`);
  for (const fact of diff.removed) console.error(`  - ${fact}`);
}

export async function runPack(args) {
  try {
    const { values, positional } = options(args);
    const [command, name, ...extra] = positional;
    if (!Object.hasOwn(ALLOWED, command ?? '')) throw new Error(USAGE);
    // Every pack command prints JSON (or takes --json to): --json is accepted everywhere.
    const unknown = Object.keys(values).filter((key) => key !== '--json' && !ALLOWED[command].includes(key));
    if (unknown.length > 0) throw new Error(`${unknown.join(', ')} does not apply to pack ${command}`);
    const home = values['--home'];
    const dryRun = Boolean(values['--dry-run']);
    const strict = Boolean(values['--strict']);
    // Objects get a schema id (`cairn.pack-<command>/1`) unless they carry one; arrays stay as they are.
    const print = (value, schema = `cairn.pack-${command}/1`) => console.log(JSON.stringify(value && typeof value === 'object' && !Array.isArray(value) ? { schema, ...value } : value, null, 2));

    if (command === 'search') return await packSearch([name, ...extra].filter(Boolean), values);
    if (command === 'validate') {
      if (extra.length > 0) throw new Error('pack validate takes one folder');
      const report = validatePack(name ?? '.', { strict, layer: values['--org'] ? 'org' : 'contribution' });
      if (values['--json']) print(report); else printValidation(report);
      return report.ok ? 0 : 1;
    }
    if (command === 'card') {
      if (!name || extra.length > 0) throw new Error('pack card requires one pack name or folder');
      // A folder wins when it is a pack; else an installed pack by name (an external pack lives in the Cairn home).
      let dir = existsSync(join(name, 'pack.json')) ? name : null;
      let layer = values['--org'] ? 'org' : 'contribution';
      if (!dir) {
        const record = readPackRecords({ home }).find((entry) => entry.id === name && entry.dir);
        if (!record) throw new Error(`Unknown pack or folder: ${name}`);
        dir = record.dir;
        if (record.layer === 'org') layer = 'org';
      }
      const report = validatePack(dir, { layer });
      if (!report.pack?.card) { console.error(`${name} cannot be read as a pack: ${report.findings.filter(({ severity }) => severity === 'error').map(({ message }) => message).join(' ') || 'no card'}`); return 1; }
      const needs = needsReport(report.pack.card, { check: Boolean(values['--check']) });
      const findings = report.findings.filter(({ rule }) => rule.startsWith('card-'));
      if (values['--json']) { print({ card: report.pack.card, needs: needs.needs, offers: needs.offers, unavailable: needs.unavailable, checked: needs.checked, findings }); return 0; }
      const { pack, measured, declared } = report.pack.card;
      console.log(`${pack.title ?? pack.id} (${pack.id} ${pack.version ?? '?'})`);
      if (declared?.summary) console.log(`  ${declared.summary}`);
      if (declared?.audience) console.log(`  For: ${declared.audience}`);
      const counts = measured.counts;
      console.log(`  Holds ${counts.agents} agent(s), ${counts.skills} skill(s), ${counts.modes} mode(s), ${counts.mcp} MCP server(s) (${counts.managedMcp} written into your tools)${counts.recipes ? `, ${counts.recipes} recipe(s) Cairn runs itself` : ''}.`);
      console.log(`  Loaded every turn once enabled: about ${measured.loadedWords.total} words (${measured.loadedWords.rosterWords} roster, ${measured.loadedWords.modeWords} modes${measured.loadedWords.recipeWords ? `, ${measured.loadedWords.recipeWords} recipes` : ''}).`);
      if (measured.modules) console.log(`  Optional modules: ${measured.modules.map((module) => `${module.title} (${module.id}${module.default ? '' : ', off at first'}, ${module.loadedWords} words)`).join('; ')}.`);
      console.log(`  Contacts: ${measured.hosts.length ? measured.hosts.join(', ') : 'no host in its MCP declarations'}.`);
      for (const line of formatNeeds(needs, { id: pack.id })) console.log(line);
      for (const finding of findings) console.log(`${finding.severity === 'info' ? 'info ' : 'warn '} ${finding.rule}: ${finding.message}`);
      return 0;
    }
    if (command === 'migrate') {
      if (!name || extra.length > 0) throw new Error('pack migrate requires the folder of a pack you write');
      const result = migratePack(name, { write: Boolean(values['--write']) });
      if (values['--json']) { print(result); return result.problems.length ? 1 : 0; }
      for (const { file, changes, backup } of result.files) console.log(`${file}\n${changes.map((change) => `  ${change}`).join('\n')}${result.written ? `\n  kept as ${backup}` : ''}`);
      for (const { file, message } of result.problems) console.error(`${file}: ${message}`);
      if (!result.files.length && !result.problems.length) console.log('Already in the current formats: nothing to change.');
      else if (result.files.length && !result.written) console.log('Nothing written. To do it, add --write.');
      return result.problems.length ? 1 : 0;
    }
    if (command === 'review') {
      if (!name || extra.length > 0) throw new Error('pack review requires one pack name or folder');
      let dir = existsSync(join(name, 'pack.json')) ? name : null;
      if (!dir) {
        const record = readPackRecords({ home }).find((entry) => entry.id === name && entry.dir);
        if (!record) throw new Error(`Unknown pack or folder: ${name}`);
        dir = record.dir;
      }
      const review = reviewPack(dir);
      if (values['--json']) print({ pack: name, ...review }); else for (const line of formatReview(review, { id: name })) console.log(line);
      return 0;
    }
    if (command === 'new') {
      if (!name || extra.length > 0) throw new Error('pack new requires one pack id');
      print(scaffoldPack({
        id: name, dir: values['--dir'], title: values['--title'], description: values['--description'],
        ...(values['--kinds'] ? { kinds: values['--kinds'].split(',').map((kind) => kind.trim()).filter(Boolean) } : {}),
      }));
      return 0;
    }
    if (command === 'add') {
      if (!name || extra.length > 0) throw new Error('pack add requires one git https URL or folder');
      const added = addPack({ home, source: name, ref: values['--ref'], sha256: values['--sha256'], strict, dryRun, org: Boolean(values['--org']) });
      print(added);
      printCapabilities(added.added.id, added.added.capabilities?.facts ?? []);
      if (added.added.card) {
        for (const line of formatNeeds(needsReport(added.added.card), { id: added.added.id })) console.error(line);
        // The review reads the staged or installed folder; a dry run leaves `path` where it would go, so only read what exists.
        if (added.path && existsSync(join(added.path, 'pack.json'))) for (const line of formatReview(reviewPack(added.path), { id: added.added.id, limit: 8 })) console.error(line);
        console.error(`Read it all: cairn pack review ${added.added.id}`);
      }
      followPackBrains(home, dryRun);
      return 0;
    }
    if (command === 'outdated') {
      const result = checkPackUpdates({ home, ids: [name, ...extra].filter(Boolean) });
      if (values['--json']) print(result); else printOutdated(result);
      return result.failed ? 2 : 0;
    }
    if (command === 'sync') {
      if (name) throw new Error('pack sync takes no pack name: it puts back every pack packs.lock.json pins');
      const result = syncPacks({ home, dryRun });
      print(result);
      followPackBrains(home, dryRun);
      return result.failed ? 1 : 0;
    }
    if (command === 'update' && values['--all']) {
      if (name || values['--ref'] || values['--sha256']) throw new Error('pack update --all takes no pack name, --ref or --sha256');
      const result = applyPackUpdates({ home, strict, dryRun, yes: Boolean(values['--yes']) });
      print(result);
      for (const item of result.updated) printCapabilityChange(item.id, item.capabilities);
      for (const item of result.held) console.error(`${item.id}: needs your review. ${item.message.replace(/^Refused: /, '')}`);
      followPackBrains(home, dryRun);
      return result.failed.length ? 1 : 0;
    }
    if (command === 'update') {
      if (!name || extra.length > 1) throw new Error('pack update requires a pack name');
      const updated = updatePack({ home, id: name, source: extra[0], ref: values['--ref'], sha256: values['--sha256'], strict, dryRun, yes: Boolean(values['--yes']) });
      print(updated);
      printCapabilityChange(name, updated.capabilities);
      followPackBrains(home, dryRun);
      return 0;
    }
    if (command === 'agent') {
      // One agent of a pack on or off (config packChoices): the rest of the pack stays as it is.
      const [agent, state] = extra;
      if (!name || !agent || !['on', 'off'].includes(state) || extra.length > 2) throw new Error('pack agent requires <pack> <agent> on|off');
      const enabled = state === 'on';
      const plan = dryRun ? packAgentToggle({ home, pack: name, agent, enabled }) : setPackAgentEnabled({ home, pack: name, agent, enabled });
      const { config: _config, ...result } = plan;
      print({ ...result, ...(dryRun ? { dryRun: true } : {}) });
      if (result.unchanged) console.error(`${agent} of ${name} is already ${state}: nothing to do.`);
      else if (!dryRun && result.enabledPack) console.error(`Run \`cairn install --apply\` to ${enabled ? 'add' : 'remove'} ${agent} in your tools.`);
      return 0;
    }
    if (command === 'modules') {
      if (!name || extra.length > 0) throw new Error('pack modules requires one pack name');
      if (!modulesOn(home)) throw new Error(featureOffMessage('pack-modules'));
      if (!listPackDefinitions({ home }).some((entry) => entry.name === name)) throw new Error(`Unknown pack: ${name}`);
      const state = packModuleStates({ home }).get(name) ?? { modules: [], profiles: [], profile: null };
      if (values['--json']) { print({ pack: name, ...state }); return 0; }
      if (!state.modules.length) { console.log(`${name} has no optional modules: it is one piece.`); return 0; }
      for (const line of formatModules(state)) console.log(line);
      return 0;
    }
    if (command === 'module' || command === 'profile') {
      // Optional modules (config packChoices.<pack>.modules): one at a time, or all of them with a profile.
      const [target, state] = extra;
      if (command === 'module' && (!name || !target || !['on', 'off'].includes(state) || extra.length > 2)) throw new Error('pack module requires <pack> <module> on|off');
      if (command === 'profile' && (!name || !target || extra.length > 1)) throw new Error('pack profile requires <pack> <profile | default>');
      const choice = command === 'module' ? { pack: name, module: target, enabled: state === 'on' } : { pack: name, profile: target };
      const plan = dryRun ? packModuleChange({ home, ...choice }) : setPackModules({ home, ...choice });
      const { config: _config, ...result } = plan;
      print({ ...result, ...(dryRun ? { dryRun: true } : {}) });
      if (result.unchanged) console.error(`${name} is already that way: nothing to do.`);
      else if (!result.enabledPack) console.error(`Kept for when ${name} is on: \`cairn pack enable ${name}\`.`);
      else if (!dryRun && result.changed.length) console.error('Run `cairn install --apply` to follow in your tools.');
      return 0;
    }
    if (command === 'remove') {
      if (!name || extra.length > 0) throw new Error('pack remove requires a pack name');
      print(removePack({ home, id: name, dryRun }));
      followPackBrains(home, dryRun);
      return 0;
    }

    if (extra.length > 0) throw new Error(USAGE);
    if (command === 'list' && name) throw new Error('pack list does not accept a pack name');
    if (command !== 'list' && !name) throw new Error(`pack ${command} requires a pack name`);

    const definitions = listPackDefinitions({ home });
    if (command === 'list') {
      const status = packStatus({ home });
      // --json: the versioned envelope; without it, the bare array that 0.x printed (kept for scripts).
      print(values['--json'] ? { packs: status } : status);
      // Enabled packs whose `cairn` range leaves out this Cairn: skipped at render unless forced.
      for (const item of status.filter((entry) => entry.enabled && entry.incompatible)) {
        console.error(item.forced
          ? `warning: ${item.name} ${item.version ?? ''} needs Cairn ${item.cairn}; this is ${currentVersion()}. Loaded anyway (enabled with --force).`
          : `warning: ${item.name} ${item.version ?? ''} needs Cairn ${item.cairn}; this is ${currentVersion()}. It is not loaded: run \`cairn pack update ${item.name}\`, disable it, or \`cairn pack enable ${item.name} --force\`.`);
      }
      for (const item of status.filter((entry) => entry.enabled && entry.rangeMajor)) {
        console.error(`warning: ${item.name} ${item.version ?? ''} declares Cairn ${item.cairn}, made for an earlier major; this is ${currentVersion()}. Loaded anyway (pack-range-major): run \`cairn pack update ${item.name}\` for a newer version, or disable it if it misbehaves.`);
      }
      return 0;
    }
    const pack = definitions.find((entry) => entry.name === name);
    if (command === 'info') {
      if (!pack) throw new Error(renamedPackMessage(name, definitions.map((entry) => entry.name)) ?? `Unknown pack: ${name}`);
      const status = packStatus({ home }).find((entry) => entry.name === name);
      // Resolved together with the enabled packs, so collisions and requirements with them show up.
      const { findings } = packFindings({ home, packs: [...new Set([...packStatus({ home }).filter((item) => item.enabled).map((item) => item.name), name])] });
      print({ ...status, findings: findings.filter((item) => item.pack === name || item.packs?.includes(name)) });
      return 0;
    }

    const enabled = command === 'enable';
    const force = Boolean(values['--force']);
    if (dryRun) {
      // The same checks and the same plan as the real command, without writing the config.
      const plan = packToggle({ home, name, enabled, force });
      assertPolicyAllows({ home, after: plan.config, action: `${enabled ? 'enabling' : 'disabling'} pack ${name}` });
      print({
        name, enabled, dryRun: true, ...(plan.forced ? { forced: plan.forced } : {}), added: plan.added, packs: plan.config.packs,
        ...(plan.warnings.length > 0 ? { warnings: plan.warnings.map(({ rule, message }) => ({ rule, message })) } : {}),
      });
      return 0;
    }
    // Already in that state: nothing is written, and the answer says so (a second run is a no-op).
    const current = packStatus({ home }).find((entry) => entry.name === name);
    // An enabled pack that does not load (made for another Cairn) is not "already enabled": enable checks it.
    if (current && current.enabled === enabled && (!enabled || (current.loaded !== false && !current.incompatible))) {
      print({ name, enabled, unchanged: true });
      console.error(`Pack ${name} is already ${enabled ? 'enabled' : 'disabled'}: nothing to do.`);
      return 0;
    }
    const result = setPackEnabled({ home, name, enabled, force });
    print(result);
    if (result.forced) console.error(`Forced: ${name} ${result.forced.version} declares Cairn ${result.forced.cairn}; this is ${result.forced.running}. It loads anyway until it changes version or is disabled.`);
    if (result.added) console.error(`Also enabled ${result.added.join(', ')}: ${name} requires ${result.added.length > 1 ? 'them' : 'it'}.`);
    return 0;
  } catch (error) {
    console.error(error.message);
    if (error instanceof PackSourceError && error.report && !error.report.ok) {
      for (const finding of error.report.findings.filter(({ severity }) => severity === 'error')) console.error(`  ${finding.rule}: ${finding.message}`);
    }
    return 1;
  }
}
