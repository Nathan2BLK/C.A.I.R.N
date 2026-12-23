// View model of the Guarantees panel (GET /api/guarantees): what Cairn promises, checked on this computer.
// Pure functions, no DOM: the panel, its tile on Control and its signal all read the same model.

// status -> [badge tone, word a person reads, order on the page]
const STATUS = {
  broken: ['error', 'Broken here', 0],
  attention: ['attention', 'Look at this', 1],
  held: ['ok', 'Held', 2],
  proven: ['ok', 'Held by tests', 3],
  unchecked: ['neutral', 'Nothing to check yet', 4],
  declared: ['neutral', 'Words only', 5],
};
const BASIS = {
  'checked-here': 'Checked on this computer, each time you open this page.',
  tests: 'Nothing to look at on a computer: tests that run before every release hold it.',
  declared: 'Words only. No mechanism holds it yet, so Cairn does not call it a guarantee.',
};
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function guaranteeRow(entry) {
  const [tone, word, order] = STATUS[entry.status] ?? ['neutral', entry.status, 9];
  return {
    id: entry.id, title: entry.title, promise: entry.promise, status: entry.status, tone, word, order,
    evidence: Array.isArray(entry.evidence) ? entry.evidence : [], fix: entry.fix ?? null,
    why: entry.why ?? '', limits: entry.limits ?? null, adjust: entry.adjust ?? null, basis: BASIS[entry.basis] ?? '',
    proof: (entry.proof ?? []).map(({ file, test }) => (test ? `${file}: “${test}”` : file)),
    command: `cairn guarantees ${entry.id}`,
    open: entry.status === 'broken' || entry.status === 'attention',
  };
}

/** { rows, totals, headline, detail, tone, signal }: `signal` is null when nothing needs the person. */
export function guaranteesModel(data) {
  const rows = (data?.guarantees ?? []).map(guaranteeRow).sort((a, b) => a.order - b.order);
  const totals = data?.totals ?? { held: 0, attention: 0, broken: 0, declared: 0, unchecked: 0, total: rows.length, worst: 'held' };
  const tone = totals.broken > 0 ? 'error' : totals.attention > 0 ? 'attention' : 'ok';
  const headline = totals.broken > 0
    ? `${count(totals.broken, 'promise')} broken on this computer`
    : totals.attention > 0
      ? `${count(totals.attention, 'promise')} to look at`
      : `${count(totals.held, 'promise')} held on this computer`;
  const parts = [`${totals.held} held`];
  if (totals.attention) parts.push(`${totals.attention} to look at`);
  if (totals.broken) parts.push(`${totals.broken} broken`);
  if (totals.unchecked) parts.push(`${totals.unchecked} with nothing to check yet`);
  if (totals.declared) parts.push(`${totals.declared} in words only`);
  const signal = totals.broken > 0
    ? { tone: 'error', text: headline, href: '#/control/guarantees' }
    : totals.attention > 0 ? { tone: 'attention', text: headline, href: '#/control/guarantees' } : null;
  return { rows, totals, headline, detail: `${parts.join(', ')}.`, tone, signal, version: data?.version ?? null };
}
