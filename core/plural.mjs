// Count + noun with a real plural ("1 note", "4 notes"), so no "note(s)" reaches people.
export const plural = (n, one, many = `${one}s`) => `${n} ${Number(n) === 1 ? one : many}`;
