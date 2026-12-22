// What a kept card remembers and how kept cards compare. Pure, tested in Node.
import { thingKind } from './things.mjs';

// Actions tied to the screen that drew the thing (a switch, a decision, a filter) stay there: only reading travels.
const travels = (a) => a.group !== 'do' && a.group !== 'here';

export const keptInfo = (info) => ({ ...info, kin: null, actions: (info.actions || []).filter(travels) });

/** The kinds with at least two kept cards: [{ kind, items }]. Only things of one kind compare. */
export function comparable(items) {
  const by = new Map();
  for (const i of items) { const k = thingKind(i.key); by.set(k, [...(by.get(k) || []), i]); }
  return [...by].filter(([, l]) => l.length > 1).map(([kind, list]) => ({ kind, items: list }));
}

/**
 * One row per fact any of them has: [{ label, same, cells: [{ text, list: [{ name, shared }] | null }] }].
 * A list compares entry by entry, over every entry, not over the shortened text of the card.
 */
export function compareRows(kept) {
  // What a thing is for counts too: two skills may differ by nothing else.
  const items = kept.map((i) => ({ facts: [...(i.line ? [{ label: 'What it is', value: i.line }] : []), ...(i.facts || [])] }));
  const labels = [...new Set(items.flatMap((i) => i.facts.map((f) => f.label)))];
  return labels.map((label) => {
    const facts = items.map((i) => i.facts.find((f) => f.label === label) || null);
    const lists = facts.some((f) => f && f.list) ? facts.map((f) => (f ? f.list || [String(f.value)] : [])) : null;
    if (!lists) {
      const text = facts.map((f) => (f ? String(f.value) : null));
      return { label, same: text.every((t) => t === text[0]), cells: text.map((t) => ({ text: t, list: null })) };
    }
    const shared = new Set(lists[0].filter((n) => lists.every((l) => l.includes(n))));
    return {
      label,
      same: lists.every((l) => l.length === shared.size),
      cells: lists.map((l) => ({ text: null, list: l.map((name) => ({ name, shared: shared.has(name) })) })),
    };
  });
}
