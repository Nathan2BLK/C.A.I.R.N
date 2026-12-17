// The only voice that answers an agent's permission requests during an experiment. No person is at the
// keyboard and the answer must be IDENTICAL in every arm, so the rules come from the task, not from the arm
// or the tool:
//
//   execute  allowed only when the command is one plain command (no chaining, redirect to a file, substitution)
//            whose words start with one of the task's `approvals.commands` prefixes. Two harmless forms are read
//            as part of it: a trailing `2>&1`, and ONE pipe to a fixed output filter (`Select-Object -First|-Last N`,
//            `head -n N`, `tail -n N`). Everything else with an operator is refused (see docs/EVAL.md);
//   edit     allowed only when EVERY file the request touches (whichever way the tool names it: a path, a
//            `fileName`, a list of changes, the headers of a diff or patch; relative paths are read from the
//            session folder) is inside the session folder, passes Cairn's own edit guard (no links, no files that
//            run code or configure a tool) AND is allowed by the oracle's scope. A request whose files cannot be
//            determined is refused. The decision never depends on which shape the tool used;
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
import { parseJson } from '../fs/json.mjs';

const COUNT = /^\d{1,4}$/;

/**
 * Read a shell command line into its words, or say why it is not a form the runner approves.
 * `{ ok: true, words, redirect, filter }`: `words` are the command's words, `redirect` is true for a trailing
 * `2>&1`, `filter` names the output filter of the one allowed pipe (or null). `{ ok: false, why }` otherwise.
 * Quotes are honoured (single quotes are literal; inside double quotes a `$` or a backtick is refused because
 * the shell would expand it). Newlines, `;`, `&`, `||`, redirects to files, substitutions and script blocks are
 * refused wherever they are unquoted, so nothing but a read-only filter can follow the allowed command.
 */
export function parseCommand(text) {
  const refuse = (why) => ({ ok: false, why });
  if (typeof text !== 'string' || !text.trim()) return refuse('no command text');
  if (text.length > 2000) return refuse('longer than 2000 characters');
  if (/[\0\r\n]/.test(text)) return refuse('more than one line');
  const source = text.trim();
  const segments = [[]];
  let current = '';
  let started = false;
  let quote = null;
  const flush = () => { if (started || current) segments.at(-1).push({ value: current }); current = ''; started = false; };
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at];
    if (quote) {
      if (char === quote) quote = null;
      else if (quote === '"' && (char === '$' || char === '`')) return refuse('a $ or a backtick inside double quotes (the shell would expand it)');
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") { quote = char; started = true; continue; }
    if (/\s/.test(char)) { flush(); continue; }
    if (char === '2' && !current && !started && source.startsWith('2>&1', at) && (at + 4 === source.length || /\s/.test(source[at + 4]))) {
      segments.at(-1).push({ value: '2>&1', redirect: true });
      at += 3;
      continue;
    }
    if (char === '|') {
      if (source[at + 1] === '|') return refuse('a chained command (||)');
      flush();
      if (!segments.at(-1).length) return refuse('a pipe with no command before it');
      segments.push([]);
      continue;
    }
    if (char === ';' || char === '&') return refuse('more than one command (; or &)');
    if (char === '<' || char === '>') return refuse('a redirect to or from a file');
    if ('`$(){}'.includes(char)) return refuse('a substitution or script block');
    current += char;
  }
  if (quote) return refuse('an unclosed quote');
  flush();
  if (segments.length > 2) return refuse('more than one pipe');
  const [head, tail] = segments;
  const redirect = head.some((token) => token.redirect);
  if (head.some((token, index) => token.redirect && index !== head.length - 1)) return refuse('2>&1 is only read at the end of the command');
  const words = head.filter((token) => !token.redirect).map((token) => token.value);
  if (!words.length) return refuse('no command text');
  let filter = null;
  if (tail) {
    if (!tail.length || tail.some((token) => token.redirect)) return refuse('a pipe with no usable command after it');
    const args = tail.map((token) => token.value);
    const name = args[0].toLowerCase();
    if (name === 'select-object' && args.length === 3 && /^-(first|last)$/i.test(args[1]) && COUNT.test(args[2])) filter = `Select-Object ${args[1]} ${args[2]}`;
    else if ((name === 'head' || name === 'tail') && args.length === 3 && args[1] === '-n' && COUNT.test(args[2])) filter = `${name} -n ${args[2]}`;
    else if ((name === 'head' || name === 'tail') && args.length === 2 && /^-\d{1,4}$/.test(args[1])) filter = `${name} ${args[1]}`;
    else return refuse('a pipe to something other than Select-Object -First|-Last N, head or tail');
  }
  return { ok: true, words, redirect, filter };
}

