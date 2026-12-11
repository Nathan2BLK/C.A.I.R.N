// Language-neutral text handling for retrieval: no model, no dictionary download, no dependency.
// Everything here is deterministic, so the same query always yields the same terms.

// Scripts written without spaces between words. A run of these is cut into overlapping bigrams (the JS
// scorer and the JSON index) and trigrams (the SQLite trigram table), because a word boundary cannot be
// found without a dictionary.
const NO_SPACE = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}';
const NO_SPACE_RUN = new RegExp(`[${NO_SPACE}]+`, 'gu');
const NO_SPACE_CHARACTER = new RegExp(`[${NO_SPACE}]`, 'u');
const NO_SPACE_CHARACTERS = new RegExp(`[${NO_SPACE}]`, 'gu');
const SPLIT_BY_SCRIPT = new RegExp(`[${NO_SPACE}]+|[^${NO_SPACE}]+`, 'gu');
const WORD = /[\p{L}\p{N}_-]+/gu;

// Function words carry no topic. They are dropped from a query unless nothing else is left.
const STOPWORDS = new Set([
  // English
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'can', 'do', 'does', 'for', 'from', 'has', 'have',
  'how', 'i', 'in', 'is', 'it', 'its', 'my', 'of', 'on', 'or', 'our', 'that', 'the', 'their', 'there', 'this',
  'to', 'was', 'we', 'what', 'when', 'where', 'which', 'who', 'why', 'with', 'you', 'your',
  // French (after folding: no accents, elisions already split on the apostrophe)
  'au', 'aux', 'avec', 'ce', 'ces', 'cette', 'comment', 'd', 'dans', 'de', 'des', 'du', 'elle', 'en', 'est',
  'et', 'il', 'ils', 'j', 'je', 'l', 'la', 'le', 'les', 'leur', 'leurs', 'm', 'ma', 'mes', 'mon', 'n', 'ne',
  'nos', 'notre', 'nous', 'ou', 'par', 'pas', 'pour', 'qu', 'quand', 'que', 'quel', 'quelle', 'quelles',
  'quels', 'qui', 'quoi', 's', 'sa', 'ses', 'son', 'sont', 'sur', 't', 'un', 'une', 'vos', 'votre', 'vous', 'y',
]);

/** Lower-case and strip accents, so "Réseau", "reseau" and "RESEAU" are one term. */
export function fold(value) {
  return String(value).normalize('NFKD').replace(/\p{M}+/gu, '').toLocaleLowerCase()
    .replaceAll('œ', 'oe').replaceAll('æ', 'ae').replaceAll('ß', 'ss');
}

export function hasNoSpaceScript(value) {
  return NO_SPACE_CHARACTER.test(String(value));
}

/** Runs of no-space script in a text, folded, in order of appearance. */
export function noSpaceRuns(value) {
  return fold(value).match(NO_SPACE_RUN) ?? [];
}

function grams(run, size) {
  const characters = [...run];
  if (characters.length <= size) return [run];
  const result = [];
  for (let index = 0; index + size <= characters.length; index += 1) {
    result.push(characters.slice(index, index + size).join(''));
  }
  return result;
}

export function bigrams(run) {
  return grams(run, 2);
}

export function trigrams(run) {
  return grams(run, 3);
}

/**
 * Terms of a text: folded words, and overlapping bigrams for scripts written without spaces
 * ("数据库" gives "数据" and "据库"). A word mixing scripts ("iPhone用户") is split at the script boundary.
 */
export function tokenize(value) {
  const tokens = [];
  for (const word of fold(value).match(WORD) ?? []) {
    if (!NO_SPACE_CHARACTER.test(word)) {
      tokens.push(word);
      continue;
    }
    for (const part of word.match(SPLIT_BY_SCRIPT)) {
      if (NO_SPACE_CHARACTER.test(part)) tokens.push(...bigrams(part));
      else if (/[\p{L}\p{N}]/u.test(part)) tokens.push(part);
    }
  }
  return tokens;
}

export function isStopword(token) {
  return STOPWORDS.has(token);
}

/** Query terms without function words; when the query is only function words, they are kept. */
export function contentTerms(query) {
  const terms = [...new Set(tokenize(query))];
  const content = terms.filter((term) => !STOPWORDS.has(term));
  return content.length ? content : terms;
}

/**
 * Light suffix stripping for English and French plurals and common verb endings. It only has to make two
 * forms of a word meet ("factures" and "facture", "journaux" and "journal"), not produce a real root.
 */
export function stem(token) {
  if (token.length <= 3 || NO_SPACE_CHARACTER.test(token)) return token;
  if (token.endsWith('eaux') && token.length > 5) return token.slice(0, -1);
  if (token.endsWith('aux') && token.length > 4) return `${token.slice(0, -3)}al`;
  if (token.endsWith('ies') && token.length > 4) return `${token.slice(0, -3)}y`;
  if (token.endsWith('ing') && token.length > 5) return token.slice(0, -3);
  if (token.endsWith('ed') && token.length > 4) return token.slice(0, -2);
  if (token.endsWith('es') && token.length > 4) return token.slice(0, -2);
  if (token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1);
  if (token.endsWith('e') && token.length > 4) return token.slice(0, -1);
  return token;
}

/**
 * Rough token count of a text for budgets: about four characters per token for alphabetic text, and one
 * token per character for scripts written without spaces. An estimate, named as such wherever it is shown.
 */
export function estimateTokens(value) {
  const text = String(value ?? '');
  const dense = text.match(NO_SPACE_CHARACTERS)?.length ?? 0;
  return Math.ceil((text.length - dense) / 4) + dense;
}
