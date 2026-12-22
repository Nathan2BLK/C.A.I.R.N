// What the screens say about a tool's sign-in, from GET /api/workspace/signin (core/workspace/signin.mjs).
// Pure, tested in node. "Signed out" is only said when the tool said so; the rest is "not known".

const WORD = { in: { kind: 'ok', word: 'Signed in' }, out: { kind: 'needs', word: 'Signed out' }, unknown: { kind: 'pending', word: 'Not known yet' } };

/** One row: { id, name, kind, word, text, phase: 'idle'|'waiting'|'failed', act: 'signin'|'check'|null, url, code } */
export function signInRow(row) {
  const job = row.job || null;
  const base = { id: row.id, name: row.name, url: null, code: null, canUseCode: Boolean(row.canUseCode), again: false, command: row.command };
  if (job && job.state === 'waiting') {
    return { ...base, ...WORD.out, word: 'Signing in', phase: 'waiting', act: null, url: job.url, code: job.code, useCode: Boolean(job.useCode),
      text: job.useCode ? (job.code || job.url ? `Open ${row.name}’s page on any device and confirm the code.` : `Asking ${row.name} for a code…`)
        : `${row.name} opened its sign-in page in your browser. Finish there; this line updates by itself.` };
  }
  const word = WORD[row.state] || WORD.unknown;
  if (job && job.state === 'failed' && (row.state !== 'in' || job.stillIn)) {
    return { ...base, ...word, phase: 'failed', act: row.canSignIn ? 'signin' : null, again: Boolean(job.stillIn),
      text: job.stillIn ? `${job.message} If its sessions are still refused, sign out and in again.` : `The sign-in did not finish. ${job.message || ''}`.trim() };
  }
  const text = row.state === 'in' ? 'Ready for sessions.'
    : row.state === 'out' ? (row.canSignIn ? 'Its sessions fail until you sign in.' : 'Its own program was not found, so Cairn cannot start the sign-in.')
      : row.asks === false ? `${row.name} has no command that tells. Check opens an empty session to find out; no model runs.` : `${row.name} did not give a clear answer.`;
  return { ...base, ...word, phase: 'idle', text, act: row.state === 'in' ? null : row.state === 'out' ? (row.canSignIn ? 'signin' : null) : 'check' };
}

/** The tools that said they are signed out, among `ids` when given. */
export function signedOutTools(rows, ids = null) {
  return (Array.isArray(rows) ? rows : []).filter((row) => row.state === 'out' && (!ids || ids.includes(row.id)));
}

/** One line for the end of the guided setup, or null when nothing needs doing. */
export function signInSummary(rows) {
  const out = signedOutTools(rows);
  if (!out.length) return null;
  const names = out.map((row) => row.name);
  return { id: 'signin', kind: 'needs', text: `${names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`} ${names.length === 1 ? 'is' : 'are'} signed out`, to: ['welcome', 'tools'], where: 'Sign in' };
}