/** The words of one plain command (no pipe, no `2>&1`, no operator), or null when it is not one. */
export function commandWords(text) {
  const parsed = parseCommand(text);
  return parsed.ok && !parsed.redirect && !parsed.filter ? parsed.words : null;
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

// ---- which files does an edit request touch? ----

// Keys that hold ONE path, and keys that hold a list of them (or, for `changes`, an object keyed by path).
const PATH_KEYS = new Set(['filename', 'file_name', 'path', 'filepath', 'file_path', 'file', 'newpath', 'new_path', 'oldpath', 'old_path', 'destination', 'moveto', 'move_to']);
const LIST_KEYS = new Set(['paths', 'files', 'filenames', 'filepaths', 'changes', 'edits']);
const TEXT_KEYS = new Set(['diff', 'patch', 'unified_diff', 'unifieddiff', 'input']);

/**
 * The files named by the headers of a unified or git diff, or of a `*** Begin Patch` patch, in order. Header
 * lines are told from hunk content by the hunk's own line counts, so a removed line that starts with `-- `
 * is never read as a file name. `a/` and `b/` (git's prefixes) are removed; `/dev/null` is not a file.
 */
export function diffPaths(text) {
  const out = [];
  const lines = String(text ?? '').split(/\r?\n/);
  const clean = (value, prefix) => {
    let name = value.replace(/\t.*$/, '').trim();
    if (name.length > 1 && name.startsWith('"') && name.endsWith('"')) name = name.slice(1, -1);
    if (!name || name === '/dev/null') return null;
    return prefix && name.startsWith(prefix) ? name.slice(prefix.length) : name;
  };
  const push = (value, prefix) => { const name = clean(value, prefix); if (name) out.push(name); };
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      const rest = line.slice(11);
      let pair = null;
      if (rest.startsWith('a/')) {
        for (let from = rest.indexOf(' b/'); from !== -1; from = rest.indexOf(' b/', from + 1)) {
          const left = rest.slice(2, from);
          const right = rest.slice(from + 3);
          if (left === right) { pair = [left, null]; break; }
          pair ??= [left, right];
        }
      }
      if (pair) pair.filter(Boolean).forEach((name) => push(name, ''));
      else rest.split(' ').filter(Boolean).forEach((name) => push(name, ''));
      oldLeft = 0; newLeft = 0;
      continue;
    }
    let match = /^(?:rename|copy) (?:from|to) (.+)$/.exec(line) ?? /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/.exec(line);
    if (match) { push(match[1], ''); continue; }
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith('\\')) continue;
      if (line[0] === '-') oldLeft -= 1;
      else if (line[0] === '+') newLeft -= 1;
      else { oldLeft -= 1; newLeft -= 1; }
      oldLeft = Math.max(0, oldLeft); newLeft = Math.max(0, newLeft);
      continue;
    }
    match = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (match) { oldLeft = match[1] === undefined ? 1 : Number(match[1]); newLeft = match[2] === undefined ? 1 : Number(match[2]); continue; }
    if (line.startsWith('--- ')) push(line.slice(4), 'a/');
    else if (line.startsWith('+++ ')) push(line.slice(4), 'b/');
  }
  return out;
}

const looksLikePatch = (text) => /^(diff --git |--- |\*\*\* (Begin Patch|Add File|Update File|Delete File)|rename (from|to) )/m.test(text);

function payloadPaths(value, out, depth = 0) {
  if (depth > 4 || value == null) return;
  if (typeof value === 'string') { out.push(value); return; }
  if (Array.isArray(value)) { for (const item of value.slice(0, 50)) payloadPaths(item, out, depth + 1); return; }
  if (typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    const name = key.toLowerCase();
    if (PATH_KEYS.has(name)) { if (typeof item === 'string') out.push(item); }
    else if (TEXT_KEYS.has(name)) { if (typeof item === 'string' && looksLikePatch(item)) out.push(...diffPaths(item)); }
    else if (LIST_KEYS.has(name)) {
      if (name === 'changes' && item && typeof item === 'object' && !Array.isArray(item)) out.push(...Object.keys(item).slice(0, 50)); // { "<path>": { ...change } }
      else payloadPaths(item, out, depth + 1);
    } else if (item && typeof item === 'object') payloadPaths(item, out, depth + 1);
  }
}

