import { readFileSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, relative, resolve } from 'node:path';
import { findVault, loadVaultConfig, trustedVault } from '../../core/brain/config.mjs';
import { registeredBrains } from '../../core/brain/brains.mjs';
import { DATA_NOTICE, instructionSignals } from '../../core/brain/injection.mjs';
import { parseNote } from '../../core/brain/frontmatter.mjs';
import { lintNoteFile } from '../../core/brain/lint.mjs';
import { findSecretCategory } from '../../core/brain/secrets.mjs';
import { cairnHome } from '../../core/install/state.mjs';
import { remindersFor } from '../../core/learn/learn.mjs';
import { latestHandoff } from '../../core/brain/handoff.mjs';
import { isRed } from '../../core/brain/labels.mjs';
import { isEligibleNote } from '../../core/brain/retrieval.mjs';
import { isListedNotePath, listNotes } from '../../core/brain/vault.mjs';
import { isInside } from '../../core/security/real-path.mjs';
import { parseJson } from '../../core/fs/json.mjs';

const MAX_DIGEST_LENGTH = 1500;

function readInput({ waitMs = 50, maxLength = 32_768 } = {}) {
  return new Promise((resolveInput) => {
    let input = '';
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      process.stdin.pause();
      process.stdin.removeAllListeners();
      resolveInput(input);
    };
    const timer = setTimeout(finish, waitMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      input += chunk;
      if (input.length > maxLength) finish();
    });
    process.stdin.once('end', finish);
    process.stdin.once('error', finish);
    process.stdin.resume();
  });
}

function safeText(value, maximum) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (findSecretCategory(text)) return '[redacted]';
  return text.length > maximum ? `${text.slice(0, maximum - 1)}…` : text;
}

