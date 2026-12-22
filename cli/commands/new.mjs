// `cairn new`: create an agent, skill, mode, rule or pack the way Cairn wants it, with the same checks
// `cairn lint` and `cairn pack validate` run, shown while you answer. In a terminal it asks field by
// field (each with its help and an example); with flags or --from it runs without a question.
// The hub's Team › Create does the same through core/author.
import { createInterface } from 'node:readline/promises';
import { readFileSync } from 'node:fs';
import { INSTALL_ADAPTERS } from '../../adapters/index.mjs';
import { runInstall } from '../../core/install/install.mjs';
import { cairnHome } from '../../core/install/state.mjs';
import { CREATE_KINDS, FIELDS, KIND_INFO, LIMITS, TARGET_INFO, authorCatalog } from '../../core/author/model.mjs';
import { authorContext } from '../../core/author/context.mjs';
import { checkDraft } from '../../core/author/check.mjs';
import { listOf } from '../../core/author/build.mjs';
import { AuthorError, existingOf, listCreations, loadDraft, planSave, removeCreation, resolveTarget, saveDraft } from '../../core/author/save.mjs';
import { parseJson } from '../../core/fs/json.mjs';

export const NEW_USAGE = `new requires one of:
  <skill|agent|mode|rule|brain-template|pack> [<name>] [--pack <id> | --dir <pack folder> | --personal] [--<field> <value>]... [--from <draft.json>]
      [--edit <name>] [--check] [--dry-run] [--no-publish] [--yes] [--force] [--json] [--home <dir>]
  list [--json] [--home <dir>]
  remove <skill|agent|mode|rule|brain-template> <name> [--pack <id> | --personal] [--dry-run] [--home <dir>]
  guide [<kind>] [--json]
Without arguments, in a terminal: asks what to create.`;

