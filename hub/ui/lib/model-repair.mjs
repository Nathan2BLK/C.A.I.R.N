// "Repair…" for an unreadable Cairn file (POST /api/actions/repair-file, core/hub/repair.mjs): the preview and
// the result in plain words. Pure: tested in node.

/** What each file is called where the hub reports it, and the dialog's title. */
export const REPAIR_META = {
  config: { name: 'Cairn config', title: 'Repair the Cairn config' },
  settings: { name: 'hub settings', title: 'Repair the hub settings' },
  schedules: { name: 'scheduled tasks file', title: 'Repair the scheduled tasks file' },
  maintenance: { name: 'background jobs file', title: 'Repair the background jobs file' },
};

const slash = (p) => String(p || '').replace(/\\/g, '/');
const fileName = (p) => slash(p).split('/').pop();

/** The preview: the file that moves and where, why, what the defaults mean, and that nothing else changes. */
export function repairPreview(data = {}) {
  const p = data.plan || {};
  const meta = REPAIR_META[p.file] || { name: 'file' };
  const from = slash(p.path);
  const to = slash(p.moveTo);
  return {
    summary: `Your ${meta.name} ${fileName(from) ? `(${fileName(from)}) ` : ''}cannot be read${p.reason ? `: ${p.reason}` : ''}. Cairn moves it to ${fileName(to) || '<file>.broken-<time>'} and starts from the defaults for this file; nothing else changes.`,
    changes: [{ path: from, op: 'move', lines: [{ type: 'del', text: from }, { type: 'add', text: to }] }],
    command: null,
    reversible: true,
    undo: `The old file is kept as ${to}: to go back, fix it and rename it to ${fileName(from)}.`,
    followUp: p.after ? { note: p.after } : null,
    notes: [],
    blocked: null,
    job: false,
  };
}

/** The toast once it is done. */
export function repairToast(r = {}) {
  const meta = REPAIR_META[r.file] || { name: 'file' };
  return { tone: 'ok', title: `${meta.name.charAt(0).toUpperCase()}${meta.name.slice(1)} repaired`, body: r.movedTo ? `The old file is kept as ${fileName(r.movedTo)}, next to it. Cairn uses the defaults now.` : 'Cairn uses the defaults now.' };
}

/**
 * Which file a Setup › Health row can repair: a `config-invalid` finding whose file cannot be read at all
 * (not valid JSON, not a JSON object). A config with one wrong value is fixed by hand, never moved aside.
 */
export function repairableFinding(f) {
  if (!f || f.rule !== 'config-invalid') return null;
  return /not valid JSON|must hold a JSON object|not a JSON object/.test(String(f.message || '')) ? 'config' : null;
}
