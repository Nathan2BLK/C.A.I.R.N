// Token-overlap similarity used by the duplicates check. Deterministic and model-free.
export const DUPLICATE_THRESHOLD = 0.6;
export const MIN_PARAGRAPH_TOKENS = 12;

export function tokens(text) {
  return new Set((String(text).toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((token) => token.length > 1));
}

export function jaccard(left, right) {
  if (left.size === 0 && right.size === 0) return 0;
  const [small, large] = left.size <= right.size ? [left, right] : [right, left];
  let shared = 0;
  for (const token of small) if (large.has(token)) shared += 1;
  return shared / (left.size + right.size - shared);
}

// A size ratio below the threshold makes the threshold unreachable; skip those pairs cheaply.
export function reachable(left, right, threshold = DUPLICATE_THRESHOLD) {
  const [small, large] = left.size <= right.size ? [left.size, right.size] : [right.size, left.size];
  return large > 0 && small / large >= threshold;
}

// Paragraphs separated by blank lines; headings and short lines are not compared.
export function paragraphs(text, min = MIN_PARAGRAPH_TOKENS) {
  return String(text).replace(/\r\n/g, '\n').split(/\n\s*\n/)
    .map((paragraph, index) => ({ index, tokens: tokens(paragraph) }))
    .filter((paragraph) => paragraph.tokens.size >= min);
}

export const round = (value) => Math.round(value * 100) / 100;
