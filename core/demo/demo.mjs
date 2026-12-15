// `cairn demo`: a sandbox to explore Cairn safely. One folder holds a Cairn home, a sample brain made
// from the shipped `work` template with a dozen invented notes, and sample usage rows. Nothing is
// written outside that folder: not the user's Cairn home, brain, tool folders or settings.
import { mkdirSync, mkdtempSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serializeNote } from '../brain/frontmatter.mjs';
import { composeTemplate } from '../brain/templates/compose.mjs';
import { materializeTemplate } from '../brain/templates/materialize.mjs';

export const DEMO_SCHEMA = 'cairn.demo/1';
export const DEMO_TEMPLATE = 'work';
export const DEMO_OWNER = 'demo';
// Every note says what it is, in its front matter and its first line.
export const SAMPLE_TAG = 'sample-data';
const SAMPLE_BANNER = '> Sample data made up for the Cairn demo. Nothing here describes a real system, team or person.';
const NOTE_ORDER = ['id', 'type', 'summary', 'owner', 'origin', 'visibility', 'classification', 'privacy', 'status', 'created', 'updated', 'tags', 'topics', 'systems', 'related'];

// Fixed UUIDv7 ids, so two demos hold the same notes.
const id = (n) => `01938000-0000-7000-8000-${String(n).padStart(12, '0')}`;

// The invented brain of "Lumen", an imaginary photo-sharing app. [[links]] tie notes together.
export const SAMPLE_NOTES = [
  {
    path: 'Maps/Lumen platform.md', type: 'topic', title: 'Lumen platform',
    summary: 'Hub for the imaginary Lumen photo app: its services, decisions, gotchas and runbooks (sample data).',
    body: 'The Lumen platform: [[Upload service]], [[Thumbnail worker]] and [[Photo store]].\n\nStart with [[Use a queue between upload and thumbnails]] and [[Release Lumen]].',
  },
  {
    path: 'Maps/Reliability.md', type: 'topic', title: 'Reliability',
    summary: 'Hub for what keeps the imaginary Lumen app up: limits, retries and on-call habits (sample data).',
    body: 'See [[Retry storms after a deploy]], [[Clock skew breaks signed URLs]] and [[Roll back a bad release]].',
  },
  {
    path: 'Systems/Upload service.md', type: 'system', title: 'Upload service', topics: ['Lumen platform'],
    summary: 'The imaginary service that receives photos from the Lumen app and queues them for thumbnails (sample data).',
    body: 'Receives uploads and puts a job on the queue for the [[Thumbnail worker]]. Stores originals in [[Photo store]].\n\nKnown trap: [[Signed URLs expire after 15 minutes]].',
  },
  {
    path: 'Systems/Thumbnail worker.md', type: 'system', title: 'Thumbnail worker', topics: ['Lumen platform'],
    summary: 'The imaginary background worker that turns Lumen uploads into three thumbnail sizes (sample data).',
    body: 'Reads jobs queued by the [[Upload service]]. Known trap: [[Retry storms after a deploy]].',
  },
  {
    path: 'Systems/Photo store.md', type: 'system', title: 'Photo store', topics: ['Lumen platform'],
    summary: 'The imaginary object storage bucket where Lumen keeps original photos and thumbnails (sample data).',
    body: 'Written by the [[Upload service]] and the [[Thumbnail worker]]. Links are signed: [[Clock skew breaks signed URLs]].',
  },
  {
    path: 'Knowledge/Use a queue between upload and thumbnails.md', type: 'decision', title: 'Use a queue between upload and thumbnails', topics: ['Lumen platform'],
    summary: 'Decision (sample data): the Lumen upload service hands work to the thumbnail worker through a queue, not a direct call.',
    body: '## Context\n\nThumbnails took up to 8 seconds and uploads timed out.\n\n## Decision\n\nThe [[Upload service]] queues a job; the [[Thumbnail worker]] picks it up.\n\n## Consequences\n\nRetries need care: [[Retry storms after a deploy]].',
  },
  {
    path: 'Knowledge/Keep originals for 30 days.md', type: 'decision', title: 'Keep originals for 30 days', topics: ['Lumen platform'],
    summary: 'Decision (sample data): Lumen keeps original photos 30 days after deletion, then the photo store purges them.',
    body: '## Context\n\nPeople deleted photos by mistake.\n\n## Decision\n\n[[Photo store]] keeps originals 30 days.\n\n## Consequences\n\nStorage grows about 4 percent.',
  },
  {
    path: 'Knowledge/Retry storms after a deploy.md', type: 'gotcha', title: 'Retry storms after a deploy', topics: ['Reliability'],
    summary: 'Gotcha (sample data): after a Lumen deploy every queued job retries at once unless retries have jitter.',
    body: 'Symptom: the [[Thumbnail worker]] queue triples right after a release. Fix: add jitter to retries. Related: [[Roll back a bad release]].',
  },
  {
    path: 'Knowledge/Clock skew breaks signed URLs.md', type: 'gotcha', title: 'Clock skew breaks signed URLs', topics: ['Reliability'],
    summary: 'Gotcha (sample data): a server clock a few minutes off makes signed photo links fail before they should expire.',
    body: 'Seen on the [[Photo store]] links. Check the clock first. See also [[Signed URLs expire after 15 minutes]].',
  },
  {
    path: 'Knowledge/Signed URLs expire after 15 minutes.md', type: 'reference', title: 'Signed URLs expire after 15 minutes', topics: ['Lumen platform'],
    summary: 'Reference (sample data): signed links to Lumen photos last 15 minutes; the app asks for a new one when needed.',
    body: 'Issued by the [[Upload service]] for the [[Photo store]].',
  },
  {
    path: 'Procedures/Release Lumen.md', type: 'procedure', title: 'Release Lumen', topics: ['Lumen platform'],
    summary: 'Procedure (sample data): how the imaginary Lumen app is released, checked and, when needed, rolled back.',
    body: '## When to use\n\nEvery release.\n\n## Steps\n\n1. Deploy the [[Upload service]], then the [[Thumbnail worker]].\n2. Watch the queue for 10 minutes ([[Retry storms after a deploy]]).\n\n## Validation\n\nA test upload shows three thumbnails.\n\n## Rollback\n\n[[Roll back a bad release]].',
  },
  {
    path: 'Procedures/Roll back a bad release.md', type: 'procedure', title: 'Roll back a bad release', topics: ['Reliability'],
    summary: 'Procedure (sample data): put the previous Lumen version back and drain the queue without losing uploads.',
    body: '## When to use\n\nWhen [[Release Lumen]] fails its validation.\n\n## Steps\n\n1. Redeploy the previous version.\n2. Pause the [[Thumbnail worker]], then resume it.\n\n## Validation\n\nThe queue drains.\n\n## Rollback\n\nNone: this is the rollback.',
  },
];

