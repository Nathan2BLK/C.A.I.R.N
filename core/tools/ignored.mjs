// Tools the person told Cairn to leave alone (config.json `ignoredTools`), for example a tool found on this
// computer that they do not use, or one an employer's policy keeps away from Cairn. An ignored tool counts
// as not present everywhere: Setup lists it apart, no lead, no usage card, and `cairn install` renders
// nothing for it (files Cairn wrote for it earlier are taken back on the next install, with the backup).
import { readUserConfig, updateUserConfig } from '../config/user-config.mjs';
import { TOOL_IDS } from './presence.mjs';

/** The ignored tool ids, known ids only, in TOOL_IDS order. Never throws: an unreadable config ignores nothing. */
export function readIgnoredTools({ home, env } = {}) {
  let value;
  try { value = readUserConfig({ home, env }).ignoredTools; } catch { return []; }
  if (!Array.isArray(value)) return [];
  return TOOL_IDS.filter((id) => value.includes(id));
}

/** Ignore one tool (ignore true) or use it again (false). Returns the new list. */
export function setToolIgnored(tool, ignore, { home, env } = {}) {
  if (!TOOL_IDS.includes(tool)) throw new Error(`tool must be one of ${TOOL_IDS.join(', ')}`);
  let next = [];
  updateUserConfig((config) => {
    const current = Array.isArray(config.ignoredTools) ? config.ignoredTools.filter((id) => TOOL_IDS.includes(id)) : [];
    next = TOOL_IDS.filter((id) => (id === tool ? ignore : current.includes(id)));
    // Ids a newer Cairn wrote (a tool this version does not know) are kept as they were.
    const foreign = Array.isArray(config.ignoredTools) ? config.ignoredTools.filter((id) => typeof id === 'string' && !TOOL_IDS.includes(id)) : [];
    const out = { ...config };
    if (next.length || foreign.length) out.ignoredTools = [...next, ...foreign]; else delete out.ignoredTools;
    return out;
  }, { home, env });
  return next;
}

// Which tool a usage row belongs to: Claude Code and Kiro have their own record; Copilot's record holds
// the Copilot app and CLI (tool copilot) and VS Code chat (tool vscode), told apart by the row's surface.
function rowTool(row) {
  if (!row) return null;
  if (row.tool === 'copilot') return row.surface === 'vscode' ? 'vscode' : 'copilot';
  return row.tool ?? null;
}

/**
 * Usage rows without the tools the person switched off: an ignored tool shows nowhere (Home, Usage,
 * sessions, the brief), even when its record still holds rows. `ignored`: readIgnoredTools().
 */
export function withoutIgnoredRows(rows, ignored) {
  if (!Array.isArray(rows) || !ignored || !ignored.length) return rows;
  return rows.filter((row) => !ignored.includes(rowTool(row)));
}
