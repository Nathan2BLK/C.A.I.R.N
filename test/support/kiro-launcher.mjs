import { launchedEntry } from '../../adapters/cairn-launcher.mjs';
import { kiroMcpLauncher } from '../../adapters/kiro/index.mjs';

// The Kiro MCP entry an install renders on this platform: `cairn` elsewhere, Node and the CLI file on
// Windows (Kiro starts MCP servers without a shell). Tests compare against this, so they pass on both.
export function kiroCairnEntry(entry) {
  return launchedEntry(entry, kiroMcpLauncher());
}

// Tests of a bare `cairn` entry (PATH checks) set it explicitly, whatever this platform renders.
export function bareKiroEntry(entry) {
  if (entry.command === 'cairn') return entry;
  const at = entry.args.indexOf('mcp');
  return { ...entry, command: 'cairn', args: at === -1 ? entry.args : entry.args.slice(at) };
}
