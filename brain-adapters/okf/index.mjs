import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative } from 'node:path';
import { defineBrainAdapter } from '../../core/brain-adapter.mjs';
import { yamlScalar } from '../../core/brain/frontmatter.mjs';
import { parseJson } from '../../core/fs/json.mjs';

function inlineValue(value) {
  const text = String(value).trim();
  if (text.startsWith('"')) {
    try { return parseJson(text); } catch { return text.slice(1, -1); }
  }
  if (text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1).replaceAll("''", "'");
  if (text.startsWith('[') && text.endsWith(']')) {
    return splitInline(text.slice(1, -1)).map(inlineValue);
  }
  if (text.startsWith('{') && text.endsWith('}')) {
    return Object.fromEntries(splitInline(text.slice(1, -1)).map((part) => {
      const separator = part.indexOf(':');
      return separator < 0 ? [part.trim(), ''] : [part.slice(0, separator).trim(), inlineValue(part.slice(separator + 1))];
    }));
  }
  if (/^(true|false)$/i.test(text)) return text.toLowerCase() === 'true';
  if (/^(null|~)$/i.test(text)) return null;
  return text;
}

function splitInline(text) {
  const values = [];
  let value = '';
  let quote = null;
  let depth = 0;
  for (const character of text) {
    if (quote) {
      value += character;
      if (character === quote) quote = null;
    } else if (character === '"' || character === "'") {
      quote = character;
      value += character;
    } else if (character === '[' || character === '{') {
      depth += 1;
      value += character;
    } else if (character === ']' || character === '}') {
      depth -= 1;
      value += character;
    } else if (character === ',' && depth === 0) {
      if (value.trim()) values.push(value.trim());
      value = '';
    } else value += character;
  }
  if (value.trim()) values.push(value.trim());
  return values;
}

function parseBlock(lines, start, indentation) {
  const array = lines[start]?.trimStart().startsWith('- ') ?? false;
  const value = array ? [] : {};
  let index = start;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim() || line.trimStart().startsWith('#')) {
      index += 1;
      continue;
    }
    const currentIndent = line.length - line.trimStart().length;
    if (currentIndent < indentation) break;
    if (currentIndent > indentation) throw new Error('Invalid YAML indentation');
    const text = line.trim();
    if (array) {
      if (!text.startsWith('-')) break;
      const rest = text.slice(1).trim();
      if (!rest) {
        const child = parseBlock(lines, index + 1, indentation + 2);
        value.push(child.value);
        index = child.end;
      } else if (rest.includes(':')) {
        const separator = rest.indexOf(':');
        const object = {};
        const key = rest.slice(0, separator).trim();
        object[key] = rest.slice(separator + 1).trim() ? inlineValue(rest.slice(separator + 1)) : null;
        index += 1;
        if (index < lines.length && lines[index].search(/\S/) > indentation) {
          const child = parseBlock(lines, index, indentation + 2);
          Object.assign(object, child.value);
          index = child.end;
        }
        value.push(object);
      } else {
        value.push(inlineValue(rest));
        index += 1;
      }
    } else {
      const separator = text.indexOf(':');
      if (separator < 1) throw new Error(`Invalid YAML line: ${text}`);
      const key = text.slice(0, separator).trim();
      const rest = text.slice(separator + 1).trim();
      if (rest) {
        value[key] = inlineValue(rest);
        index += 1;
      } else if (index + 1 < lines.length && lines[index + 1].search(/\S/) > indentation) {
        const child = parseBlock(lines, index + 1, indentation + 2);
        value[key] = child.value;
        index = child.end;
      } else {
        value[key] = [];
        index += 1;
      }
    }
  }
  return { value, end: index };
}

function parseDocument(text) {
  const normalized = String(text).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const match = normalized.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (!match) throw new Error('OKF document is missing YAML frontmatter');
  const { value } = parseBlock(match[1].split('\n'), 0, 0);
  return { props: value, body: normalized.slice(match[0].length) };
}

function emitYaml(value, indentation = 0) {
  const prefix = ' '.repeat(indentation);
  const lines = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const entries = Object.entries(item).filter(([, entry]) => entry !== undefined && entry !== null);
        if (entries.length === 0) {
          lines.push(`${prefix}- {}`);
          continue;
        }
        const [firstKey, firstValue] = entries[0];
        if (firstValue && typeof firstValue === 'object') {
          lines.push(`${prefix}- ${firstKey}:`);
          lines.push(...emitYaml(firstValue, indentation + 4));
        } else lines.push(`${prefix}- ${firstKey}: ${yamlScalar(firstValue)}`);
        for (const [key, entry] of entries.slice(1)) {
          if (entry && typeof entry === 'object') {
            lines.push(`${prefix}  ${key}:`);
            lines.push(...emitYaml(entry, indentation + 4));
          } else lines.push(`${prefix}  ${key}: ${yamlScalar(entry)}`);
        }
      } else lines.push(`${prefix}- ${yamlScalar(item)}`);
    }
    return lines;
  }
  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined || entry === null) continue;
    if (entry && typeof entry === 'object') {
      lines.push(`${prefix}${key}:`);
      lines.push(...emitYaml(entry, indentation + 2));
    } else lines.push(`${prefix}${key}: ${yamlScalar(entry)}`);
  }
  return lines;
}

