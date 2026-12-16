// Session handoff notes: what a session did, its open next steps and the files and branches it touched,
// written to the brain's Journal so the next session, on this machine or the other one, picks up from it.
// A handoff is a `daily` (journal) note tagged `handoff` with `status: open`; writing a new one closes the
// open ones before it, so "the latest open handoff" is always the one to resume from.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';

import { loadVaultConfig } from './config.mjs';
import { parseNote, serializeNote } from './frontmatter.mjs';
import { displayId, uuidv7 } from './id.mjs';
import { isRed, privacyOf } from './labels.mjs';
import { assertNoSecrets } from './secrets.mjs';
import { validateNote } from './validate.mjs';
import { commitBrainEdits } from './write.mjs';

export const HANDOFF_TAG = 'handoff';
export const HANDOFF_SCHEMA = 1;
const MAX_TEXT = 8_000;
const MAX_ITEMS = 30;
const MAX_ITEM = 300;
const ORDER = [
  'id', 'type', 'summary', 'owner', 'origin', 'visibility', 'classification', 'privacy',
  'status', 'created', 'updated', 'tags', 'machine', 'handoff_at', 'closed_by',
];

const pad = (value) => String(value).padStart(2, '0');
const localDay = (now) => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const localTime = (now) => `${pad(now.getHours())}:${pad(now.getMinutes())}`;

/** A machine name usable in a file name and a note: the host name unless one is given (`--machine`). */
export function machineName(value = hostname()) {
  const name = String(value ?? '').replace(/[\\/:*?"<>|#^[\]\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return name || 'unknown-machine';
}

function list(value, label) {
  const items = (Array.isArray(value) ? value : value ? [value] : [])
    .flatMap((item) => String(item).split(label === 'next' ? /\r?\n/ : /[,\r\n]/))
    .map((item) => item.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (items.length > MAX_ITEMS) throw new Error(`At most ${MAX_ITEMS} ${label} entries.`);
  const long = items.find((item) => item.length > MAX_ITEM);
  if (long) throw new Error(`A ${label} entry is longer than ${MAX_ITEM} characters.`);
  return [...new Set(items)];
}

function journalFiles(vault) {
  const folder = join(vault, loadVaultConfig(vault).roles.journal);
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
    .map((entry) => ({ path: join(folder, entry.name), rel: `${loadVaultConfig(vault).roles.journal}/${entry.name}`.replaceAll('\\', '/') }));
}

const isHandoff = (props) => props.type === 'daily'
  && (Array.isArray(props.tags) ? props.tags : [props.tags]).map((tag) => String(tag ?? '').toLowerCase()).includes(HANDOFF_TAG);

function sections(body) {
  const result = {};
  let current = null;
  for (const line of String(body).replace(/\r\n?/g, '\n').split('\n')) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) { current = heading[1].toLowerCase(); result[current] = []; continue; }
    if (current) result[current].push(line);
  }
  return result;
}

const bullets = (lines = []) => lines.map((line) => line.match(/^\s*[-*]\s+(?:\[[ xX]\]\s+)?(.*)$/)?.[1]?.replace(/^`(.*)`$/, '$1').trim()).filter(Boolean);

/** Reads one handoff note into its parts; the next steps keep whether they were ticked in the note. */
export function readHandoff(file) {
  const parsed = parseNote(readFileSync(file.path, 'utf8'));
  if (!parsed.hasFm || !isHandoff(parsed.props)) return null;
  const parts = sections(parsed.body);
  const next = (parts.next ?? []).map((line) => line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.*)$/) ?? line.match(/^\s*[-*]\s+()(.*)$/))
    .filter(Boolean).map(([, mark, text]) => ({ step: text.trim(), done: /x/i.test(mark) })).filter(({ step }) => step);
  return {
    path: file.rel,
    id: parsed.props.id ?? null,
    title: parsed.body.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? file.rel,
    status: String(parsed.props.status ?? 'open'),
    machine: parsed.props.machine ? String(parsed.props.machine) : null,
    at: parsed.props.handoff_at ? String(parsed.props.handoff_at) : null,
    date: parsed.props.created ? String(parsed.props.created) : null,
    privacy: privacyOf(parsed.props),
    done: (parts.done ?? []).join('\n').trim(),
    next,
    files: bullets(parts.files),
    branches: bullets(parts.branches),
  };
}

/** Every handoff note of the Journal, newest first (by its handoff time, then its path). */
export function listHandoffs(vault) {
  const handoffs = [];
  const unreadable = [];
  for (const file of journalFiles(vault)) {
    try {
      const handoff = readHandoff(file);
      if (handoff) handoffs.push(handoff);
    } catch (error) {
      unreadable.push({ path: file.rel, reason: error.code ?? error.message });
    }
  }
  handoffs.sort((a, b) => String(b.at ?? b.date ?? '').localeCompare(String(a.at ?? a.date ?? '')) || b.path.localeCompare(a.path));
  return { handoffs, unreadable };
}

/**
 * The most recent open handoff, or null. `mcp: true` (MCP tool, session digest) leaves out a handoff
 * labelled privacy red, like every other MCP read; the result then says how many were left out.
 */
