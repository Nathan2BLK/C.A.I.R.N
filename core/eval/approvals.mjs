// The only voice that answers an agent's permission requests during an experiment. No person is at the
// keyboard and the answer must be IDENTICAL in every arm, so the rules come from the task, not from the arm
// or the tool:
//
//   execute  allowed only when the command is one plain command (no pipe, redirect, chaining, substitution)
//            whose words start with one of the task's `approvals.commands` prefixes;
//   edit     allowed only for files inside the session folder that Cairn's own edit guard accepts (no links,
//            no files that run code or configure a tool) AND that the oracle's scope allows;
//   read, search, think, plan, agent   allowed (reads only inside the session folder);
//   everything else (fetch, delete, move, MCP and other tools)   refused.
//
// Only "allow once" is ever chosen, never "always": nothing is written into the profile's settings. A refusal
// is an answer the agent sees; every decision is counted and listed in the result (nothing is silent).
import { isAbsolute, relative, resolve } from 'node:path';
import { redactSecrets } from '../security/secrets.mjs';
import { editRefusal } from '../security/edit-scope.mjs';
import { isInside, realPathOf } from '../security/real-path.mjs';
import { scopeViolations } from './oracle.mjs';

const SHELL_OPERATORS = /[;&|<>`$(){}\r\n]/;

/** The words of one plain command, or null when it is not one (operators, unbalanced quotes, empty). */
export function commandWords(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 2000) return null;
  const words = [];
  let current = '';
  let quote = null;
  let started = false;
  for (const char of text.trim()) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
    } else if (char === '"' || char === "'") { quote = char; started = true; }
    else if (/\s/.test(char)) {
      if (started || current) { words.push(current); current = ''; started = false; }
    } else {
      if (SHELL_OPERATORS.test(char)) return null;
      current += char;
    }
  }
  if (quote) return null;
  if (started || current) words.push(current);
  return words.length ? words : null;
}

// The folder is cut at either separator, so `C:\\Program Files\\nodejs\\node.exe` reads as `node` on every system.
const program = (word) => String(word).split(/[\\/]/).pop().replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();

/** True when `words` start with `prefix` (the program name ignores its folder and `.exe`). */
export function startsWith(words, prefix) {
  if (words.length < prefix.length) return false;
  return prefix.every((part, index) => (index === 0 ? program(words[0]) === program(part) : words[index] === part));
}

/** The option id to answer with: an "allow once" to allow; a "reject once" (or any reject) to refuse; null when the tool offered none. */
export function chooseOption(options, allow) {
  const list = Array.isArray(options) ? options : [];
  if (allow) return (list.find((option) => option.kind === 'allow_once') ?? null)?.id ?? null;
  return (list.find((option) => option.kind === 'reject_once') ?? list.find((option) => /reject|deny/.test(option.kind ?? option.id)))?.id ?? null;
}

const insideFolder = (dir, path) => typeof path === 'string' && isAbsolute(path) && Boolean(realPathOf(path)) && isInside(realPathOf(dir) ?? dir, realPathOf(path), { allowEqual: true });

/**
 * Decide one `permission.request` event.
 * @param {object} event the workspace event
 * @param {{ dir: string, task: { oracle: object, approvals: { commands: string[][] } }, locations?: string[], extra?: (event) => ({ allow: boolean, rule: string })|null }} context
 * `locations` are the paths of the matching `tool.call` event (Claude Code's request does not carry them; an ACP
 * request does). `extra` is how a profile may allow something its own arm needs (the same rule for every session of that arm).
 * @returns {{ allow: boolean, rule: string, why: string, kind: string, summary: string }}
 */
export function decide(event, { dir, task, locations: known = null, extra = null }) {
  const kind = event.kind ?? 'other';
  const summary = redactSecrets(String(event.command ?? event.agentNote ?? event.title ?? '')).text.replace(/\s+/g, ' ').slice(0, 160);
  const result = (allow, rule, why) => ({ allow, rule, why, kind, summary });
  const locations = Array.isArray(known) && known.length ? known : String(event.detail ?? '').split('\n').filter(Boolean);
  if (kind === 'execute') {
    const words = commandWords(event.command);
    if (!words) return result(false, 'command-not-plain', 'not a single plain command (or no command text)');
    const prefix = task.approvals.commands.find((candidate) => startsWith(words, candidate));
    return prefix ? result(true, `command:${prefix.join(' ')}`, 'matches the task allowlist') : result(false, 'command-not-listed', 'not in the task allowlist');
  }
  if (kind === 'edit') {
    if (!locations.length) return result(false, 'edit-no-location', 'the tool did not say which file');
    for (const path of locations) {
      const refusal = editRefusal(dir, path);
      if (refusal) return result(false, 'edit-guard', `${refusal}`);
      const rel = relative(realPathOf(dir) ?? dir, realPathOf(path) ?? resolve(path)).split(/[\\/]/).join('/');
      const [violation] = scopeViolations(task.oracle, { added: [rel], modified: [], deleted: [] });
      if (violation) return result(false, 'edit-scope', `${rel}: ${violation.why}`);
    }
    return result(true, 'edit-in-scope', 'inside the session folder and the task scope');
  }
  if (kind === 'read' || kind === 'search') {
    if (locations.length && !locations.every((path) => insideFolder(dir, path))) return result(false, 'read-outside', 'a path outside the session folder');
    return result(true, 'read-in-folder', 'read-only, inside the session folder');
  }
  if (['think', 'plan', 'agent'].includes(kind)) return result(true, `internal:${kind}`, 'no file or command');
  const granted = extra?.(event) ?? null;
  if (granted) return result(granted.allow, granted.rule, 'the profile\'s own rule for this arm');
  return result(false, `refused:${kind}`, `${kind} requests are never approved in an experiment`);
}

/** Tally of decisions for the result: counts by rule and the refused ones listed (first 20). */
export function newLedger() {
  return { granted: 0, refused: 0, byRule: {}, refusedList: [], unanswered: 0 };
}

export function record(ledger, decision) {
  if (decision.allow) ledger.granted += 1; else ledger.refused += 1;
  ledger.byRule[decision.rule] = (ledger.byRule[decision.rule] ?? 0) + 1;
  if (!decision.allow && ledger.refusedList.length < 20) ledger.refusedList.push({ kind: decision.kind, rule: decision.rule, why: decision.why, what: decision.summary });
}
