// A span of days picked on a per-day chart: what it adds up to and how it compares with the days just before.
// Pure, so the sums are tested in Node.

/** Two day indexes in any order, kept inside the chart. */
export const daySpan = (a, b, n) => {
  const at = (i) => Math.max(0, Math.min(n - 1, i));
  return { from: at(Math.min(a, b)), to: at(Math.max(a, b)) };
};

/**
 * -> { days, total, perDay, before, change }. `before` is the total of the same number of days right before, or
 * null when the chart does not reach that far back; `change` is a share (0.2 = 20% more), null without a base.
 */
export function spanStats(values, { from, to }) {
  const sum = (a, b) => values.slice(a, b + 1).reduce((s, v) => s + (Number(v) || 0), 0);
  const days = to - from + 1;
  const total = sum(from, to);
  const before = from - days >= 0 ? sum(from - days, from - 1) : null;
  return { days, total, perDay: total / days, before, change: before > 0 ? total / before - 1 : null };
}
