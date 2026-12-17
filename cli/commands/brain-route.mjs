import { existsSync, readFileSync } from 'node:fs';
import { loadBrains, saveBrains, withBrainsLock } from '../../core/brain/brains.mjs';
import { cardFix, cardPath, problemSentence, readCard, suggestCard, writeCard } from '../../core/brain/cards.mjs';
import { findVault } from '../../core/brain/config.mjs';
import { foreignProfile } from '../../core/brain/foreign.mjs';
import { brainDoctor } from '../../core/brain/doctor.mjs';
import { describeMissing, knownBrains, OWN_BRAIN, routeQuestion } from '../../core/brain/route.mjs';
import { parseJson } from '../../core/fs/json.mjs';
import { noVaultError } from '../../core/config.mjs';

// Exit code of a command that stops because a brain it was told to count on cannot be read. Distinct from
// 1 (usage or internal error) and 2 (findings), so an automation can tell "come back later" from "broken".
export const EXIT_BRAIN_UNAVAILABLE = 3;

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function vaultOrThrow() {
  const vault = findVault();
  if (!vault) throw noVaultError('Set CAIRN_BRAIN or run inside a v2 vault.');
  return vault;
}

export function idList(value, option) {
  if (!value || value.startsWith('--')) throw new Error(`${option} requires one or more brain ids`);
  return value.split(',').map((id) => id.trim()).filter(Boolean);
}

/** Route without the internal brain table (it holds filesystem paths), for printing. */
export function publicRoute(route) {
  const { brains, ...rest } = route;
  return rest;
}

function runCard(options, json) {
  const vault = vaultOrThrow();
  let brainId = null;
  let suggest = false;
  let write = false;
  let sync = false;
  let zones = false;
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (option === '--json') continue;
    if (option === 'sync') sync = true;
    else if (option === '--suggest') suggest = true;
    else if (option === '--write') write = true;
    else if (option === '--zones') zones = true;
    else if (option === '--brain') [brainId] = idList(options[++index], '--brain');
    else throw new Error(`Unknown brain card option: ${option}`);
  }
  if (sync) {
    if (suggest || write || brainId) throw new Error('Usage: cairn brain card sync');
    // Copy each reachable brain's own card into the registry, so routing still knows the brain offline.
    // Under the registry's lock: a brain added by the hub or another command meanwhile is kept.
    const report = withBrainsLock(vault, () => {
      const registry = loadBrains(vault);
      const known = new Map(knownBrains(vault).map((brain) => [brain.id, brain]));
      const rows = [];
      for (const entry of registry.brains) {
        const brain = known.get(entry.id);
        if (!brain.state.reachable) rows.push({ id: entry.id, status: 'unreachable, copy kept' });
        else if (entry.format === 'foreign') rows.push({ id: entry.id, status: 'foreign: its card lives in the registry, kept' });
        else if (brain.cardSource !== 'brain') rows.push({ id: entry.id, status: 'has no card' });
        else {
          const changed = JSON.stringify(entry.card ?? null) !== JSON.stringify(brain.card);
          entry.card = brain.card;
          rows.push({ id: entry.id, status: changed ? 'copied' : 'already current' });
        }
      }
      saveBrains(registry, vault);
      return rows;
    });
    if (json) printJson(report);
    else for (const { id, status } of report) process.stdout.write(`${id}: ${status}\n`);
    if (!report.length && !json) process.stdout.write('No registered brain.\n');
    return 0;
  }
  const brain = knownBrains(vault).find(({ id }) => id === (brainId ?? OWN_BRAIN));
  if (!brain) throw new Error(`Brain not registered: ${brainId}`);
  if (zones) return runCardZones(vault, brain, { write, json });
  if (write && !brain.own) throw new Error('A card is written by the owner of the brain: run this inside that brain, then `cairn brain card sync` here.');
  if (write && !suggest) throw new Error('Usage: cairn brain card --suggest --write');
  if (suggest) {
    if (!brain.state.reachable) throw new Error(`Brain ${brain.id} cannot be read: ${brain.state.reason}.`);
    const foreign = foreignProfile(brain);
    const { notes, card } = suggestCard(brain.path, foreign ? { foreign, name: brain.id } : {});
    if (write) {
      if (existsSync(cardPath(vault))) throw new Error('This brain already has _brain/card.json. Edit it, or delete it first to start again from a suggestion.');
      writeCard(vault, card);
    }
    if (json) printJson({ brain: brain.id, notes, written: write, card });
    else {
      process.stdout.write(`${write ? 'Written to _brain/card.json' : 'Suggested card'} for ${brain.id}, from ${notes} note(s). Review it: the vocabulary decides which questions open this brain.\n`);
      process.stdout.write(`${JSON.stringify(card, null, 2)}\n`);
    }
    return 0;
  }
  const { problems } = brain.own ? readCard(vault) : { problems: brain.cardProblems };
  if (json) printJson({ brain: brain.id, source: brain.cardSource, card: brain.card, problems });
  else if (!brain.card) process.stdout.write(`${brain.id} has no card. \`cairn brain card${brain.own ? '' : ` --brain ${brain.id}`} --suggest\` proposes one.\n`);
  else {
    process.stdout.write(`${brain.id} (card from the ${brain.cardSource === 'brain' ? 'brain itself' : "registry's copy"})\n${JSON.stringify(brain.card, null, 2)}\n`);
    for (const problem of problems) process.stdout.write(`Problem: ${problemSentence(problem)}\n`);
    if (problems.length) process.stdout.write(`Fix: ${cardFix(brain)}.\n`);
  }
  return 0;
}

