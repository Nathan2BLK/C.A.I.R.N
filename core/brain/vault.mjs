import { readdirSync } from 'node:fs';
import { basename, join } from 'node:path';

const SKIPPED_DIRECTORIES = new Set(['_brain', '.obsidian', '.git', 'en-us']);

export function* listNotes(vaultRoot) {
  function* walk(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const entryPath = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) yield* walk(entryPath);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        yield entryPath;
      }
    }
  }

  yield* walk(vaultRoot);
}

export function isRawLayerFile(notePath, props = {}) {
  const parts = notePath.replaceAll('\\', '/').split('/');
  const layer = parts[0]?.toLowerCase();
  if (!['tickets', 'workstreams', 'inbox'].includes(layer)) return false;
  const stem = basename(notePath, '.md');
  const parent = parts.at(-2) ?? '';
  if (layer === 'workstreams' && String(props.type ?? '') === 'workstream') {
    return !(parts.length === 3 && parent === stem);
  }
  if (layer !== 'tickets' || !['ticket', 'work-item'].includes(String(props.type ?? ''))) {
    return true;
  }

  const isTicketKey = /^[A-Z][A-Z0-9]+-\d+$/i.test(stem);
  return !(isTicketKey && (parent === stem || parent.startsWith(`${stem} -`)));
}
