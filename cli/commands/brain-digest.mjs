import { existsSync } from 'node:fs';

import { loadBrains } from '../../core/brain/brains.mjs';
import {
  brainDigest, DEFAULT_DIGEST_DAYS, digestEntries, fitDigest, localDay, parseSince, sinceDays,
} from '../../core/brain/digest.mjs';
import { foreignProfile } from '../../core/brain/foreign.mjs';
import { CROSS_BRAIN_AUDIENCE } from '../../core/brain/retrieval.mjs';

const USAGE = 'Usage: cairn brain digest [--since YYYY-MM-DD | --days N] [--brain ID | --all] [--budget TOKENS] [--json]';

function parse(options) {
  const parsed = { json: false, all: false, brain: null, since: null, days: null, budget: null };
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    const value = () => {
      const next = options[++index];
      if (next === undefined || next.startsWith('--')) throw new Error(`${option} requires a value. ${USAGE}`);
      return next;
    };
    if (option === '--json') parsed.json = true;
    else if (option === '--all') parsed.all = true;
    else if (option === '--brain') parsed.brain = value();
    else if (option === '--since') parsed.since = parseSince(value());
    else if (option === '--days') parsed.days = Number(value());
    else if (option === '--budget') parsed.budget = Number(value());
    else throw new Error(`Unknown brain digest option: ${option}. ${USAGE}`);
  }
  if (parsed.since && parsed.days !== null) throw new Error('Use either --since or --days, not both.');
  if (parsed.brain && parsed.all) throw new Error('Use either --brain or --all, not both.');
  if (parsed.days !== null && (!Number.isInteger(parsed.days) || parsed.days < 1 || parsed.days > 3650)) {
    throw new Error('brain digest --days must be an integer from 1 to 3650');
  }
  if (parsed.budget !== null && (!Number.isInteger(parsed.budget) || parsed.budget < 200 || parsed.budget > 20_000)) {
    throw new Error('brain digest --budget must be an integer from 200 to 20000');
  }
  return parsed;
}

/**
 * Digests for `--all`: the own vault, then every registered brain. A brain that cannot be read is listed
 * in `unreachable` with the reason, never left out silently.
 */
function allDigests(vault, window) {
  const digests = [brainDigest(vault, { ...window, brain: 'own' })];
  const unreachable = [];
  for (const brain of loadBrains(vault).brains) {
    if (brain.url) { unreachable.push({ brain: brain.id, reason: 'URL-backed brains are not read' }); continue; }
    if (!brain.path || !existsSync(brain.path)) { unreachable.push({ brain: brain.id, reason: 'not reachable' }); continue; }
    try {
      digests.push(brainDigest(brain.path, {
        ...window, brain: brain.id, audience: CROSS_BRAIN_AUDIENCE, foreign: foreignProfile(brain),
      }));
    } catch (error) {
      unreachable.push({ brain: brain.id, reason: error.message });
    }
  }
  return { digests, unreachable };
}

function line(entry) {
  const marks = [entry.change === 'created' ? '+' : '~'];
  const extra = [entry.status ? `status ${entry.status}` : null, entry.source === 'git' ? 'changed in git, dates not updated' : null,
    entry.source === 'file-time' ? 'no dates, file time' : null, entry.raw ? 'inbox/working file' : null].filter(Boolean);
  return `  ${marks[0]} ${entry.title}${entry.summary ? ` — ${entry.summary}` : ''}${extra.length ? ` (${extra.join('; ')})` : ''}\n    ${entry.path}\n`;
}

function label(type) {
  return `${type.charAt(0).toUpperCase()}${type.slice(1)}`;
}

