const RE_BLOCK_SCALAR = /^[>|][0-9+-]*$/;

export function unquote(value) {
  const text = value.trim();
  if (/^".*"$/.test(text)) {
    try {
      return JSON.parse(text);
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

export function yamlScalar(value) {
  const text = String(value);
  if (
    text === '' ||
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
  return `${lines.join('\n')}\n${normalizedBody}`;
}