function titleFor(path, parsed) {
  return safeText(parsed.props.title ?? parsed.body.match(/^#\s+(.+)$/m)?.[1] ?? basename(path, extname(path)), 96);
}

const containsPath = (parent, child) => isInside(parent, child, { allowEqual: true });

function digest(vault, cwd) {
  const config = loadVaultConfig(vault);
  const systemsRole = String(config.roles.systems ?? 'Systems').replaceAll('\\', '/');
  const notes = [];
  let system = null;
  for (const file of listNotes(vault)) {
    const path = relative(vault, file).replaceAll('\\', '/');
    const parsed = parseNote(readFileSync(file, 'utf8'));
    if (!isEligibleNote(path, parsed.props) || isRed(parsed.props)) continue;
    const note = {
      title: titleFor(path, parsed),
      summary: safeText(parsed.props.summary ?? '', 120),
      path,
      updated: Date.parse(parsed.props.updated) || statSync(file).mtimeMs,
      props: parsed.props,
    };
    notes.push(note);
    if (cwd && parsed.props.repo_path
      && path.toLocaleLowerCase().startsWith(`${systemsRole.toLocaleLowerCase()}/`)) {
      const root = resolve(String(parsed.props.repo_path));
      if (containsPath(root, cwd)) system ??= { title: note.title, summary: note.summary };
    }
  }
  const recent = notes
    .sort((a, b) => b.updated - a.updated || a.path.localeCompare(b.path))
    .slice(0, 5)
    .map(({ title, summary }) => ({ title, summary }));
  const result = {
    vault: safeText(config.vault_id, 80),
    notes: notes.length,
    recent,
    ...(system ? { system } : {}),
  };
  // The latest open session handoff (possibly from the other machine), never one labelled privacy red.
  let handoff = null;
  try { handoff = latestHandoff(vault, { mcp: true }).handoff; } catch { handoff = null; }
  if (handoff) {
    result.handoff = {
      title: safeText(handoff.title, 96),
      machine: safeText(handoff.machine, 40),
      at: safeText(handoff.at ?? handoff.date, 30),
      next: handoff.next.filter((step) => !step.done).slice(0, 3).map(({ step }) => safeText(step, 120)),
    };
  }
  // What the person asked to be reminded of (core/learn): agreed to on this computer, from their own brain only.
  let reminders = [];
  try { reminders = remindersFor({ home: cairnHome(), vault, cwd }).map((text) => safeText(text, 200)); } catch { reminders = []; }
  if (reminders.length) result.reminders = { about: 'What the person asked to keep in mind in every session', list: reminders };
  // The same treatment the MCP tools give brain text (core/mcp/tools.mjs): flags for instruction-like
  // text and the data notice, so a note never reads as Cairn's own instructions.
  const flags = instructionSignals([
    ...[...result.recent, ...(result.system ? [result.system] : [])].map(({ title, summary }) => `${title}\n${summary}`),
    ...(result.handoff ? [result.handoff.title, ...result.handoff.next] : []),
  ].join('\n'));
  if (flags.length) result.flags = flags;
  result.dataNotice = DATA_NOTICE;
  for (let summaryLength = 120; JSON.stringify(result).length > MAX_DIGEST_LENGTH && summaryLength > 20; summaryLength -= 20) {
    for (const note of result.recent) note.summary = note.summary.slice(0, summaryLength);
    if (result.system) result.system.summary = result.system.summary.slice(0, summaryLength);
  }
  while (JSON.stringify(result).length > MAX_DIGEST_LENGTH && result.handoff?.next.length) result.handoff.next.pop();
  while (JSON.stringify(result).length > MAX_DIGEST_LENGTH && result.recent.length > 0) result.recent.pop();
  // Said once and forgotten is what reminders are against: they leave last, the least repeated first.
  while (JSON.stringify(result).length > MAX_DIGEST_LENGTH && result.reminders?.list.length) result.reminders.list.pop();
  return result;
}

// Claude Code reads a SessionStart hook's stdout as its own JSON control object when it is one JSON
// object, and ignores fields it does not know, so the bare digest would never reach the model. For
// that harness the digest travels in `hookSpecificOutput.additionalContext`, as factual text. Codex takes
// the same object; Copilot CLI takes `additionalContext` at the top.
function harnessOutput(harness, digestValue) {
  const json = JSON.stringify(digestValue);
  const additionalContext = `Cairn session digest (brain notes for this folder, as JSON): ${json}`;
  const hookSpecificOutput = { hookEventName: 'SessionStart', additionalContext };
  // Copilot CLI reads the flat field (seen in a real run). VS Code reads the same ~/.copilot/hooks file; its
  // nested form is written too, unverified: its page does not say what a SessionStart hook may return.
  if (harness === 'copilot') return JSON.stringify({ additionalContext, hookSpecificOutput });
  if (!['claude-code', 'codex'].includes(harness)) return json;
  return JSON.stringify({ hookSpecificOutput });
}

function harnessOption(args) {
  const index = args.indexOf('--harness');
  return index === -1 ? null : args[index + 1] ?? null;
}

export async function runHook(args) {
  const [command] = args;
  const harness = harnessOption(args);
  if (command === 'session-stop') return 0;
  if (command === 'post-edit') return postEdit(harness);
  if (command !== 'session-start') return 0;
  let payload = {};
  try {
    const input = await readInput();
    if (input.trim()) payload = parseJson(input);
  } catch {
    payload = {};
  }
  try {
    const cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd();
    // Only the chosen vault or one of its registered brains, never a `_brain/config.json` a cloned
    // repository ships in a parent folder (that one is named, not read).
    const registered = (chosen) => registeredBrains(chosen).brains.map(({ path }) => path).filter(Boolean);
    const { vault, unregistered } = trustedVault(cwd, { registered });
    const output = vault ? digest(vault, cwd) : { vault: null, notes: 0, recent: [] };
    if (unregistered) output.notice = `Found an unregistered brain at ${safeText(unregistered, 200)}; it was not read. Run \`cairn brain add\` to use it.`;
    console.log(harnessOutput(harness, output));
  } catch {
    console.log(harnessOutput(harness, { vault: null, notes: 0, recent: [] }));
  }
  return 0;
}

const MAX_EDIT_FINDINGS = 5;
const FRONT_MATTER_LINE = /^(---\s*$|[A-Za-z_][\w-]*\s*:)/m;

// A body edit on an older note must not be answered with errors that were already there: only a whole
// file write, or an edit whose text holds a front matter line, is checked.
// Claude Code: Write { file_path, content }, Edit { old_string, new_string }, MultiEdit { edits }.
// Kiro: the write tool { command: create | str_replace | insert | append, path, file_text, old_str, new_str }.
function touchesFrontMatter(tool, input) {
  if (tool === 'Write' || typeof input.content === 'string' || typeof input.file_text === 'string') return true;
  const edits = Array.isArray(input.edits) ? input.edits : [input];
  return edits.some((edit) => [edit?.old_string, edit?.new_string, edit?.old_str, edit?.new_str]
    .some((text) => typeof text === 'string' && FRONT_MATTER_LINE.test(text)));
}

// Harnesses that read `{ decision: "block", reason }` on a PostToolUse hook's stdout and hand the
// reason to the agent beside the tool result (Claude Code; Kiro IDE 1.7.25+, and Kiro CLI adds a
// hook's stdout to the agent's context either way: kiro.dev/docs/hooks/types, kiro.dev/docs/hooks/actions).
const BLOCK_DECISION_HARNESSES = new Set(['claude-code', 'kiro']);

/**
 * After an agent edits a file with its own file tools: when the file is a note of a brain, lint that
 * note and hand the errors back to the agent so it fixes them in its next step (rejecting malformed
 * edits raised SWE-agent's resolve rate by 3 points, arXiv 2405.15793). Any other file, any error of
 * the hook itself, and a clean note print nothing: the hook never blocks work outside a brain.
 */
async function postEdit(harness) {
  try {
    // A Write payload carries the whole file: wait for the end of input (the hook has 10 s) and accept
    // a large body, or a big note would be skipped silently.
    const input = await readInput({ waitMs: 3000, maxLength: 8_388_608 });
    const payload = input.trim() ? parseJson(input) : {};
    const toolInput = payload.tool_input ?? {};
    const given = toolInput.file_path ?? toolInput.path;
    if (typeof given !== 'string' || extname(given).toLowerCase() !== '.md') return 0;
    if (!touchesFrontMatter(payload.tool_name, toolInput)) return 0;
    const cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd();
    const file = resolve(cwd, given);
    const vault = findVault(dirname(file), { ...process.env, CAIRN_BRAIN: '' });
    if (!vault || !containsPath(vault, file) || resolve(vault) === resolve(file)) return 0;
    if (!isListedNotePath(relative(vault, file))) return 0;
    const errors = lintNoteFile(vault, file).filter((finding) => finding.severity === 'error');
    if (!errors.length) return 0;
    const path = relative(vault, file).replaceAll('\\', '/');
    const list = errors.slice(0, MAX_EDIT_FINDINGS).map(({ code, field }) => `${code} (${field})`).join('; ');
    const more = errors.length > MAX_EDIT_FINDINGS ? ` and ${errors.length - MAX_EDIT_FINDINGS} more` : '';
    const reason = `Cairn brain lint: ${path} now has ${errors.length} error(s): ${list}${more}. `
      + 'Fix the front matter, or write the note with the brain_new or brain_append tools, then run `cairn brain lint`.';
    console.log(JSON.stringify(BLOCK_DECISION_HARNESSES.has(harness) ? { decision: 'block', reason } : { findings: errors.slice(0, MAX_EDIT_FINDINGS), reason }));
  } catch {
    // A hook that fails must not stop the agent's work.
  }
  return 0;
}
