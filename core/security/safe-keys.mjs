// Keys that must never come from a request or a file into a plain object: as a property name they reach
// Object.prototype (`obj.__proto__.x = 1`) or shadow what every object inherits. The one list, used by every
// JSON merge in the hub (settings, team models, maintenance).

export const UNSAFE_KEYS = Object.freeze(['__proto__', 'constructor', 'prototype']);
const UNSAFE = new Set(UNSAFE_KEYS);

export const unsafeKey = (key) => UNSAFE.has(String(key));

/** Throws `fail(message)` (or an Error) when `value`, or any object nested in it, has an unsafe key. */
export function assertSafeKeys(value, label = 'value', { fail = (message) => { throw new Error(message); }, depth = 8 } = {}) {
  if (value === null || typeof value !== 'object' || depth < 0) return;
  for (const key of Object.keys(value)) {
    if (unsafeKey(key)) fail(`${label}: "${key}" is not an allowed name`);
    assertSafeKeys(value[key], `${label}.${key}`, { fail, depth: depth - 1 });
  }
}

/** Own property lookup: `table[name]` only when `name` is the table's own, safe key. */
export const ownValue = (table, name) => (typeof name === 'string' && !unsafeKey(name) && table && Object.hasOwn(table, name) ? table[name] : undefined);
