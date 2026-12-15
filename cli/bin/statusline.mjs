#!/usr/bin/env node
// The light entry Claude Code's `statusLine` runs (`cairn statusline --print-config` prints it): it
// loads only the status line code, not the whole CLI, so the line stays fast.
import { runStatusline } from '../commands/statusline.mjs';

try {
  process.exitCode = await runStatusline(process.argv.slice(2));
} catch {
  process.stdout.write('cairn\n');
  process.exitCode = 0;
}
