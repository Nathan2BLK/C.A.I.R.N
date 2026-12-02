import { readdirSync } from 'node:fs';
import { join } from 'node:path';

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
