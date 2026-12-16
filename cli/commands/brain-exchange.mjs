import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { cairnAdapter } from '../../brain-adapters/cairn/index.mjs';
import { okfAdapter } from '../../brain-adapters/okf/index.mjs';
import { loadVaultConfig } from '../../core/brain/config.mjs';
import { uuidv7 } from '../../core/brain/id.mjs';
import { findSecretCategory } from '../../core/brain/secrets.mjs';
import { CLASSIFICATION_LEVELS, isRed, readLabel } from '../../core/brain/labels.mjs';

const CLASSIFICATIONS = CLASSIFICATION_LEVELS;
const RAW_DIRECTORIES = new Set(['inbox', 'work', 'workstreams', 'journal', 'attachments', 'tickets']);
function fail(message) {
  process.stderr.write(`${message}\n`);
  return 1;
}

function optionMap(options, allowed) {
  const values = new Map();
  const flags = new Set();
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    const specification = allowed[option];
    if (!specification) throw new Error(`Unknown brain exchange option: ${option}`);
    if (specification === true) flags.add(option);
    else {
      const value = options[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`The ${option} option requires a value`);
      values.set(option, value);
      index += 1;
    }
  }
  return { values, flags };
}

function stricterClassification(raw, fallback) {
  // Read like every label (labels.mjs); an absent or unknown one is restricted.
  const label = readLabel(CLASSIFICATIONS, raw);
  const source = label.known ? label.value : null;
  const sourceRank = CLASSIFICATIONS.indexOf(source);
  const fallbackRank = CLASSIFICATIONS.indexOf(fallback);
  if (sourceRank < 0 || fallbackRank < 0) return 'restricted';
  return CLASSIFICATIONS[Math.max(sourceRank, fallbackRank)];
}

export function classificationGate(note, audience) {
  const pathParts = note.path.replaceAll('\\', '/').split('/');
  if (pathParts.some((part) => RAW_DIRECTORIES.has(part.toLowerCase())) || /^log\.md$/i.test(note.path)) {
    return 'raw-layer';
  }
  if (isRed(note.props)) return 'privacy';
  // Read like every label (labels.mjs): `Internal` is internal; a list counts as its strictest item.
  const label = readLabel(CLASSIFICATIONS, note.props?.classification);
  if (label.value === null) return 'unlabeled';
  if (!label.known) return 'invalid-classification';
  const classification = label.value;
  if (classification !== 'public' && classification !== 'internal') return classification;
  if (CLASSIFICATIONS.indexOf(classification) > CLASSIFICATIONS.indexOf(audience)) return 'audience';
  const content = `${JSON.stringify(note.props)}\n${note.body}`;
  if (findSecretCategory(content)) return 'secret';
  return 'included';
}

export function selectShareable(notes, audience) {
  const included = [];
  const excluded = new Map();
  for (const note of notes) {
    const reason = classificationGate(note, audience);
    if (reason === 'included') included.push(note);
    else excluded.set(reason, (excluded.get(reason) ?? 0) + 1);
  }
  return {
    included,
    excluded: Object.fromEntries([...excluded].sort(([left], [right]) => left.localeCompare(right))),
  };
}

function report(command, selection, extra = {}) {
  return {
    schemaVersion: 1,
    command,
    included: selection.included.length,
    excluded: selection.excluded,
    ...extra,
  };
}

function printReport(value) {
  process.stdout.write(`Included: ${value.included}\n`);
  const reasons = Object.entries(value.excluded);
  if (reasons.length === 0) process.stdout.write('Excluded: 0\n');
  else {
    process.stdout.write('Excluded:\n');
    for (const [reason, count] of reasons) process.stdout.write(`  ${reason}: ${count}\n`);
  }
  if (value.written !== undefined) process.stdout.write(`Written: ${value.written}\n`);
  if (value.skipped !== undefined) process.stdout.write(`Skipped: ${value.skipped}\n`);
  if (value.dryRun) process.stdout.write('Dry run: no files were changed.\n');
}

export function resolveVault(explicit, from = process.env.CAIRN_BRAIN) {
  const root = explicit ?? from;
  if (!root) throw new Error('No vault found. Set CAIRN_BRAIN or pass --vault <dir>.');
  if (!existsSync(root)) throw new Error(`No vault found at ${root}`);
  return root;
}

function runExport(options) {
  let parsed;
  try {
    parsed = optionMap(options, {
      '--format': 'value',
      '--to': 'value',
      '--min-classification': 'value',
      '--vault': 'value',
    });
  } catch (error) { return fail(error.message); }
  const format = parsed.values.get('--format');
  const destination = parsed.values.get('--to');
  const audience = parsed.values.get('--min-classification') ?? 'internal';
  if (format !== 'okf') return fail(`Unsupported export format: ${format ?? ''}`);
  if (!destination) return fail('brain export requires --to <dir>');
  if (!['public', 'internal'].includes(audience)) return fail('--min-classification must be public or internal');

  try {
    const vault = resolveVault(parsed.values.get('--vault'));
    const selection = selectShareable(cairnAdapter.read(vault), audience);
    if (selection.excluded.secret) {
      printReport(report('export', selection, { refused: true }));
      return fail('Export refused: secret-like content was found in a shareable note.');
    }
    const output = okfAdapter.write(selection.included, destination);
    mkdirSync(destination, { recursive: true });
    const value = report('export', selection, { format, audience, written: output.written.length });
    writeFileSync(join(destination, 'cairn-export-report.json'), `${JSON.stringify(value, null, 2)}\n`);
    printReport(value);
    return 0;
  } catch (error) { return fail(`Cannot export brain: ${error.message}`); }
}