function serializeDocument(props, body) {
  return `---\n${emitYaml(props).join('\n')}\n---\n${String(body).replace(/^\n+/, '')}`;
}

function documents(dir) {
  const files = [];
  function walk(current) {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const file = join(current, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile() && entry.name.endsWith('.md') && !['index.md', 'log.md'].includes(entry.name)) files.push(file);
    }
  }
  walk(dir);
  return files;
}

function typeLabel(type) {
  return String(type ?? 'Reference').replace(/(^|[-_ ])(\w)/g, (_, gap, letter) => `${gap ? ' ' : ''}${letter.toUpperCase()}`);
}

function sourceList(values) {
  return (Array.isArray(values) ? values : values ? [values] : []).map((source, index) => {
    const resource = typeof source === 'object' ? source.resource ?? source : source;
    return {
      id: typeof source === 'object' && source.id ? source.id : `source-${index + 1}`,
      resource,
      ...(typeof source === 'object' && source.title ? { title: source.title } : {}),
    };
  });
}

function statusToOkf(status) {
  if (status === 'superseded') return 'deprecated';
  if (status === 'draft') return 'draft';
  return 'stable';
}

function fromCairn(note) {
  const { props, body } = note;
  const mapped = {
    type: typeLabel(props.type),
    title: note.title,
    description: props.summary,
    tags: Array.isArray(props.topics) ? props.topics : Array.isArray(props.tags) ? props.tags : undefined,
    sources: sourceList(props.sources),
    id: props.id,
    status: statusToOkf(props.status ?? 'active'),
    owner: props.owner,
    origin: props.origin,
    classification: props.classification,
    confidence: props.confidence,
  };
  if (props.verified) {
    const at = /^\d{4}-\d{2}-\d{2}$/.test(props.verified) ? `${props.verified}T00:00:00Z` : props.verified;
    mapped.verified = [{ by: `human:${props.owner ?? 'unknown'}`, at }];
  }
  if (props.status === 'stale') mapped.stale_after = props.stale_after ?? props.verified ?? '1970-01-01T00:00:00Z';
  for (const [key, value] of Object.entries(props)) {
    if (!(key in mapped) && !['summary', 'privacy', 'visibility', 'topics', 'sources', 'status', 'type'].includes(key)) {
      mapped[key] = value;
    }
  }
  return { ...note, props: Object.fromEntries(Object.entries(mapped).filter(([, value]) =>
    value !== undefined && !(Array.isArray(value) && value.length === 0))) };
}

function toCairn(note) {
  const props = { ...note.props };
  const verified = Array.isArray(props.verified) ? props.verified[0]?.at : props.verified;
  const sources = (Array.isArray(props.sources) ? props.sources : []).map((source) =>
    typeof source === 'object' ? source.resource : source).filter(Boolean);
  return {
    path: note.path,
    title: props.title ?? basename(note.path, extname(note.path)),
    body: note.body,
    props: {
      ...props,
      type: typeof props.cairn_type === 'string' ? props.cairn_type : 'source',
      summary: props.description ?? `Imported OKF knowledge: ${props.title ?? basename(note.path, '.md')}`,
      sources,
      verified,
      status: props.status === 'deprecated'
        ? 'superseded'
        : props.stale_after
          ? 'stale'
          : props.status === 'draft'
            ? 'draft'
            : 'active',
    },
  };
}

function slug(text) {
  return String(text).normalize('NFKD').replace(/[^\w\s-]/g, '').trim().toLowerCase().replace(/[\s_]+/g, '-');
}

export const okfAdapter = defineBrainAdapter({
  read(dir) {
    return documents(dir).map((file) => {
      const parsed = parseDocument(readFileSync(file, 'utf8'));
      return toCairn({ path: relative(dir, file).replaceAll('\\', '/'), ...parsed });
    });
  },

  write(notes, dir) {
    const written = [];
    for (const note of notes) {
      const mapped = fromCairn(note);
      const fileName = `${slug(mapped.props.id ?? mapped.title ?? 'note') || 'note'}.md`;
      const category = slug(mapped.props.type ?? 'reference');
      const file = join(dir, category, fileName);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, serializeDocument(mapped.props, mapped.body));
      written.push(relative(dir, file).replaceAll('\\', '/'));
    }
    mkdirSync(dir, { recursive: true });
    const links = written.map((path) => {
      const title = notes[written.indexOf(path)]?.title ?? basename(path, '.md');
      return `- [${title}](${path.replaceAll(' ', '%20')})`;
    });
    writeFileSync(join(dir, 'index.md'), `---\nokf_version: "0.2"\n---\n# Knowledge bundle\n\n${links.join('\n')}\n`);
    return { written, skipped: [] };
  },
});

export const read = okfAdapter.read;
export const write = okfAdapter.write;
export const mapFromCairn = fromCairn;
export const mapToCairn = toCairn;