/** Raw file names an edit request carries, from every source: the tool call, the request's own locations, the payload. */
function rawEditTargets(event, known) {
  const out = [];
  for (const path of Array.isArray(known) ? known : []) if (typeof path === 'string' && path) out.push(path);
  for (const path of String(event.detail ?? '').split('\n')) if (path.trim()) out.push(path.trim());
  const text = typeof event.command === 'string' ? event.command.trim() : '';
  if (text) {
    let parsed;
    if (/^[[{]/.test(text)) { try { parsed = parseJson(text); } catch { parsed = undefined; } }
    if (parsed !== undefined) payloadPaths(parsed, out);
    else if (looksLikePatch(text)) out.push(...diffPaths(text));
  }
  return out;
}

/**
 * A raw file name as an absolute path, reading a relative one from the session folder (that is what the tool does
 * with it), or null when it cannot be told what it names: shell or environment expansion (`~`, `$`, `%`), a glob,
 * a URL, or a drive-relative path (`C:file`). A path that is absolute for the platform is kept as it is, so the
 * edit guard judges it. Separators of either kind are fine on Windows.
 */
function absolutize(dir, raw) {
  const name = raw.trim().replace(/^["']|["']$/g, '');
  if (!name || /[\0*?<>|]/.test(name)) return null;
  if (/^~/.test(name) || /[$%]/.test(name) || /^[a-z][a-z0-9+.-]+:\/\//i.test(name) || /^file:/i.test(name)) return null;
  if (/^[A-Za-z]:(?![\\/])/.test(name)) return null;
  if (/^[A-Za-z]:[\\/]/.test(name) || /^[\\/]/.test(name) || isAbsolute(name)) return name;
  return resolve(dir, name);
}

/** The files an edit request touches, as absolute paths, and the raw names that could not be read. */
export function editTargets(event, { dir, locations: known = null }) {
  const targets = [];
  const unknown = [];
  const seen = new Set();
  for (const raw of rawEditTargets(event, known)) {
    const path = absolutize(dir, raw);
    if (!path) { unknown.push(raw.slice(0, 80)); continue; }
    const key = process.platform === 'win32' ? path.replace(/\//g, '\\').toLowerCase() : path;
    if (!seen.has(key)) { seen.add(key); targets.push(path); }
  }
  return { targets, unknown };
}

/**
 * Decide one `permission.request` event.
 * @param {object} event the workspace event
 * @param {{ dir: string, task: { oracle: object, approvals: { commands: string[][] } }, locations?: string[], extra?: (event) => ({ allow: boolean, rule: string })|null }} context
 * `locations` are the paths of the matching `tool.call` event (Claude Code's request does not carry them; an ACP
 * request does, and they may be relative). `extra` is how a profile may allow something its own arm needs (the same rule for every session of that arm).
 * @returns {{ allow: boolean, rule: string, why: string, kind: string, summary: string }}
 */
export function decide(event, { dir, task, locations: known = null, extra = null }) {
  const kind = event.kind ?? 'other';
  const text = (value) => redactSecrets(String(value)).text.replace(/\s+/g, ' ').slice(0, 160);
  let summary = text(event.command ?? event.agentNote ?? event.title ?? '');
  const result = (allow, rule, why) => ({ allow, rule, why, kind, summary });
  const locations = Array.isArray(known) && known.length ? known : String(event.detail ?? '').split('\n').filter(Boolean);
  if (kind === 'execute') {
    const parsed = parseCommand(event.command);
    if (!parsed.ok) return result(false, 'command-not-plain', parsed.why);
    const prefix = task.approvals.commands.find((candidate) => startsWith(parsed.words, candidate));
    const extras = [parsed.redirect ? 'stderr merged (2>&1)' : null, parsed.filter ? `output cut by ${parsed.filter}` : null].filter(Boolean);
    return prefix ? result(true, `command:${prefix.join(' ')}`, `matches the task allowlist${extras.length ? ` (${extras.join(', ')})` : ''}`) : result(false, 'command-not-listed', 'not in the task allowlist');
  }
  if (kind === 'edit') {
    const { targets, unknown } = editTargets(event, { dir, locations: known });
    if (targets.length) summary = text(`edit ${targets.join(', ')}`);
    if (unknown.length) return result(false, 'edit-target-unknown', `cannot tell which file the edit touches (${unknown.slice(0, 3).join(', ')})`);
    if (!targets.length) return result(false, 'edit-no-location', 'the tool did not say which file');
    for (const path of targets) {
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

/** Tally of decisions for the result: counts by rule, the refused ones by rule and listed (first 20). */
export function newLedger() {
  return { granted: 0, refused: 0, byRule: {}, refusedByRule: {}, refusedList: [], unanswered: 0 };
}

export function record(ledger, decision) {
  if (decision.allow) ledger.granted += 1; else ledger.refused += 1;
  ledger.byRule[decision.rule] = (ledger.byRule[decision.rule] ?? 0) + 1;
  if (!decision.allow) ledger.refusedByRule[decision.rule] = (ledger.refusedByRule[decision.rule] ?? 0) + 1;
  if (!decision.allow && ledger.refusedList.length < 20) ledger.refusedList.push({ kind: decision.kind, rule: decision.rule, why: decision.why, what: decision.summary });
}
