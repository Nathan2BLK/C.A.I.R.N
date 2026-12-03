import {
  existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync,
} from 'node:fs';
import {
  basename, dirname, extname, isAbsolute, join, relative, resolve, sep,
} from 'node:path';
import { defineBrainAdapter } from '../../core/brain-adapter.mjs';
import { parseNote, serializeNote } from '../../core/brain/frontmatter.mjs';
import { listNotes } from '../../core/brain/vault.mjs';

function noteTitle(path, body) {
  const heading = String(body).match(/^#\s+(.+)$/m);
  return heading?.[1]?.trim() ?? basename(path, extname(path));
}

function importPath(root, note) {
  const requested = String(note.path ?? `${note.title ?? 'Imported note'}.md`)
    .replaceAll('\\', '/')
    .replace(/^\/+/, '');
  if (requested.split('/').some((part) => part === '..' || part === '')) {
    throw new Error(`Unsafe import path: ${requested}`);
  }
  return join(root, ...requested.split('/'));
}

function inside(root, destination) {
  const fromRoot = relative(root, destination);
  return fromRoot !== '' && fromRoot !== '..'
    && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot);
}

export function prepareSafeDirectory(root, relativeDirectory = '') {
  mkdirSync(root, { recursive: true });
  const realRoot = realpathSync.native(root);
  let current = resolve(root);
  const parts = String(relativeDirectory).replaceAll('\\', '/').split('/').filter(Boolean);
  for (const part of parts) {
    if (part === '.' || part === '..') throw new Error(`Unsafe write directory: ${relativeDirectory}`);
    current = join(current, part);
    mkdirSync(current, { recursive: true });
    const realCurrent = realpathSync.native(current);
    if (!inside(realRoot, realCurrent)) {
      throw new Error(`Refusing to write outside target root: ${current}`);
    }
  }
  return parts.length ? realpathSync.native(current) : realRoot;
}

export const cairnAdapter = defineBrainAdapter({
  read(dir) {
    return [...listNotes(dir)].map((file) => {
      const parsed = parseNote(readFileSync(file, 'utf8'));
      return {
        path: relative(dir, file).replaceAll('\\', '/'),
        title: noteTitle(file, parsed.body),
        props: parsed.props,
        body: parsed.body,
      };
    });
  },

  write(notes, dir) {
    const written = [];
    const skipped = [];
    for (const note of notes) {
      const file = importPath(dir, note);
      if (existsSync(file)) {
        skipped.push({ path: relative(dir, file).replaceAll('\\', '/'), reason: 'exists' });
        continue;
      }
      prepareSafeDirectory(dir, relative(dir, dirname(file)).replaceAll('\\', '/'));
      writeFileSync(file, serializeNote(note.props, note.body), { flag: 'wx' });
      written.push(relative(dir, file).replaceAll('\\', '/'));
    }
    return { written, skipped };
  },
});

export const read = cairnAdapter.read;
export const write = cairnAdapter.write;
