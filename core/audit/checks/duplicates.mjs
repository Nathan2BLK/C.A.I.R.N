import { finding, ran } from '../finding.mjs';
import { itemKey } from '../inventory.mjs';
import { DUPLICATE_THRESHOLD, jaccard, paragraphs, reachable, round, tokens } from '../similarity.mjs';

const MAX_PARAGRAPH_PAIRS = 5;

// Paragraphs of `left` whose best match in `right` reaches the threshold.
function repeatedParagraphs(left, right, threshold) {
  const pairs = [];
  for (const a of left) {
    let best = null;
    for (const b of right) {
      if (!reachable(a.tokens, b.tokens, threshold)) continue;
      const score = jaccard(a.tokens, b.tokens);
      if (score >= threshold && (!best || score > best.jaccard)) best = { a: a.index, b: b.index, jaccard: round(score) };
    }
    if (best) pairs.push(best);
  }
  return pairs;
}

/**
 * Near-duplicate agents and skills across the selected packs (token-overlap Jaccard):
 * same name in two packs, similar descriptions, and repeated paragraphs in their bodies.
 */
export function auditDuplicates({ items, threshold = DUPLICATE_THRESHOLD }) {
  const prepared = items.map((item) => ({
    item, key: itemKey(item), description: tokens(item.description), paragraphs: paragraphs(item.body),
  }));
  const findings = [];
  const byName = new Map();
  for (const entry of prepared) {
    const name = `${entry.item.kind}:${entry.item.name}`;
    byName.set(name, [...(byName.get(name) ?? []), entry]);
  }
  for (const [name, entries] of byName) {
    if (entries.length < 2) continue;
    const packs = entries.map(({ item }) => item.pack);
    const winner = entries.find(({ item }) => item.installed)?.item.pack ?? null;
    findings.push(finding('duplicates', 'duplicate-name', 'info', name,
      `${name} is defined in ${packs.length} packs (${packs.join(', ')}); only the ${winner} copy is installed.`,
      { kind: entries[0].item.kind, name: entries[0].item.name, packs, installed: winner,
        bodyJaccard: round(jaccard(tokens(entries[0].item.body), tokens(entries[1].item.body))) }));
  }
  let pairs = 0;
  for (let i = 0; i < prepared.length; i += 1) {
    for (let j = i + 1; j < prepared.length; j += 1) {
      const [left, right] = [prepared[i], prepared[j]];
      if (left.item.kind === right.item.kind && left.item.name === right.item.name) continue;
      pairs += 1;
      const subject = `${left.key}|${right.key}`;
      const evidence = { a: left.key, b: right.key };
      if (reachable(left.description, right.description, threshold)) {
        const score = jaccard(left.description, right.description);
        if (score >= threshold) {
          findings.push(finding('duplicates', 'similar-description', 'info', subject,
            `${left.key} and ${right.key} have near-identical descriptions (Jaccard ${round(score)}).`,
            { ...evidence, jaccard: round(score) }));
        }
      }
      const repeated = repeatedParagraphs(left.paragraphs, right.paragraphs, threshold);
      if (repeated.length > 0) {
        findings.push(finding('duplicates', 'repeated-paragraphs', 'info', subject,
          `${repeated.length} paragraph(s) of ${left.key} repeat in ${right.key} (Jaccard >= ${threshold}).`,
          { ...evidence, count: repeated.length, paragraphs: repeated.slice(0, MAX_PARAGRAPH_PAIRS),
            paragraphsOmitted: Math.max(0, repeated.length - MAX_PARAGRAPH_PAIRS) }));
      }
    }
  }
  return ran('duplicates', findings, { items: items.length, pairsCompared: pairs, threshold });
}
