import { watch } from 'node:fs';

import { SKIPPED_DIRECTORIES } from './vault.mjs';

// Recursive watching is native (one OS handle) on Windows and macOS. Elsewhere Node emulates it by walking
// the tree, so long-lived processes there keep the stat scan instead.
const NATIVE_RECURSIVE = new Set(['win32', 'darwin']);

/**
 * Track which vault paths changed since the last drain, so a long-lived process (MCP server, hub) can refresh
 * the search index for those paths only instead of stat-scanning the whole vault before every search.
 * The tracker never decides freshness alone: until its first drain, after an error, or after an event without
 * a file name, drain() asks for a full scan.
 */
export function watchVaultChanges(vault, { platform = process.platform } = {}) {
  if (!NATIVE_RECURSIVE.has(platform)) {
    return { active: false, reason: `recursive file watching is not native on ${platform}; searches stat-scan the vault` };
  }
  const pending = { full: true, paths: new Set(), dirs: new Set() };
  const tracker = {
    active: true,
    healthy: true,
    reason: null,
    generation: null,
    drain() {
      const drained = {
        full: pending.full || !tracker.healthy,
        paths: [...pending.paths],
        dirs: [...pending.dirs],
      };
      pending.full = false;
      pending.paths.clear();
      pending.dirs.clear();
      return drained;
    },
    invalidate() {
      pending.full = true;
      tracker.generation = null;
    },
    close() {
      try {
        watcher?.close();
      } catch {
        // Closing an already failed watcher is harmless.
      }
    },
  };
  let watcher;
  try {
    watcher = watch(vault, { recursive: true, persistent: false }, (event, filename) => {
      if (!filename) {
        pending.full = true;
        return;
      }
      const path = String(filename).replaceAll('\\', '/');
      const parts = path.split('/');
      if (parts.some((part) => SKIPPED_DIRECTORIES.has(part))) return;
      if (path.endsWith('.md')) pending.paths.add(path);
      // A renamed, created or deleted folder reports only its own name: rescan that subtree.
      else if (event === 'rename') pending.dirs.add(path);
    });
  } catch (error) {
    return { active: false, reason: `file watching unavailable: ${error.message}` };
  }
  watcher.on('error', (error) => {
    tracker.healthy = false;
    tracker.reason = `file watching stopped: ${error.message}`;
    pending.full = true;
    tracker.close();
  });
  return tracker;
}