function noteText(note, index) {
  const props = {
    id: id(index + 1),
    type: note.type,
    summary: note.summary,
    owner: DEMO_OWNER,
    origin: 'cairn demo',
    visibility: 'personal',
    classification: 'internal',
    privacy: 'green',
    status: 'active',
    created: '2026-01-15',
    updated: '2026-01-15',
    tags: [SAMPLE_TAG],
    ...(note.topics ? { topics: note.topics.map((topic) => `[[${topic}]]`) } : {}),
  };
  return serializeNote(props, `# ${note.title}\n\n${SAMPLE_BANNER}\n\n${note.body}\n`, NOTE_ORDER);
}

// Sample usage rows: a week of invented sessions for each tool, in each tool's own unit.
export function sampleUsageRows(now = new Date()) {
  const rows = [];
  const day = 24 * 60 * 60 * 1000;
  for (let back = 6; back >= 0; back -= 1) {
    const base = new Date(now.getTime() - back * day);
    base.setUTCHours(9, 0, 0, 0);
    const at = (hours) => new Date(base.getTime() + hours * 60 * 60 * 1000).toISOString();
    const n = 7 - back;
    rows.push(
      { tool: 'claude-code', session_id: `demo-claude-${n}`, ts: at(1), model: 'claude-sonnet-sample', call_id: `demo-call-${n}-1`, input_tokens: 1200 * n, output_tokens: 300 * n, cached: 4000, cache_write_tokens: 500, cost_native: 1500 * n + 500, unit: 'token', sample: true },
      { tool: 'claude-code', session_id: `demo-claude-${n}`, ts: at(2), model: 'claude-haiku-sample', call_id: `demo-call-${n}-2`, input_tokens: 800, output_tokens: 200, cached: 0, cache_write_tokens: 0, cost_native: 1000, unit: 'token', agent: 'committer', sample: true },
      { tool: 'copilot', session_id: `demo-copilot-${n}`, ts: at(3), model: 'sample-model', input_tokens: 2000, output_tokens: 400, cached: 0, cost_native: 1_500_000_000 * n, unit: 'nano_aiu', sample: true },
      { tool: 'kiro', session_id: `demo-kiro-${n}`, ts: at(4), model: 'sample-model', input_tokens: 0, output_tokens: 0, cached: 0, cost_native: 0.5 * n, unit: 'credit', sample: true },
    );
  }
  return rows;
}

