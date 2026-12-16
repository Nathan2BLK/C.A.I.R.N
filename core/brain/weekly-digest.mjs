// The weekly brain digest: one Journal note per ISO week with the notes created and updated that week
// by type, and the titles of the new decisions and gotchas. Computed from the front matter dates only
// (`created`, `updated`), so the same brain gives the same note; written once per week (idempotent).
// Used by the `brain-digest-weekly` maintenance job (core/hub/maintenance-work.mjs).
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { loadVaultConfig } from './config.mjs';
import { parseNote, serializeNote } from './frontmatter.mjs';
import { uuidv7 } from './id.mjs';
import { isRed } from './labels.mjs';
import { validateNote } from './validate.mjs';
import { listNotes } from './vault.mjs';
import { commitBrainEdits } from './write.mjs';

export const DIGEST_TAGS = Object.freeze(['digest', 'weekly']);
const DAY = 86_400_000;
const HIGHLIGHT_TYPES = ['decision', 'gotcha'];
const MAX_TITLES = 50;
const ORDER = ['id', 'type', 'summary', 'owner', 'origin', 'visibility', 'classification', 'privacy', 'created', 'updated', 'tags', 'week'];

const pad = (value) => String(value).padStart(2, '0');
const day = (date) => `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;

/**
 * The last complete ISO week before `now` (local calendar): Monday..Sunday and its `YYYY-Www` label.
 * A week is digested once it is over, so a later run never sees different dates for it.
 */
export function previousIsoWeek(now = new Date()) {
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const weekday = (new Date(today).getUTCDay() + 6) % 7; // Monday = 0
  const monday = new Date(today - (weekday + 7) * DAY);
  const sunday = new Date(monday.getTime() + 6 * DAY);
  const thursday = new Date(monday.getTime() + 3 * DAY);
  const year = thursday.getUTCFullYear();
  const week = 1 + Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / DAY / 7);
  return { label: `${year}-W${pad(week)}`, from: day(monday), to: day(sunday) };
}

const dateOf = (value) => {
  const match = String(value ?? '').match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
};

/** Counts and highlights for one week; notes without a date that week are not counted (no guess). */
export function weeklyDigest(vault, week) {
  const config = loadVaultConfig(vault);
  const journal = `${String(config.roles.journal).toLowerCase()}/`;
  const created = {};
  const updated = {};
  const highlights = Object.fromEntries(HIGHLIGHT_TYPES.map((type) => [type, []]));
  const skipped = [];
  let hiddenTitles = 0;
  for (const file of listNotes(vault)) {
    const path = relative(vault, file).replaceAll('\\', '/');
    const lower = path.toLowerCase();
    // The journal (daily notes, handoffs, earlier digests), templates and the log are not knowledge.
    if (lower.startsWith(journal) || lower.startsWith('templates/') || lower === 'log.md') continue;
    let parsed;
    try {
      parsed = parseNote(readFileSync(file, 'utf8'));
    } catch (error) {
      skipped.push({ path, reason: error.code ?? error.message });
      continue;
    }
    const { props } = parsed;
    const type = typeof props.type === 'string' && props.type ? props.type : null;
    if (!type) continue;
    const made = dateOf(props.created);
    const changed = dateOf(props.updated);
    const within = (value) => value && value >= week.from && value <= week.to;
    if (within(made)) {
      created[type] = (created[type] ?? 0) + 1;
      if (HIGHLIGHT_TYPES.includes(type)) {
        // A note labelled privacy red is counted but never named outside itself.
        if (isRed(props)) hiddenTitles += 1;
        else highlights[type].push(parsed.body.match(/^#\s+(.+)$/m)?.[1]?.trim() || path.split('/').at(-1).slice(0, -3));
      }
    } else if (within(changed)) {
      updated[type] = (updated[type] ?? 0) + 1;
    }
  }
  const sorted = (counts) => Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
  for (const type of HIGHLIGHT_TYPES) highlights[type] = [...new Set(highlights[type])].sort((a, b) => a.localeCompare(b)).slice(0, MAX_TITLES);
  const total = (counts) => Object.values(counts).reduce((sum, value) => sum + value, 0);
  return {
    week: week.label, from: week.from, to: week.to,
    created: sorted(created), updated: sorted(updated),
    totals: { created: total(created), updated: total(updated) },
    highlights, hiddenTitles, skipped,
  };
}

function body(digest) {
  const counts = (record) => {
    const entries = Object.entries(record);
    return entries.length ? entries.map(([type, count]) => `- ${type}: ${count}`) : ['- none'];
  };
  const titles = (list) => (list.length ? list.map((title) => `- [[${title.replaceAll(']]', '')}]]`) : ['- none']);
  return [
    `# Weekly digest ${digest.week}`,
    '',
    `${digest.from} to ${digest.to}: ${digest.totals.created} note(s) created, ${digest.totals.updated} updated (from the notes' created and updated dates).`,
    '',
    '## Created',
    '',
    ...counts(digest.created),
    '',
    '## Updated',
    '',
    ...counts(digest.updated),
    '',
    '## New decisions',
    '',
    ...titles(digest.highlights.decision),
    '',
    '## New gotchas',
    '',
    ...titles(digest.highlights.gotcha),
    ...(digest.hiddenTitles ? ['', `${digest.hiddenTitles} new decision(s) or gotcha(s) labelled privacy red are counted but not named.`] : []),
    '',
  ].join('\n');
}

/**
 * Writes `Journal/Weekly digest YYYY-Www.md` for the last complete ISO week, once: when the note is
 * already there the result is `written: false, reason: 'exists'` and nothing changes. Only into a
 * Cairn brain (schema 2): any other folder is refused with a reason, never written to.
 */
export function writeWeeklyDigest(vault, { now = new Date(), dryRun = false } = {}) {
  const config = loadVaultConfig(vault);
  if (!existsSync(join(vault, '_brain', 'config.json')) || config.schema_version !== 2) {
    return { written: false, reason: 'not a Cairn brain (schema 2): nothing is written into it' };
  }
  const week = previousIsoWeek(now);
  const name = `Weekly digest ${week.label}.md`;
  const rel = `${config.roles.journal}/${name}`.replaceAll('\\', '/');
  const path = join(vault, config.roles.journal, name);
  const digest = weeklyDigest(vault, week);
  if (existsSync(path)) return { written: false, reason: 'exists', path: rel, digest };
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const props = {
    id: uuidv7(now.getTime()),
    type: 'daily',
    summary: `Weekly brain digest for ${week.label}: ${digest.totals.created} note(s) created and ${digest.totals.updated} updated, by type.`,
    owner: config.owner,
    origin: config.vault_id,
    visibility: 'personal',
    classification: 'restricted',
    privacy: 'orange',
    created: today,
    updated: today,
    tags: [...DIGEST_TAGS],
    week: week.label,
  };
  const findings = validateNote(props);
  if (findings.length) throw new Error(`Note schema validation failed: ${findings.map(({ code, field }) => `${code}:${field}`).join(', ')}`);
  const text = serializeNote(props, body(digest), ORDER);
  if (dryRun) return { written: false, reason: 'dry run', path: rel, digest, text };
  const { index } = commitBrainEdits(vault, [{ path, rel, text, create: true }], `digest | [[${name.slice(0, -3)}]]`, now);
  return { written: true, path: rel, digest, index: index?.status ?? null };
}