function printDigest(digest) {
  const out = [];
  out.push(`Brain ${digest.brain ?? 'own'}: ${digest.counts.created} created, ${digest.counts.updated} updated from ${digest.since} to ${digest.until}.\n`);
  for (const group of digest.groups) {
    out.push(`${label(group.type)}${group.emphasis ? ' *' : ''} (${group.created.length} created, ${group.updated.length} updated)\n`);
    for (const entry of [...group.created, ...group.updated]) out.push(line(entry));
  }
  if (digest.stateChanges.length) {
    out.push('State changes:\n');
    for (const change of digest.stateChanges) {
      out.push(`  ${change.title} [${change.type}]${change.status ? ` status ${change.status}` : ''}${change.supersedes ? `, supersedes ${change.supersedes.join(', ')}` : ''}\n    ${change.path}\n`);
    }
  }
  if (digest.removed.length) out.push(`Removed (git): ${digest.removed.join(', ')}\n`);
  out.push(digest.git.used
    ? `Git: ${digest.git.commits} commit(s) read${digest.git.gitOnly ? `; ${digest.git.gitOnly} note(s) changed without a newer updated date` : ''}.\n`
    : `Git: not read (${digest.git.reason}); changes come from note dates only.\n`);
  const hidden = digest.notShown;
  const notes = [
    hidden.private ? `${hidden.private} private note(s) (privacy red)` : null,
    hidden.aboveClassification ? `${hidden.aboveClassification} note(s) above the internal classification ceiling` : null,
    hidden.unreadable ? `${hidden.unreadable} unreadable file(s)${hidden.unreadableFiles.length ? `: ${hidden.unreadableFiles.map(({ path }) => path).join(', ')}` : ''}` : null,
    hidden.untypedChanged ? `${hidden.untypedChanged} changed file(s) without a note type` : null,
    hidden.removedNames ? `${hidden.removedNames} removed file name(s)` : null,
  ].filter(Boolean);
  if (notes.length) out.push(`Not shown: ${notes.join('; ')}.\n`);
  if (digest.cut && (digest.cut.notes || digest.cut.summaries)) {
    out.push(`Cut to fit about ${digest.budget} tokens: ${digest.cut.notes} note(s), ${digest.cut.summaries} summary(ies)${Object.keys(digest.cut.byType).length ? ` (${Object.entries(digest.cut.byType).map(([type, count]) => `${type} ${count}`).join(', ')})` : ''}.\n`);
  }
  if (!digestEntries(digest).length && !digest.stateChanges.length) out.push('Nothing changed in this window.\n');
  process.stdout.write(out.join(''));
}

/**
 * `cairn brain digest`: what changed in the brain(s). `resolveBrainOption` is the brain command's own
 * resolver (explicit --brain or the active brain, with the cross-brain classification ceiling).
 */
export function runBrainDigest(vault, options, resolveBrainOption) {
  const parsed = parse(options);
  const until = localDay();
  const since = parsed.since ?? sinceDays(parsed.days ?? DEFAULT_DIGEST_DAYS);
  if (since > until) throw new Error(`--since ${since} is in the future.`);
  const window = { since, until };
  let digests;
  let unreachable = [];
  if (parsed.all) ({ digests, unreachable } = allDigests(vault, window));
  else {
    const { id, reachable, audience, foreign } = resolveBrainOption(vault, parsed.brain);
    digests = [brainDigest(reachable?.path ?? vault, { ...window, brain: id ?? 'own', audience, foreign })];
  }
  if (parsed.budget !== null) {
    const share = Math.max(200, Math.floor(parsed.budget / digests.length));
    digests = digests.map((digest) => fitDigest(digest, share));
  }
  if (parsed.json) {
    process.stdout.write(`${JSON.stringify(parsed.all ? { since, until, brains: digests, unreachable } : digests[0], null, 2)}\n`);
    return 0;
  }
  digests.forEach((digest, index) => {
    if (index) process.stdout.write('\n');
    printDigest(digest);
  });
  for (const { brain, reason } of unreachable) process.stdout.write(`\nBrain ${brain}: not read (${reason}).\n`);
  return 0;
}