const SOURCE_ENV = {
  CAIRN_COPILOT_SESSIONS: ['sources', 'copilot'],
  CAIRN_KIRO_SESSIONS: ['sources', 'kiro'],
  CAIRN_CLAUDE_PROJECTS: ['sources', 'claude'],
};

/**
 * Creates the demo in `dir` (a new folder, or an empty one; default: a new temporary folder).
 * @returns {{schema, dir, home, vault, ledger, notes: string[], usageRows: number, env: Record<string,string>, written: string[]}}
 */
export function createDemo({ dir, now = new Date() } = {}) {
  const root = dir ? resolve(dir) : mkdtempSync(join(tmpdir(), 'cairn-demo-'));
  if (existsSync(root) && readdirSync(root).length > 0) throw new Error(`Refused: ${root} is not empty. Give a new or empty folder (--dir), or leave --dir out for a new temporary one.`);
  const home = join(root, 'home');
  const vault = join(root, 'brain');
  mkdirSync(home, { recursive: true });

  const composed = composeTemplate(DEMO_TEMPLATE);
  if (composed.findings.length > 0) throw new Error(`Brain template ${DEMO_TEMPLATE} is not usable: ${composed.findings.map(({ message }) => message).join('; ')}`);
  materializeTemplate(composed, vault, { owner: DEMO_OWNER, vaultId: 'cairn-demo', record: true });
  const notes = SAMPLE_NOTES.map((note, index) => {
    const target = join(vault, ...note.path.split('/'));
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, noteText(note, index), 'utf8');
    return note.path;
  });

  const rows = sampleUsageRows(now);
  const ledger = join(home, 'usage', 'ledger.jsonl');
  mkdirSync(join(home, 'usage'), { recursive: true });
  writeFileSync(ledger, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
  // The sandbox home points at the sample brain, so tools started with --home find it.
  writeFileSync(join(home, 'config.json'), `${JSON.stringify({ vault }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });

  // Empty session folders, so a hub started for the demo reads no real tool sessions.
  const env = { CAIRN_HOME: home, CAIRN_BRAIN: vault };
  for (const [name, parts] of Object.entries(SOURCE_ENV)) {
    const folder = join(root, ...parts);
    mkdirSync(folder, { recursive: true });
    env[name] = folder;
  }
  writeFileSync(join(root, 'README.md'), `# Cairn demo\n\n${SAMPLE_BANNER}\n\n- \`home/\`: a Cairn home (config, usage ledger with sample rows)\n- \`brain/\`: a sample brain from the \`${DEMO_TEMPLATE}\` template\n- \`sources/\`: empty tool session folders, so the hub reads none of yours\n\nDelete this folder when you are done; nothing else was changed.\n`, 'utf8');
  return { schema: DEMO_SCHEMA, dir: root, home, vault, ledger, notes, usageRows: rows.length, env };
}

/** The commands that run the hub against the demo: plain, and with the sandbox variables for POSIX shells and PowerShell. */
export function demoCommands(demo, port) {
  const quote = (value) => (/^[A-Za-z0-9_./:\\-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`);
  const psQuote = (value) => `'${value.replace(/'/g, "''")}'`;
  const args = (q) => `--home ${q(demo.home)} --vault ${q(demo.vault)} --port ${port}`;
  return {
    hub: `cairn hub ${args(quote)}`,
    posix: `${Object.entries(demo.env).map(([key, value]) => `${key}=${quote(value)}`).join(' ')} cairn hub ${args(quote)}`,
    powershell: `${Object.entries(demo.env).map(([key, value]) => `$env:${key}=${psQuote(value)}`).join('; ')}; cairn hub ${args(psQuote)}`,
  };
}