const FLAGS = new Set(['--check', '--dry-run', '--no-publish', '--yes', '--force', '--json', '--personal', '--user-only']);
const VALUES = new Set(['--pack', '--dir', '--from', '--edit', '--home']);
const fieldFlag = (id) => `--${id.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

function parse(args) {
  const values = {};
  const fields = {};
  const positional = [];
  const known = new Map(Object.values(FIELDS).flat().map((field) => [fieldFlag(field.id), field]));
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (FLAGS.has(argument)) { values[argument] = true; continue; }
    if (VALUES.has(argument) || known.has(argument)) {
      const value = args[++index];
      if (value === undefined) throw new AuthorError('usage', `${argument} requires a value`);
      if (VALUES.has(argument)) values[argument] = value;
      else {
        const field = known.get(argument);
        // A list field may be given several times (--steps "one" --steps "two") or with "|" between items.
        if (field.type === 'list' || field.type === 'choices') fields[field.id] = [...(fields[field.id] ?? []), ...value.split(field.type === 'choices' ? /[,|]/ : /\s\|\s|\n/).map((item) => item.trim()).filter(Boolean)];
        else fields[field.id] = value;
      }
      continue;
    }
    if (argument.startsWith('--')) throw new AuthorError('usage', `Unknown option ${argument}. ${'Fields: cairn new guide <kind> lists them.'}`);
    positional.push(argument);
  }
  if (values['--user-only']) fields.userOnly = true;
  return { values, fields, positional };
}

const MARK = { error: 'x', warn: '!', info: 'i' };
const finding = (item) => `  ${MARK[item.severity]} ${item.field ? `${item.field}: ` : ''}${item.message}`;

function printGuide(kind, write) {
  const kinds = kind ? [kind] : CREATE_KINDS;
  for (const id of kinds) {
    const info = KIND_INFO[id];
    write(`${info.label} (cairn new ${id})`);
    write(`  ${info.what}`);
    write(`  Pick it when: ${info.pick}`);
    write(`  Cost: ${info.cost}`);
    if (kind) {
      write('  Fields:');
      for (const field of FIELDS[id]) {
        write(`    ${fieldFlag(field.id)}${field.required ? ' (required)' : ''}${field.advanced ? ' (advanced)' : ''}: ${field.label}. ${field.help}`);
        if (field.options) for (const option of field.options) write(`        ${option}${field.explain?.[option] ? `: ${field.explain[option]}` : ''}`);
        if (field.example) write(`        e.g. ${field.example.replace(/\n/g, ' | ')}`);
      }
      write(`  Where: ${info.targets.map((target) => `${target} (${TARGET_INFO[target]})`).join('; ')}`);
    }
    write('');
  }
  if (!kind) write('cairn new guide <kind> lists the fields of one kind.');
}

function printList(result, write) {
  if (result.personal.length === 0 && result.packs.length === 0) {
    write('Nothing created yet. Start with: cairn new skill, cairn new agent or cairn new rule.');
    return;
  }
  if (result.personal.length) {
    write('Personal pack (just for you):');
    for (const item of result.personal) write(`  ${item.kind.padEnd(6)} ${item.name}`);
  }
  for (const pack of result.packs) {
    write(`Pack ${pack.id} (${pack.added ? 'added to Cairn' : 'not added yet'}; ${pack.dir}):`);
    if (!pack.items.length) write('  (empty)');
    for (const item of pack.items) write(`  ${item.kind.padEnd(6)} ${item.name}`);
  }
  write('Change one: cairn new <kind> --edit <name> [--pack <id>]. Change a pack and its card: cairn new pack --edit <id>. Remove one: cairn new remove <kind> <name> [--pack <id>].');
}

// The target the flags name, or the default of the kind.
function targetOf(kind, values) {
  if (values['--personal']) return { kind: 'personal' };
  if (values['--dir']) return { kind: 'folder', path: values['--dir'] };
  if (values['--pack']) return { kind: 'pack', pack: values['--pack'] };
  return kind === 'skill' || kind === 'rule' ? { kind: 'personal' } : kind === 'pack' ? null : { kind: 'pack', pack: 'my-team' };
}

// One question per field, with its help, example and the checks of that field after the answer.
async function interview({ kind, draft, ask, write, context, target, editing, existing }) {
  for (const field of FIELDS[kind]) {
    if (field.advanced) continue;
    if (kind === 'skill' && field.id === 'steps' && draft.body) continue;
    if (kind === 'agent' && ['purpose', 'workflow', 'rules', 'output'].includes(field.id) && draft.contract) continue;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const current = draft[field.id];
      write('');
      write(`${field.label}${field.required ? '' : ' (optional)'}`);
      write(`  ${field.help}`);
      if (field.options) field.options.forEach((option, index) => write(`  ${index + 1}. ${option}${field.explain?.[option] ? `: ${field.explain[option]}` : ''}`));
      if (field.example && !field.options) write(`  e.g. ${field.example.split('\n')[0]}${field.example.includes('\n') ? ' …' : ''}`);
      let answer;
      if (field.type === 'list') {
        write('  One per line; an empty line ends the list.');
        const items = [];
        const shown = listOf(current);
        if (shown.length) write(`  Now: ${shown.join(' | ')} (empty line keeps it)`);
        for (;;) {
          const line = (await ask(`  ${items.length + 1}.`, '')).trim();
          if (!line) break;
          items.push(line);
        }
        answer = items.length ? items : shown;
      } else if (field.type === 'boolean') {
        const text = (await ask('  yes or no', current ? 'yes' : 'no')).trim().toLowerCase();
        answer = /^(y|yes|o|oui|true|1)$/.test(text);
      } else if (field.type === 'choices') {
        const text = await ask('  numbers or names, comma-separated', listOf(current).join(','));
        answer = text.split(/[,\s]+/).filter(Boolean).map((item) => (/^\d+$/.test(item) ? field.options[Number(item) - 1] : item)).filter(Boolean);
      } else if (field.type === 'choice') {
        const text = (await ask('  number or name', current ?? '')).trim();
        answer = /^\d+$/.test(text) ? field.options[Number(text) - 1] ?? text : text;
      } else {
        answer = (await ask(' ', typeof current === 'string' ? current : '')).trim();
      }
      draft[field.id] = answer;
      const { findings } = checkDraft({ kind, draft, context, target, editing, existing });
      const mine = findings.filter((item) => item.field === field.id && item.rule !== 'required');
      const missing = findings.some((item) => item.field === field.id && item.rule === 'required');
      for (const item of mine) write(finding(item));
      if (!missing && !mine.some((item) => item.severity === 'error')) break;
      if (missing) write(`  x ${field.label} is required.`);
      if (mine.some((item) => item.severity === 'error') || missing) continue;
    }
  }
  return draft;
}

function printPlan(result, check, write) {
  const preview = check.preview;
  const show = (title, text) => { write(''); write(`${title}:`); for (const line of text.split('\n')) write(`    ${line}`); write(''); };
  if (preview?.content) show(preview.file, preview.content.trimEnd());
  if (preview?.entry) show(`${preview.file}, the entry`, JSON.stringify(preview.entry, null, 2));
  if (preview?.line) show(`${preview.file}, the line added`, preview.line);
  if (check.card) {
    write(`${check.card.title}:`);
    for (const { label, value } of check.card.rows) write(`    ${label}: ${value}`);
    write('');
  }
  for (const [name, item] of Object.entries(check.impact ?? {})) {
    write(`${name === 'everyTurn' ? 'Every turn' : name === 'contractWords' ? 'Agent size' : 'Skill size'}: ${item.value}${item.limit ? ` / ${item.limit}` : ''} words${item.added ? ` (+${item.added})` : ''}, ${item.note}.`);
  }
  if (check.findings.length) {
    write('Checks:');
    for (const item of check.findings) write(finding(item));
  } else write('Checks: all good.');
}

/** `cairn new`. Seams: { ask, interactive, out, err, install }. */
export async function runNew(args, seams = {}) {
  const write = seams.out ?? ((line) => console.log(line));
  const error = seams.err ?? ((line) => console.error(line));
  let readline = null;
  try {
    const { values, fields, positional } = parse(args);
    const home = cairnHome(values['--home']);
    const json = Boolean(values['--json']);
    const say = json ? error : write;
    let [kind, name, ...extra] = positional;
    const interactive = (seams.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY)) && !values['--yes'] && !json;
    let ask = seams.ask ?? null;
    if (interactive && !ask) {
      readline = createInterface({ input: process.stdin, output: process.stdout });
      ask = async (question, fallback) => {
        const answer = await readline.question(`${question}${fallback ? ` [${fallback}]` : ''} `);
        return answer.trim() === '' ? String(fallback ?? '') : answer;
      };
    }

    if (kind === 'guide') {
      if (name && !CREATE_KINDS.includes(name)) throw new AuthorError('usage', `Unknown kind ${name}: ${CREATE_KINDS.join(', ')}.`);
      if (json) write(JSON.stringify(authorCatalog(), null, 2)); else printGuide(name, write);
      return 0;
    }
    if (kind === 'list') {
      const result = listCreations({ home });
      if (json) write(JSON.stringify({ schema: 'cairn.author-list/1', ...result }, null, 2)); else printList(result, write);
      return 0;
    }
    if (kind === 'remove') {
      const [what, item] = [name, extra[0]];
      if (!CREATE_KINDS.includes(what) || what === 'pack' || !item) throw new AuthorError('usage', NEW_USAGE);
      const result = removeCreation({ home, kind: what, name: item, target: targetOf(what, values), dryRun: Boolean(values['--dry-run']) });
      if (json) write(JSON.stringify({ schema: 'cairn.author-remove/1', ...result }, null, 2));
      else write(`${values['--dry-run'] ? 'Would remove' : 'Removed'} ${what} ${item} from ${result.target.pack}.${result.next.length ? ` Next: ${result.next.join(', ')}` : ''}`);
      return 0;
    }
    if (!kind) {
      if (!interactive) throw new AuthorError('usage', NEW_USAGE);
      write('What do you want to create?');
      CREATE_KINDS.forEach((id, index) => write(`  ${index + 1}. ${KIND_INFO[id].label}: ${KIND_INFO[id].what}`));
      const answer = (await ask('Number or name', '')).trim().toLowerCase();
      kind = /^\d+$/.test(answer) ? CREATE_KINDS[Number(answer) - 1] : answer;
    }
    if (!CREATE_KINDS.includes(kind)) throw new AuthorError('usage', `Unknown kind ${JSON.stringify(kind)}: ${CREATE_KINDS.join(', ')}.\n${NEW_USAGE}`);
    if (extra.length) throw new AuthorError('usage', NEW_USAGE);

    let target = targetOf(kind, values);
    let draft = {};
    let editing = null;
    if (values['--edit']) {
      const loaded = loadDraft({ home, kind, name: values['--edit'], target });
      draft = loaded.draft;
      editing = loaded.editing;
    }
    if (values['--from']) {
      const raw = readFileSync(values['--from'], 'utf8').replace(/^﻿/, '');
      let parsed;
      try { parsed = parseJson(raw); } catch (problem) { throw new AuthorError('usage', `${values['--from']} is not valid JSON: ${problem.message}`); }
      draft = { ...draft, ...(parsed.draft ?? parsed) };
    }
    if (name) draft[kind === 'pack' || kind === 'brain-template' ? 'id' : kind === 'rule' ? 'text' : 'name'] = name;
    draft = { ...draft, ...fields };
    if (kind === 'mode' && typeof draft.name === 'string') draft.name = draft.name.trim().toUpperCase().replace(/[\s-]+/g, '_');

    const context = authorContext({ home });
    const checkTarget = () => (kind === 'pack' ? null : (() => { const place = resolveTarget({ home, target, kind }); return { kind: place.kind === 'folder' ? 'pack' : place.kind, pack: place.pack }; })());
    if (interactive) {
      say(`New ${KIND_INFO[kind].label.toLowerCase()}: ${KIND_INFO[kind].what}`);
      say(`Cost: ${KIND_INFO[kind].cost}`);
      if (kind !== 'pack' && !values['--pack'] && !values['--dir'] && !values['--personal'] && KIND_INFO[kind].targets.length > 1) {
        const packs = context.workshop.map(({ id }) => id);
        say('');
        say(`Where? 1. ${TARGET_INFO.personal}`);
        say(`       2. ${TARGET_INFO.pack}${packs.length ? ` Yours: ${packs.join(', ')}.` : ''}`);
        const where = (await ask('Number', '1')).trim();
        if (where === '2') target = { kind: 'pack', pack: (await ask('Pack id', packs[0] ?? 'my-team')).trim() || 'my-team' };
      } else if ((kind === 'agent' || kind === 'mode') && !values['--pack'] && !values['--dir']) {
        const packs = context.workshop.map(({ id }) => id);
        say(`It goes into one of your packs (${packs.length ? `yours: ${packs.join(', ')}` : 'a new one is made'}).`);
        target = { kind: 'pack', pack: (await ask('Pack id', packs[0] ?? 'my-team')).trim() || 'my-team' };
      }
      const existing = editing ? existingOf({ kind, place: resolveTarget({ home, target: kind === 'pack' && !target ? { kind: 'pack', pack: editing } : target, kind }), editing }) : null;
      draft = await interview({ kind, draft, ask, write: say, context, target: checkTarget(), editing, existing });
    }

    const planned = planSave({ home, kind, draft, target, editing, context });
    if (values['--check'] || (!interactive && !planned.ok && !values['--dry-run'])) {
      if (json) write(JSON.stringify({ schema: 'cairn.author-check/1', kind, ...planned.check, target: planned.target }, null, 2));
      else printPlan(planned, planned.check, say);
      if (!planned.ok && !values['--check']) say('Not saved: fix the errors above (x), then run the same command again.');
      return planned.ok ? 0 : 1;
    }
    if (!json) printPlan(planned, planned.check, say);
    // Best practices are enforced: warnings stop a save made without questions unless --force says so
    // (in a terminal, the question below asks instead). Information never stops it.
    if (planned.ok && !interactive && !planned.check.clean && !values['--force'] && !values['--dry-run']) {
      if (json) write(JSON.stringify({ schema: 'cairn.author-check/1', kind, ...planned.check, target: planned.target, saved: false }, null, 2));
      say('Not saved: fix the warnings above (!), or add --force to save it as it is.');
      return 1;
    }
    if (!planned.ok) {
      if (planned.refused) say(planned.refused);
      say('Not saved: fix the errors above (x).');
      return 1;
    }
    if (interactive) {
      const where = planned.target.kind === 'personal' ? 'your personal pack' : `the pack ${planned.target.pack} (${planned.target.dir})`;
      const go = (await ask(`Save into ${where}?${planned.check.clean ? '' : ' Warnings (!) remain: a pack with them fails `cairn pack validate --strict`.'} yes or no`, 'yes')).trim().toLowerCase();
      if (!/^(y|yes|o|oui)$/.test(go)) { say('Nothing was saved.'); return 1; }
    }
    const result = saveDraft({ home, kind, draft, target, editing, dryRun: Boolean(values['--dry-run']), publish: !values['--no-publish'] });
    if (json) { write(JSON.stringify({ schema: 'cairn.author-save/1', ...result }, null, 2)); return 0; }
    say('');
    say(`${result.dryRun ? 'Would write' : 'Saved'}:`);
    for (const item of result.writes) say(`  ${item.action}: ${item.path}`);
    for (const item of result.removes ?? []) say(`  remove: ${item}`);
    if (result.published) {
      say(`The pack ${result.published.pack} was ${result.published.action}, checked and pinned${result.published.newlyEnabled ? ', and turned on' : ''}.`);
      for (const fact of result.published.capabilities?.facts ?? []) say(`  can: ${fact}`);
    }
    if (kind === 'pack') { if (result.next.length) say(`Next: ${result.next.join('  then  ')}`); return 0; }
    if (kind === 'brain-template') { if (!result.dryRun) say(`Next: cairn init --template ${draft.id} --vault <new folder> (or the hub: Brain › Add a brain). Share it by pushing the pack folder.`); return 0; }
    if (result.dryRun) return 0;
    const install = seams.install ?? ((options) => runInstall({ home, adapters: [...INSTALL_ADAPTERS], ...options }));
    const now = interactive ? /^(y|yes|o|oui)$/.test((await ask('Install it into your AI tools now? yes or no', 'yes')).trim().toLowerCase()) : false;
    if (now) {
      const done = await install({ apply: true });
      say(`Installed: ${done.changed.length} file(s) changed. Start a new session in your tool to use it.`);
    } else say('Next: cairn install --apply (then start a new session in your tool).');
    return 0;
  } catch (problem) {
    if (problem instanceof AuthorError) {
      error(problem.message);
      for (const item of problem.check?.findings?.filter(({ severity }) => severity === 'error') ?? []) error(finding(item));
      return problem.code === 'usage' ? 2 : 1;
    }
    error(problem.message);
    return 1;
  } finally {
    readline?.close();
  }
}

export { LIMITS };
