// The one place that reads a note's privacy and classification labels. Every gate (MCP, digest, handoff,
// export, share, the session hook, the hub, foreign brains, the search index) asks here, so a label means
// the same thing everywhere. Reading fails closed:
//   - case, spacing and quotes are ignored (`privacy: Red`, `privacy: " red "`);
//   - a trailing YAML comment is dropped (`privacy: red # private`);
//   - a list counts as its strictest item (`privacy: [green, red]`);
//   - a value Cairn does not know counts as the strictest level (red, restricted);
//   - an absent or empty label is `null`: callers keep their own default for an unlabeled note.
// The front matter parser keeps the strictest value when a label key is written twice (frontmatter.mjs).

export const PRIVACY_LEVELS = Object.freeze(['green', 'orange', 'red']);
export const CLASSIFICATION_LEVELS = Object.freeze(['public', 'internal', 'confidential', 'restricted']);
// Keys whose duplicates keep the strictest value instead of the last one.
export const LABEL_KEYS = Object.freeze({ privacy: PRIVACY_LEVELS, classification: CLASSIFICATION_LEVELS });

const STRIP_QUOTES = /^(["'])(.*)\1$/s;

/** One raw label value as Cairn reads it: folded, trimmed, unquoted, comment dropped; '' when empty. */
export function foldLabel(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'object') return '\u0000object';
  let text = String(value).normalize('NFKC').replace(/\p{Cf}/gu, '').trim();
  // A YAML comment starts at a `#` after a space (or at the very start of the value).
  const hash = text.search(/(^|\s)#/);
  if (hash >= 0) text = text.slice(0, hash).trim();
  for (let quoted = STRIP_QUOTES.exec(text); quoted; quoted = STRIP_QUOTES.exec(text)) text = quoted[2].trim();
  return text.replace(/\s+/g, ' ').toLowerCase();
}

/**
 * A label read against its ordered `levels` (least to most strict):
 *   { value: a level or null when absent, known: false when a value was there but not understood }.
 * An unknown value, an object, or a list holding one, reads as the strictest level.
 */
export function readLabel(levels, raw) {
  const items = (Array.isArray(raw) ? raw.flat(Infinity) : [raw]).map(foldLabel).filter((item) => item !== '');
  if (!items.length) return { value: null, known: true };
  let rank = -1;
  let known = true;
  for (const item of items) {
    const index = levels.indexOf(item);
    if (index < 0) known = false;
    rank = Math.max(rank, index < 0 ? levels.length - 1 : index);
  }
  return { value: levels[rank], known };
}

/** The strictest of several values on the same scale (unknown values count as the strictest). */
export function strictest(levels, ...values) {
  return readLabel(levels, values.flat()).value;
}

/** 'green' | 'orange' | 'red' | null (unlabeled). Anything not understood is 'red'. */
export function privacyOf(props) {
  return readLabel(PRIVACY_LEVELS, props?.privacy).value;
}

/** 'public' | 'internal' | 'confidential' | 'restricted' | null (unlabeled). Anything not understood is 'restricted'. */
export function classificationOf(props) {
  return readLabel(CLASSIFICATION_LEVELS, props?.classification).value;
}

/** True when the note must never reach an agent, an export or a share. */
export function isRed(props) {
  return privacyOf(props) === 'red';
}