export function latestHandoff(vault, { mcp = false } = {}) {
  const { handoffs, unreadable } = listHandoffs(vault);
  const open = handoffs.filter((handoff) => handoff.status === 'open');
  const visible = mcp ? open.filter((handoff) => !isRed(handoff)) : open;
  return {
    schemaVersion: HANDOFF_SCHEMA,
    handoff: visible[0] ?? null,
    open: visible.length,
    ...(open.length !== visible.length ? { hidden: { count: open.length - visible.length, reason: 'privacy red' } } : {}),
    ...(unreadable.length ? { unreadable } : {}),
  };
}

function body({ title, done, next, files, branches, machine, day, time }) {
  return [
    `# ${title}`,
    '',
    '## Done',
    '',
    done || '_Not given._',
    '',
    '## Next',
    '',
    ...(next.length ? next.map((step) => `- [ ] ${step}`) : ['_No open step._']),
    '',
    '## Files',
    '',
    ...(files.length ? files.map((file) => `- \`${file.replaceAll('`', "'")}\``) : ['_None given._']),
    '',
    '## Branches',
    '',
    ...(branches.length ? branches.map((branch) => `- \`${branch.replaceAll('`', "'")}\``) : ['_None given._']),
    '',
    '## Machine',
    '',
    `${machine}, ${day} ${time}`,
    '',
  ].join('\n');
}

/**
 * Writes a handoff note through the brain's safe write path (secret guard before anything is written,
 * all-or-nothing commit, log entry, index refresh) and closes the open handoffs before it.
 * `dryRun` returns the same plan and the note text and writes nothing.
 */
export function writeHandoff(vault, options = {}, now = new Date()) {
  const config = loadVaultConfig(vault);
  const machine = machineName(options.machine ?? hostname());
  const day = localDay(now);
  const time = localTime(now);
  const done = String(options.text ?? '').replace(/\r\n?/g, '\n').trim();
  if (done.length > MAX_TEXT) throw new Error(`The handoff text is longer than ${MAX_TEXT} characters.`);
  const next = list(options.next, 'next');
  const files = list(options.files, 'files');
  const branches = list(options.branches, 'branches');
  if (!done && !next.length) throw new Error('A handoff needs what was done (text or --from-stdin) or at least one --next step.');
  const title = String(options.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 100) || `Handoff ${day} ${time} ${machine}`;
  // Secrets are refused before any file is read for writing; the guard runs again on the final text.
  assertNoSecrets(JSON.stringify({ title, done, next, files, branches, machine }));

  const folder = config.roles.journal;
  const stem = `Handoff ${day} ${time.replace(':', '')} ${machine}`;
  let name = `${stem}.md`;
  for (let counter = 2; existsSync(join(vault, folder, name)); counter += 1) name = `${stem} (${counter}).md`;
  const rel = `${folder}/${name}`.replaceAll('\\', '/');
  const link = name.slice(0, -3);

  const props = {
    id: uuidv7(now.getTime()),
    type: 'daily',
    summary: `Session handoff from ${machine.slice(0, 40)} on ${day} with ${next.length} open next step(s) to resume.`,
    owner: config.owner,
    origin: config.vault_id,
    visibility: 'personal',
    classification: 'restricted',
    privacy: 'orange',
    status: 'open',
    created: day,
    updated: day,
    tags: [HANDOFF_TAG],
    machine,
    handoff_at: now.toISOString(),
  };
  const findings = validateNote(props);
  if (findings.length) throw new Error(`Note schema validation failed: ${findings.map(({ code, field }) => `${code}:${field}`).join(', ')}`);
  const text = serializeNote(props, body({ title, done, next, files, branches, machine, day, time }), ORDER);
  assertNoSecrets(text);

  // The open handoffs before this one are closed in the same commit, pointing at the new one.
  const closes = [];
  for (const handoff of listHandoffs(vault).handoffs.filter((item) => item.status === 'open')) {
    const path = join(vault, handoff.path);
    const parsed = parseNote(readFileSync(path, 'utf8'));
    parsed.props.status = 'closed';
    parsed.props.closed_by = `[[${link}]]`;
    parsed.props.updated = day;
    closes.push({ path, rel: handoff.path, text: serializeNote(parsed.props, parsed.body, ORDER) });
  }

  const result = {
    schemaVersion: HANDOFF_SCHEMA,
    dryRun: Boolean(options.dryRun),
    written: false,
    path: rel,
    id: props.id,
    displayId: displayId(props.id),
    title,
    machine,
    date: day,
    time,
    status: 'open',
    done,
    next,
    files,
    branches,
    closes: closes.map(({ rel: closed }) => closed),
  };
  if (options.dryRun) return { ...result, text };
  const { index } = commitBrainEdits(vault, [
    { path: join(vault, folder, name), rel, text, create: true },
    ...closes,
  ], `handoff | [[${link}]] (${next.length} next step(s))`, now);
  return { ...result, written: true, index };
}

/** Marks the latest open handoff closed (picked up, nothing left to hand over). */
export function closeLatestHandoff(vault, now = new Date()) {
  const { handoff } = latestHandoff(vault);
  if (!handoff) return { schemaVersion: HANDOFF_SCHEMA, closed: null };
  const path = join(vault, handoff.path);
  const parsed = parseNote(readFileSync(path, 'utf8'));
  parsed.props.status = 'closed';
  parsed.props.updated = localDay(now);
  const { index } = commitBrainEdits(vault, [{ path, rel: handoff.path, text: serializeNote(parsed.props, parsed.body, ORDER) }],
    `handoff closed | [[${handoff.path.split('/').at(-1).slice(0, -3)}]]`, now);
  return { schemaVersion: HANDOFF_SCHEMA, closed: handoff.path, index };
}
