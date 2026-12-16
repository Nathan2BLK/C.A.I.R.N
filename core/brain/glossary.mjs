import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { contentTerms, fold, stem } from './text.mjs';
import { parseJson } from '../fs/json.mjs';

const MAX_GROUPS = 2_000;
const MAX_TERMS_PER_GROUP = 12;

export function glossaryPath(vault) {
  return join(vault, '_brain', 'glossary.json');
}

/**
 * A brain's own synonym groups (`_brain/glossary.json`): words that mean the same thing in this brain,
 * across languages or jargon, such as ["facture", "invoice", "bill"]. A query term found in a group is
 * also searched under the other words of that group. It is plain data the owner (or an agent, through a
 * reviewed edit) curates; nothing is downloaded and no model is called.
 *
 * Returns { groups, entries, problems }; `glossaryExpansions` applies it to the terms of a question.
 * A missing file is an empty glossary; a broken one is reported in `problems`, never thrown.
 */
export function loadGlossary(vault) {
  const empty = { groups: 0, entries: [], problems: [] };
  const file = glossaryPath(vault);
  if (!existsSync(file)) return empty;
  let value;
  try {
    value = parseJson(readFileSync(file, 'utf8'));
  } catch (error) {
    return { ...empty, problems: [`glossary.json is not valid JSON (${error.message}); it is ignored`] };
  }
  if (value?.schemaVersion !== 1 || !Array.isArray(value.groups)) {
    return { ...empty, problems: ['glossary.json must be { "schemaVersion": 1, "groups": [[...], ...] }; it is ignored'] };
  }
  const entries = [];
  const problems = [];
  for (const [index, group] of value.groups.slice(0, MAX_GROUPS).entries()) {
    const terms = Array.isArray(group)
      ? [...new Set(group.filter((term) => typeof term === 'string').map((term) => fold(term).trim()).filter(Boolean))]
      : [];
    if (terms.length < 2) {
      problems.push(`glossary group ${index + 1} needs at least two words; it is ignored`);
      continue;
    }
    // Each entry of a group: the stems that must all be in the question for it to apply ("mot de passe"
    // needs "mot" and "passe"), and the words it is made of, searched when another entry applies.
    entries.push(terms.slice(0, MAX_TERMS_PER_GROUP).map((term) => {
      const words = contentTerms(term);
      return { words, stems: new Set(words.map(stem)) };
    }).filter(({ words }) => words.length));
  }
  if (value.groups.length > MAX_GROUPS) problems.push(`glossary.json has more than ${MAX_GROUPS} groups; the rest is ignored`);
  return { groups: entries.length, entries, problems };
}

/**
 * Synonyms for the terms of one question: Map(query term -> Set(words to search as well)). An entry applies
 * when all its words are in the question, whatever their plural ("factures" meets "facture").
 */
export function glossaryExpansions(glossary, terms) {
  const expansions = new Map();
  if (!glossary?.entries?.length) return expansions;
  const stems = new Map(terms.map((term) => [stem(term), term]));
  for (const group of glossary.entries) {
    for (const entry of group) {
      if (![...entry.stems].every((root) => stems.has(root))) continue;
      for (const root of entry.stems) {
        const term = stems.get(root);
        const words = expansions.get(term) ?? new Set();
        for (const other of group) if (other !== entry) for (const word of other.words) if (word !== term) words.add(word);
        expansions.set(term, words);
      }
    }
  }
  return expansions;
}