function slug(text) {
  return String(text).normalize('NFKD').replace(/[^\w\s-]/g, '').trim().toLowerCase().replace(/[\s_]+/g, '-') || 'note';
}

export function safeNamespace(value) {
  const namespace = String(value ?? 'OKF');
  if (!namespace || namespace === '.' || namespace === '..' || /[:/\\]/.test(namespace)) {
    throw new Error('Invalid --namespace');
  }
  return [namespace];
}

function runImport(options) {
  let parsed;
  try {
    parsed = optionMap(options, {
      '--format': 'value',
      '--from': 'value',
      '--namespace': 'value',
      '--default-classification': 'value',
      '--vault': 'value',
      '--apply': true,
    });
  } catch (error) { return fail(error.message); }
  const format = parsed.values.get('--format');
  const source = parsed.values.get('--from');
  const fallback = parsed.values.get('--default-classification') ?? 'restricted';
  if (format !== 'okf') return fail(`Unsupported import format: ${format ?? ''}`);
  if (!source) return fail('brain import requires --from <dir>');
  if (!CLASSIFICATIONS.includes(fallback)) return fail('Invalid --default-classification');

  try {
    const vault = resolveVault(parsed.values.get('--vault'));
    const namespace = safeNamespace(parsed.values.get('--namespace') ?? 'OKF');
    const imported = okfAdapter.read(source).map((note) => {
      const classification = stricterClassification(note.props.classification, fallback);
      const digest = createHash('sha256').update(`${note.path}\0${note.body}`).digest('hex').slice(0, 12);
      return {
        ...note,
        path: ['Inbox', ...namespace, `${slug(note.title)}-${digest}.md`].join('/'),
        props: {
          ...note.props,
          id: uuidv7(),
          type: 'source',
          summary: note.props.summary,
          owner: note.props.owner ?? 'okf-import',
          origin: `okf:${note.path}`,
          visibility: 'personal',
          classification,
          privacy: 'orange',
        },
      };
    });
    const apply = parsed.flags.has('--apply');
    const existing = imported.filter((note) => existsSync(join(vault, ...note.path.split('/'))));
    const pending = imported.filter((note) => !existsSync(join(vault, ...note.path.split('/'))));
    const result = apply ? cairnAdapter.write(pending, vault) : { written: [], skipped: existing.map(({ path }) => ({ path, reason: 'exists' })) };
    const value = {
      schemaVersion: 1,
      command: 'import',
      format,
      dryRun: !apply,
      included: imported.length,
      excluded: existing.length ? { exists: existing.length } : {},
      written: result.written.length,
      skipped: existing.length + result.skipped.length,
    };
    printReport(value);
    return 0;
  } catch (error) { return fail(`Cannot import brain: ${error.message}`); }
}

function runCatalog(options) {
  let parsed;
  try {
    parsed = optionMap(options, { '--out': 'value', '--vault': 'value', '--min-classification': 'value' });
  } catch (error) { return fail(error.message); }
  const audience = parsed.values.get('--min-classification') ?? 'internal';
  if (!['public', 'internal'].includes(audience)) return fail('--min-classification must be public or internal');
  try {
    const vault = resolveVault(parsed.values.get('--vault'));
    const config = loadVaultConfig(vault);
    const selection = selectShareable(cairnAdapter.read(vault), audience);
    if (selection.excluded.secret) return fail('Catalog refused: secret-like content was found in a shareable note.');
    const lines = [
      `# ${config.name ?? config.vault_id}`,
      `> Shareable notes from ${basename(vault)} (classification ceiling: ${audience})`,
      '',
      '## Notes',
    ];
    for (const note of selection.included.sort((a, b) => a.title.localeCompare(b.title))) {
      lines.push(`- [${note.title}](${note.path.replaceAll(' ', '%20')}): ${note.props.summary} (type: ${note.props.type})`);
    }
    const output = parsed.values.get('--out') ?? 'llms.txt';
    writeFileSync(output, `${lines.join('\n')}\n`);
    printReport(report('catalog', selection, { written: 1, out: output }));
    return 0;
  } catch (error) { return fail(`Cannot catalog brain: ${error.message}`); }
}

export function runBrainExchange(command, options = []) {
  if (command === 'export') return runExport(options);
  if (command === 'import') return runImport(options);
  if (command === 'catalog') return runCatalog(options);
  return fail(`Unknown brain exchange command: ${command}`);
}
