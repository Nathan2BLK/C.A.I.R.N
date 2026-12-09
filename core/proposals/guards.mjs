import { scanText } from '../security/scan.mjs';

export const refuse = (message) => { throw new Error(`Refused: ${message}`); };

// Secret scan used by every kind. The message names the category and line, never the text.
export function assertNoSecret(text, label = 'content') {
  const found = scanText(text);
  if (found.length > 0) {
    const categories = [...new Set(found.map(({ category }) => category))].join(', ');
    refuse(`${label} looks like it contains a secret (${categories}, line ${found.map(({ line }) => line).join(', ')}). Remove it or reference where it is stored.`);
  }
}

export function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}
