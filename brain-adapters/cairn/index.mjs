import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative } from 'node:path';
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
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, serializeNote(note.props, note.body), { flag: 'wx' });
      written.push(relative(dir, file).replaceAll('\\', '/'));
    }
    return { written, skipped };
  },
});

export const read = cairnAdapter.read;
export const write = cairnAdapter.write;
