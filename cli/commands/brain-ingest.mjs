import {
  configuredConnectors, doneIngest, ingestStatus, listIngest, planIngest, showIngest, syncConnectors,
} from '../../core/brain/ingest.mjs';

function parseOptions(options) {
  const result = { positional: [], json: false };
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (option === '--json') result.json = true;
    else if (option === '--cached') result.cached = true;
    else if (option === '--skip') result.skip = true;
    else if (option === '--hub') result.hub = true;
    else if (option === '--connector') result.connector = options[++index];
    else if (option === '--section') result.section = options[++index];
    else if (option === '--limit') result.limit = Number(options[++index]);
    else if (option.startsWith('--')) throw new Error(`Unknown brain ingest option: ${option}`);
    else result.positional.push(option);
  }
  if (result.connector !== undefined && !['confluence', 'jira'].includes(result.connector)) {
    throw new Error(`Unknown ingest connector: ${result.connector || ''}`);
  }
  if (result.limit !== undefined && (!Number.isInteger(result.limit) || result.limit < 1)) {
    throw new Error('brain ingest --limit must be a positive integer');
  }
  return result;
}

function print(value, json) {
  process.stdout.write(json ? `${JSON.stringify(value, null, 2)}\n` : `${value}\n`);
}

function humanList(items) {
  if (!items.length) return 'Ingest queue is empty.';
  return items.map((item) => `${item.connector}\t${item.id}\t${item.status}\t${item.title}`).join('\n');
}

function humanPlan(plan) {
  const outline = plan.outline.map(([heading]) => `- ${heading}`).join('\n');
  return `# ${plan.title} [${plan.connector}/${plan.id}] ${plan.status}${plan.version != null ? ` v${plan.version}` : ''}\n`
    + `${plan.lines ?? 0} lines; outline:\n${outline || '(no sections)'}\n`
    + `Next: brain ingest show ${plan.id} --connector ${plan.connector}, then brain ingest done ${plan.id} --connector ${plan.connector}`;
}

function humanStatus(rows) {
  return rows.map((row) => {
    const states = Object.entries(row.byStatus).map(([state, count]) => `${state} ${count}`).join(', ');
    return `${row.connector}: ${row.total} cached, ${row.pending} pending${states ? ` (${states})` : ''}; last sync ${row.updated?.slice(0, 16) ?? 'never'}`;
  }).join('\n');
}

export async function runBrainIngest(vault, options = [], dependencies = {}) {
  const [subcommand, ...rest] = options;
  const parsed = parseOptions(rest);
  const names = Object.keys(configuredConnectors(vault));
  if (!names.includes(parsed.connector) && parsed.connector) {
    throw new Error(`Connector '${parsed.connector}' is not configured`);
  }

  if (subcommand === 'list') {
    const reports = parsed.cached ? [] : await syncConnectors(vault, {
      connector: parsed.connector,
      fetch: dependencies.fetch ?? globalThis.fetch,
    });
    const items = listIngest(vault, parsed);
    print(parsed.json ? { reports, items } : `${reports.map((report) =>
      `${report.connector}: ${report.new.length} new, ${report.changed.length} changed, ${report.removed.length} removed, ${report.unchanged} unchanged`).join('\n')}\n${humanList(items)}`.trim(), true === parsed.json);
    return 0;
  }
  if (subcommand === 'plan') {
    if (parsed.positional.length > 1) throw new Error('Usage: cairn brain ingest plan [id] [--connector confluence|jira]');
    const plan = planIngest(vault, parsed.positional[0] || null, parsed);
    print(parsed.json ? plan : humanPlan(plan), parsed.json);
    return 0;
  }
  if (subcommand === 'show') {
    if (parsed.positional.length !== 1) throw new Error('Usage: cairn brain ingest show <id> [--section H] [--connector confluence|jira]');
    const text = showIngest(vault, parsed.positional[0], parsed);
    process.stdout.write(parsed.json ? `${JSON.stringify({ text })}\n` : text);
    return 0;
  }
  if (subcommand === 'done') {
    if (parsed.positional.length !== 1) throw new Error('Usage: cairn brain ingest done <id> [--skip] [--hub] [--connector confluence|jira]');
    const result = doneIngest(vault, parsed.positional[0], parsed);
    print(parsed.json ? result : result.path ? `${result.skipped ? 'skipped' : 'done'} ${result.id} -> ${result.path}`
      : `${result.skipped ? 'skipped' : 'done'} ${result.id}`, parsed.json);
    return 0;
  }
  if (subcommand === 'status') {
    const status = ingestStatus(vault, parsed);
    print(parsed.json ? status : humanStatus(status), parsed.json);
    return 0;
  }
  throw new Error('Usage: cairn brain ingest <list|plan|done|show|status>');
}
