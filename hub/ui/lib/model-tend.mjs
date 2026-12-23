// Today's short list for a brain, from GET /api/brain/tend (core/brain/tend.mjs). Pure, tested in node.
const notes = (n) => `${n} ${n === 1 ? 'note' : 'notes'}`;

/** null when there is nothing to look at, else { line, rows: [{ path, title, kind, why, action, command, canCheck, more }] }. */
export function tendModel(env) {
  const d = (env && env.data) || {};
  const items = d.items || [];
  if (!items.length) return null;
  const line = d.people > 1
    ? `${notes(items.length)} for you today, of the ${d.mine} in your share. The team shares ${d.total} between ${d.people} people, and nobody gets the same one.`
    : `${notes(items.length)} to look at today, of ${d.mine}. Tomorrow brings others.`;
  return {
    line,
    rows: items.map((i) => ({
      path: i.path, title: i.title, kind: i.severity === 'warn' ? 'check' : 'info', why: i.why, action: i.action, command: i.command,
      canCheck: Boolean(i.canCheck && d.canWrite),
      more: i.others ? `and ${i.others} other ${i.others === 1 ? 'thing' : 'things'} on this note` : null,
    })),
  };
}
