import { createHash } from 'node:crypto';

function escape(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function blockHash(content) {
  return createHash('sha256').update(content).digest('hex');
}

export function renderMarkedBlock(name, content, style = 'html') {
  if (style === 'hash') {
    return `# cairn:begin ${name}\n${content.replace(/\n$/, '')}\n# cairn:end ${name}`;
  }
  return `<!-- cairn:begin ${name} -->\n${content.replace(/\n$/, '')}\n<!-- cairn:end ${name} -->`;
}

export function replaceMarkedBlock(original, name, content, style = 'html') {
  const safeName = escape(name);
  const begin = style === 'hash' ? `# cairn:begin ${name}` : `<!-- cairn:begin ${name} -->`;
  const end = style === 'hash' ? `# cairn:end ${name}` : `<!-- cairn:end ${name} -->`;
  const beginCount = original.split(begin).length - 1;
  const endCount = original.split(end).length - 1;
  if (beginCount !== endCount || beginCount > 1) throw new Error(`Malformed or duplicate Cairn block: ${name}`);
  const pattern = style === 'hash'
    ? new RegExp(`# cairn:begin ${safeName}(?:\\r?\\n|.)*?# cairn:end ${safeName}`, 'm')
    : new RegExp(`<!-- cairn:begin ${safeName} -->(?:\\r?\\n|.)*?<!-- cairn:end ${safeName} -->`, 'm');
  const block = renderMarkedBlock(name, content, style);
  if (pattern.test(original)) return original.replace(pattern, block);
  return `${original}${original && !original.endsWith('\n') ? '\n' : ''}${block}\n`;
}

export function markedBlocksIntact(path, installed) {
  // The caller reads files so block validation remains byte-oriented and adapter-neutral.
  return installed.every(({ name, hash, style = 'html' }) => {
    const pattern = style === 'hash'
      ? new RegExp(`# cairn:begin ${escape(name)}\\r?\\n([\\s\\S]*?)# cairn:end ${escape(name)}`)
      : new RegExp(`<!-- cairn:begin ${escape(name)} -->([\\s\\S]*?)<!-- cairn:end ${escape(name)} -->`);
    const match = path.match(pattern);
    return match && blockHash(match[1].replace(/^\r?\n|\r?\n$/g, '')) === hash;
  });
}

export function findMarkedBlocks(text) {
  const blocks = [];
  const pattern = /(<!-- cairn:begin ([^ ]+?) -->|# cairn:begin ([^ \r\n]+))([\s\S]*?)(<!-- cairn:end \2 -->|# cairn:end \3)/g;
  for (const match of text.matchAll(pattern)) {
    blocks.push({ name: match[2] ?? match[3], content: match[4].replace(/^\r?\n|\r?\n$/g, '') });
  }
  return blocks;
}

/**
 * Removes the marked block `name` (and the line break that ends it) from `text`, leaving every other
 * byte as it is. Returns { text, found, intact }: `intact` is false when the block's content no
 * longer hashes to `hash` (edited after install); the block is removed either way, the caller decides.
 */
export function removeMarkedBlock(text, name, { style = 'html', hash } = {}) {
  const pattern = style === 'hash'
    ? new RegExp(`# cairn:begin ${escape(name)}\\r?\\n([\\s\\S]*?)# cairn:end ${escape(name)}(\\r?\\n)?`)
    : new RegExp(`<!-- cairn:begin ${escape(name)} -->([\\s\\S]*?)<!-- cairn:end ${escape(name)} -->(\\r?\\n)?`);
  const match = text.match(pattern);
  if (!match) return { text, found: false, intact: false };
  const intact = hash === undefined || blockHash(match[1].replace(/^\r?\n|\r?\n$/g, '')) === hash;
  return { text: text.slice(0, match.index) + text.slice(match.index + match[0].length), found: true, intact };
}