// `cairn brain card --zones [--write]`: describe the zones of a brain whose card has none, from its top-level
// folders, keeping the rest of its card. Fields Cairn does not know are named, since writing drops them.
function runCardZones(vault, brain, { write, json }) {
  if (!brain.own) throw new Error('Zones are written by the owner of the brain: run this inside that brain (CAIRN_BRAIN=<its folder>), then `cairn brain card sync` here.');
  const { card: current, problems } = readCard(vault);
  const { card: suggested } = suggestCard(vault);
  const proposed = suggested.zones ?? [];
  if (current?.zones?.length) throw new Error(`This brain's card already describes ${current.zones.length} zone(s): edit _brain/card.json to change them.`);
  if (!proposed.length) throw new Error('No folder holds two notes or more: there is no zone to suggest.');
  const dropped = problems.filter((problem) => / is not a card field/.test(problem)).map((problem) => problem.split(' ')[0]);
  const card = { ...(current ?? suggested), zones: proposed };
  if (write) writeCard(vault, card);
  if (json) printJson({ brain: brain.id, written: write, zones: proposed, dropped });
  else {
    process.stdout.write(`${write ? 'Written to _brain/card.json' : 'Suggested zones'} for ${brain.id}: ${proposed.length} zone(s), one per folder. Give each a title and a purpose; the vocabulary decides which questions reach it.\n`);
    for (const zone of proposed) process.stdout.write(`  ${zone.folder}: ${zone.purpose}${zone.vocabulary.length ? ` Words: ${zone.vocabulary.slice(0, 6).join(', ')}` : ''}\n`);
    if (dropped.length) process.stdout.write(`${write ? 'Left out' : 'Writing leaves out'} fields that are not card fields: ${dropped.join(', ')}.\n`);
    if (!write) process.stdout.write('Write them with: cairn brain card --zones --write\n');
  }
  return 0;
}

function describeRoute(route) {
  const lines = [];
  for (const { id, why } of route.selected) lines.push(`open     ${id}  (${why})`);
  for (const { id, reason } of route.confirm) lines.push(`confirm  ${id}  (${reason}; name it with --brains ${id} to open it)`);
  for (const { id, reason, fix } of route.unreachable) lines.push(`offline  ${id}  (${reason}; ${fix})`);
  for (const { id, reason } of route.skipped) lines.push(`skip     ${id}  (${reason})`);
  return lines;
}

function runRoute(options, json) {
  const vault = vaultOrThrow();
  const named = [];
  const required = [];
  let max;
  const positional = [];
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (option === '--json') continue;
    if (option === '--brains') named.push(...idList(options[++index], '--brains'));
    else if (option === '--require') required.push(...idList(options[++index], '--require'));
    else if (option === '--max') max = Number(options[++index]);
    else if (option.startsWith('--')) throw new Error(`Unknown brain route option: ${option}`);
    else positional.push(option);
  }
  const question = positional.join(' ').trim();
  if (!question && !named.length && !required.length) throw new Error('Usage: cairn brain route <question> [--brains ID,ID] [--require ID,ID] [--max N] [--json]');
  if (max !== undefined && (!Number.isInteger(max) || max < 1 || max > 20)) throw new Error('brain route --max must be an integer from 1 to 20');
  const route = routeQuestion(vault, question, { named, required, max });
  if (json) printJson(publicRoute(route));
  else {
    for (const line of describeRoute(route)) process.stdout.write(`${line}\n`);
    for (const line of describeMissing(route)) process.stderr.write(`${line}\n`);
    process.stdout.write('No model was called: the choice comes from access policies, card words, then personal first.\n');
  }
  return route.ok ? 0 : EXIT_BRAIN_UNAVAILABLE;
}

