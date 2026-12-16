import { sha256 } from './state.mjs';

// Which MCP server entries in a tool's config are Cairn's own (core/install/install.mjs, uninstall.mjs).
//
// A tool's MCP file (~/.copilot/mcp-config.json, ~/.kiro/settings/mcp.json) also holds the user's own
// servers. A pack's managed server never replaces or deletes one of them: Cairn writes a name only when it
// is free, already holds the same launch, or the install manifest records Cairn wrote it there with the
// launch still found in the file. Only the launch (type, command, args, url) is compared: a tool adds its
// own fields (Kiro's `disabled`, `autoApprove`) and that does not make the entry the user's.

const LAUNCH_KEYS = Object.freeze(['type', 'command', 'args', 'url']);

/** A stable hash of the fields that say what an MCP entry starts. */
export function mcpLaunchHash(value) {
  const launch = Object.fromEntries(LAUNCH_KEYS.filter((key) => value?.[key] !== undefined).map((key) => [key, value[key]]));
  return sha256(Buffer.from(JSON.stringify(launch)));
}

// An entry that starts a Cairn CLI: the bare `cairn` a hand setup wrote, or a launcher's cli/bin/cairn.mjs.
export function isCairnLaunch(value) {
  if (!value || typeof value !== 'object') return false;
  if (/^cairn(\.(cmd|exe))?$/i.test(String(value.command ?? '').split(/[\\/]/).at(-1))) return true;
  return Array.isArray(value.args) && value.args.some((arg) => /(^|[\\/])cli[\\/]bin[\\/]cairn\.mjs$/.test(String(arg)));
}

/**
 * True when Cairn may (re)write `next` under `name`: the name is free, holds the same launch, holds an
 * entry the manifest says Cairn wrote (`recorded`: the prior manifest entry for this file and name), or
 * holds one Cairn CLI launch being replaced by another (a hand setup, or a moved Cairn).
 */
export function mayWriteMcpEntry(existing, next, recorded) {
  if (existing === undefined) return true;
  if (mcpLaunchHash(existing) === mcpLaunchHash(next)) return true;
  if (recorded && cairnOwns(existing, recorded)) return true;
  return isCairnLaunch(existing) && isCairnLaunch(next);
}

/** True when the entry in the file is still the one Cairn recorded (an older manifest has no launch hash: Cairn wrote it). */
export function cairnOwns(existing, recorded) {
  if (!recorded || existing === undefined) return false;
  return recorded.launchHash === undefined || recorded.launchHash === mcpLaunchHash(existing);
}
