import { classificationOf, LABEL_KEYS, privacyOf, strictest } from './labels.mjs';
import { parseJson } from '../fs/json.mjs';

const RE_BLOCK_SCALAR = /^[>|][0-9+-]*$/;
const RE_KEY = /^[A-Za-z_][\w-]*$/;
// Characters a plain scalar must never carry: C0 and C1 controls (CR and LF would start a new key), the
// Unicode line and paragraph separators, and invisible format characters (zero-width, bidi overrides).
const RE_UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\p{Cf}]/u;
const RE_UNSAFE_GLOBAL = /[\u007f-\u009f\u2028\u2029\p{Cf}]/gu;

export function unquote(value) {
  const text = value.trim();
  if (/^".*"$/.test(text)) {
    try {
      return parseJson(text);
    } catch {
      return text.slice(1, -1);
    }
  }
  if (/^'.*'$/.test(text)) return text.slice(1, -1).replace(/''/g, "'");
  return text;
}

export function splitInline(value) {
  const values = [];
  let current = '';
  let quote = null;

  for (const character of value) {
    if (quote) {
      if (character === quote) quote = null;
      current += character;
    } else if (character === '"' || character === "'") {
      quote = character;
      current += character;
    } else if (character === ',') {
      if (current.trim()) values.push(unquote(current));
      current = '';
    } else {
      current += character;
    }
  }
  if (current.trim()) values.push(unquote(current));
  return values;
}

/**
 * One value written as YAML. A value that could be misread is written as a JSON string (which YAML
 * reads back the same): every control character, line or paragraph separator and invisible format
 * character is escaped, so a value can never add a key to the front matter.
 */
export function yamlScalar(value) {
  const text = String(value);
  if (RE_UNSAFE.test(text)) {
    // Escaped by UTF-16 unit, so a character outside the basic plane becomes its surrogate pair.
    const escape = (character) => Array.from({ length: character.length }, (_, index) => `\\u${character.charCodeAt(index).toString(16).padStart(4, '0')}`).join('');
    return JSON.stringify(text).replace(RE_UNSAFE_GLOBAL, escape);
  }
  if (
    text === '' ||
    /^'|'$/.test(text) ||
    /^[\s\[\]{}>|*&!%@`#,?:-]|[:#]\s|\s$|^(true|false|null|yes|no)$/i.test(text) ||
    text.includes('"') ||
    /^\[\[/.test(text)
  ) return JSON.stringify(text);
  return text;
}

export function parseNote(input) {
  const text = String(input).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const match = text.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (!match) {
    const parsed = {
      props: {},
      body: text,
      hasFm: false,
    };
    if (text.startsWith('---\n')) parsed.errors = ['UNPARSEABLE_FRONTMATTER'];
    return parsed;
  }

  const props = {};
  const errors = [];
  // Every value a label key was given: written twice, the strictest wins (labels.mjs), never the last.
  const labelValues = new Map();
  const seen = new Set();
  let listKey = null;
  for (const line of match[1].split('\n')) {
    const item = line.match(/^\s+-\s*(.*)$/);
    if (item && listKey) {
      props[listKey].push(unquote(item[1]));
      continue;
    }

    const keyValue = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!keyValue) {
      if (line.trim() && !line.trim().startsWith('#')) errors.push('UNPARSEABLE_FRONTMATTER');
      listKey = null;
      continue;
    }

    const [, key, raw] = keyValue;
    listKey = null;
    if (seen.has(key)) errors.push('DUPLICATE_KEY');
    seen.add(key);
    if (RE_BLOCK_SCALAR.test(raw.trim())) {
      props[key] = raw.trim();
      errors.push('MULTILINE_YAML');
    } else if (raw === '') {
      props[key] = [];
      listKey = key;
    } else if (/^\[.*\]$/.test(raw.trim()) && !/^\[\[/.test(raw.trim())) {
      props[key] = splitInline(raw.trim().slice(1, -1));
    } else {
      props[key] = unquote(raw);
    }
    if (Object.hasOwn(LABEL_KEYS, key)) labelValues.set(key, [...(labelValues.get(key) ?? []), props[key]]);
  }
  for (const [key, values] of labelValues) {
    if (values.length > 1) props[key] = strictest(LABEL_KEYS[key], values);
  }

  const parsed = {
    props,
    body: text.slice(match[0].length),
    hasFm: true,
  };
  if (errors.length > 0) parsed.errors = [...new Set(errors)];
  return parsed;
}

export function serializeNote(props, body, order = []) {
  const keys = [
    ...order.filter((key) => key in props),
    ...Object.keys(props).filter((key) => !order.includes(key)),
  ];
  const lines = ['---'];

  for (const key of keys) {
    if (!RE_KEY.test(key)) throw new Error(`Refused: front matter key ${JSON.stringify(key.slice(0, 40))} is not a plain name.`);
    const value = props[key];
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      if (value.length === 0) {
        lines.push(`${key}: []`);
        continue;
      }
      lines.push(`${key}:`);
      for (const item of value) lines.push(`  - ${yamlScalar(item)}`);
    } else {
      lines.push(`${key}: ${yamlScalar(value)}`);
    }
  }

  lines.push('---');
  const normalizedBody = String(body).replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/^\n+/, '');
  const text = `${lines.join('\n')}\n${normalizedBody}`;
  // Read it back: the labels on disk must be the labels given (catches any value that escaped quoting).
  const reread = parseNote(text).props;
  if (privacyOf(reread) !== privacyOf(props) || classificationOf(reread) !== classificationOf(props)) {
    throw new Error('Refused: the note would not keep its privacy or classification labels as written.');
  }
  return text;
}
