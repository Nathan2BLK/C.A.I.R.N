// "Copy diagnostics": what a person can paste in an issue when a screen fails. It names the Cairn version,
// the OS, the screen and the failing request, and leaves out what is theirs: paths are folded to "~", quoted
// text (note titles, search words) to "…", and the address keeps the screen but drops its query.
import { platformOf, osName } from './platform.mjs';

let version = null;
/** The hub version from GET /api/overview (app.mjs sets it once known). */
export function setDiagnosticsVersion(value) { if (typeof value === 'string' && value) version = value; }

/** The hub version known so far, or null. */
export const diagnosticsVersion = () => version;

/** Fold home folders and quoted text so nothing personal leaves the computer. */
export function scrub(text) {
  return String(text ?? '')
    .replace(/[A-Za-z]:\\(?:Users|Documents and Settings)\\[^\\\s"'`)]+/gi, '~')
    .replace(/\/(?:home|Users)\/[^/\s"'`)]+/g, '~')
    .replace(/\/root(?=[/\s"'`)]|$)/g, '~')
    .replace(/"[^"\n]{1,200}"|“[^”\n]{1,200}”|‘[^’\n]{1,200}’|`[^`\n]{1,200}`/g, '"…"')
    .slice(0, 400);
}

// The first frames of a render crash, as hub-relative module names ("lib/model.mjs:240"): enough to find the bug.
function frames(stack) {
  return [...String(stack || '').matchAll(/\/((?:lib|components|screens|vendor)\/[\w.-]+\.mjs|app\.mjs):(\d+)/g)]
    .slice(0, 3).map((m) => `${m[1]}:${m[2]}`);
}

/**
 * Plain text for the clipboard. `error` is an ApiError (status, code, resource) or a render error;
 * `where` is the screen ("#/usage"), `kind` says whether a request failed or a view crashed.
 */
export function diagnosticsText({ error, where = typeof location !== 'undefined' ? location.hash : '', kind = 'request', nav, at = new Date() } = {}) {
  const route = String(where || '#/').split('?')[0] || '#/';
  const lines = [
    'Cairn hub diagnostics',
    `Version: ${version || 'unknown'}`,
    `OS: ${osName(platformOf(nav))}`,
    `Screen: ${scrub(route)}`,
    `When: ${at.toISOString()}`,
  ];
  if (kind === 'crash') lines.push('What: a view could not be drawn (display error)');
  if (error && error.resource) lines.push(`Request: ${scrub(String(error.resource).split('?')[0])}`);
  if (error && error.status !== undefined && error.status !== null) lines.push(`Status: ${error.status === 0 ? 'no answer (0)' : error.status}`);
  if (error && error.code) lines.push(`Code: ${scrub(error.code)}`);
  if (error) lines.push(`Message: ${scrub(error.message || String(error))}`);
  const at3 = frames(error && error.stack);
  if (kind === 'crash' && at3.length) lines.push(`At: ${at3.join(', ')}`);
  return lines.join('\n');
}