/** Brain ids an automation declares: `{ "brains": ["finance"] }` or `{ "requires": { "brains": [...] } }`. */
export function declaredBrains(file) {
  let value;
  try {
    value = parseJson(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read ${file}: ${error.message}`);
  }
  const list = value?.requires?.brains ?? value?.brains;
  if (!Array.isArray(list) || list.some((id) => typeof id !== 'string' || !id.trim())) {
    throw new Error(`${file} must declare its brains as { "brains": ["id", ...] } or { "requires": { "brains": [...] } }`);
  }
  return list.map((id) => id.trim());
}

function runRequire(options, json) {
  const vault = vaultOrThrow();
  const required = [];
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (option === '--json') continue;
    if (option === '--from') {
      const file = options[++index];
      if (!file) throw new Error('--from requires a JSON file');
      required.push(...declaredBrains(file));
    } else if (option.startsWith('--')) throw new Error(`Unknown brain require option: ${option}`);
    else required.push(...idList(option, 'brain require'));
  }
  if (!required.length) throw new Error('Usage: cairn brain require <id>... [--from automation.json] [--json]');
  const route = routeQuestion(vault, '', { required });
  const ready = route.selected.filter(({ id }) => required.includes(id)).map(({ id }) => id);
  if (json) printJson({ ok: route.ok, required: [...new Set(required)], ready, missing: route.missingRequired });
  else if (route.ok) process.stdout.write(`All ${ready.length} required brain(s) can be read: ${ready.join(', ')}.\n`);
  else {
    for (const line of describeMissing(route)) process.stderr.write(`${line}\n`);
    process.stderr.write('Stopping here on purpose: running without a required brain would give a wrong answer silently.\n');
  }
  return route.ok ? 0 : EXIT_BRAIN_UNAVAILABLE;
}

async function runDoctor(options, json) {
  const unknown = options.filter((option) => option !== '--json');
  if (unknown.length) throw new Error(`Unknown brain doctor option: ${unknown[0]}`);
  const report = await brainDoctor(vaultOrThrow());
  if (json) printJson(report);
  else {
    for (const brain of report.brains) {
      process.stdout.write(`${brain.id} [${brain.kind}, ${brain.access}] ${brain.location}${brain.encryption !== 'none' ? `, ${brain.encryption}` : ''}; policy ${brain.policy}; may hold up to ${brain.privacyCeiling}; ${brain.state}${brain.notes === null ? '' : `, ${brain.notes} note(s)`}; card: ${brain.card === 'none' ? 'none' : `${brain.vocabulary} word(s), ${brain.topics} topic(s)${brain.languages.length ? `, ${brain.languages.join('/')}` : ''}`}\n`);
    }
    const { retrieval, routing } = report;
    process.stdout.write(`Routing: ${routing.withCard} of ${routing.brains} brain(s) have a card; choosing a brain costs 0 model tokens (cards are about ${routing.cardTokens} tokens on disk, never sent).\n`);
    process.stdout.write(`Search: ${retrieval.strategy === 'fts' ? 'FTS5 candidates' : 'every note scored'}, index ${retrieval.index.exists ? `${retrieval.index.backend}, ${retrieval.index.notes ?? '?'} note(s)` : 'not built yet'}, trigram ${retrieval.trigram}, answers capped at ${retrieval.budget} tokens, glossary ${retrieval.glossaryGroups} group(s), index providers: ${retrieval.providers.join(', ') || 'none'}.\n`);
    if (!report.findings.length) process.stdout.write('No findings.\n');
    for (const item of report.findings) {
      process.stdout.write(`${item.severity.padEnd(5)} ${item.rule}  ${item.message}\n`);
      for (const path of item.paths ?? []) process.stdout.write(`        ${path}\n`);
      if (item.fix) process.stdout.write(`        fix: ${item.fix}\n`);
    }
  }
  return report.ok ? 0 : 2;
}

export async function runBrainRoute(subcommand, options) {
  const json = options.includes('--json');
  try {
    if (subcommand === 'card') return runCard(options, json);
    if (subcommand === 'route') return runRoute(options, json);
    if (subcommand === 'require') return runRequire(options, json);
    return await runDoctor(options, json);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}
