// What a command printed, as the session keeps it: the beginning and the end. The end is where a test run,
// a build or a push says how it went, so a long output loses its middle, never its last lines.
import { parseJson } from '../fs/json.mjs';

export const OUTPUT_CAP = 4000;
export const OUTPUT_TAIL = 1500;

/** `text` cut to OUTPUT_CAP characters: whole when short, else its start, a line that says what is left out, its end. */
export function clipOutput(text, cap = OUTPUT_CAP, tail = OUTPUT_TAIL) {
  const value = typeof text === 'string' ? text : '';
  if (value.length <= cap) return value;
  const note = `\n… (${value.length - cap} characters left out here) …\n`;
  const head = Math.max(0, cap - tail - note.length);
  return `${value.slice(0, head)}${note}${value.slice(value.length - tail)}`;
}

const EXIT_KEYS = ['exitCode', 'exit_code', 'exitStatus', 'exit_status'];
const isHolder = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * An exit status as the tools write it, as a number, else null: 0, "0" (Kiro CLI), Rust's "exit status: 1" or
 * "exit code: 1", "signal: 9 (SIGKILL)" (128 + the signal, as shells do), or the ACP object { exitCode, signal }.
 */
function exitNumber(value) {
  if (Number.isInteger(value)) return value;
  if (typeof value === 'string') {
    const text = value.trim();
    if (/^\d{1,10}$/.test(text)) return Number(text);
    const said = /^exit (?:status|code): (\d{1,10})$/.exec(text);
    if (said) return Number(said[1]);
    const killed = /^signal: (\d{1,3})\b/.exec(text);
    return killed ? 128 + Number(killed[1]) : null;
  }
  if (isHolder(value)) {
    if (Number.isInteger(value.exitCode)) return value.exitCode;
    if (Number.isInteger(value.exit_code)) return value.exit_code;
    if (typeof value.signal === 'string' && value.signal) return 128;
  }
  return null;
}

/** Where the tools put what a command reported: the object itself, or one of a few known wrappers around it. */
function holdersOf(raw) {
  if (!isHolder(raw)) return [];
  const list = [raw, raw.shellExecution, raw.metadata, raw.result, raw.output, raw.Json, raw.json];
  for (const item of Array.isArray(raw.items) ? raw.items.slice(0, 8) : []) list.push(item, item?.Json, item?.json);
  for (const part of Array.isArray(raw.contents) ? raw.contents.slice(0, 8) : []) if (part?.type === 'shell_exit') list.push(part);
  return list.filter(isHolder);
}

/**
 * How a command ended, when the tool says it: an exit status under a known name in what the step reported (`raw`),
 * or in the `_meta.terminal_exit` some ACP tools attach to the update (`meta`). Null when nothing says it.
 */
export function exitOf(raw, meta = null) {
  for (const holder of holdersOf(raw)) {
    for (const key of EXIT_KEYS) {
      const exit = Object.hasOwn(holder, key) ? exitNumber(holder[key]) : null;
      if (exit !== null) return exit;
    }
  }
  return isHolder(meta) && isHolder(meta.terminal_exit) ? exitNumber(meta.terminal_exit) : null;
}

const TEXT_KEYS = ['aggregated_output', 'formatted_output'];

/** The envelope some tools wrap a command's result in ({ exit_status, stdout, stderr }): what it printed, or null. */
function envelopeText(raw) {
  for (const holder of holdersOf(raw)) {
    if (!EXIT_KEYS.some((key) => Object.hasOwn(holder, key))) continue;
    for (const key of TEXT_KEYS) if (typeof holder[key] === 'string' && holder[key]) return holder[key];
    if (typeof holder.stdout === 'string' || typeof holder.stderr === 'string') return [holder.stdout, holder.stderr].filter((part) => typeof part === 'string' && part).join('\n');
  }
  return null;
}

const MAX_ENVELOPE = 2_000_000;
function parsedEnvelope(text) {
  const value = typeof text === 'string' ? text.trim() : '';
  if (value.length < 2 || value.length > MAX_ENVELOPE || value[0] !== '{' || value.at(-1) !== '}') return null;
  try { const parsed = parseJson(value); return isHolder(parsed) && envelopeText(parsed) !== null ? parsed : null; } catch { return null; }
}

// GitHub Copilot CLI ends what a shell command printed with one line of its own (the second form: seen with 1.0.129).
const COPILOT_END = /(?:^|\n)<(?:exited|shellId: [\w-]{1,40} completed) with exit code (\d{1,10})>\s*$/;

/**
 * What a shell step reported, from the shapes the tools use: `{ exit, output }`.
 *
 * Said by the tool itself, in a field no command can write: believed whichever way it ended.
 * - a field of the raw result (Codex: `exit_code`; Kiro CLI: `exit_status` beside `stdout` and `stderr`; Copilot
 *   CLI: `shellExecution.exitCode`, or the `shell_exit` part of its `contents`), or `_meta.terminal_exit` on the update. With such an envelope and no text
 *   of its own, the output becomes what the command printed, so a test summary in it can be read.
 *
 * Read in the text of the step, where what the tool wrote and what the command printed share one string: believed
 * only when it says the command failed. A command could print the same words, so they never prove a pass.
 * - Kiro CLI: the same envelope given as the whole text;
 * - Copilot CLI: its last line `<exited with exit code N>` or `<shellId: 0 completed with exit code N>`.
 *
 * `exit` stays null in every other case: Cairn never guesses how a command ended.
 */
export function stepReport({ text = '', raw = null, meta = null, tool = null } = {}) {
  const said = typeof text === 'string' ? text : '';
  const wrapped = tool === 'kiro' ? parsedEnvelope(said) : null;
  const output = wrapped ? envelopeText(wrapped) : (said || envelopeText(raw) || '');
  let exit = exitOf(raw, meta);
  if (exit === null) {
    const end = tool === 'copilot' ? COPILOT_END.exec(output) : null;
    const printed = wrapped ? exitOf(wrapped) : (end ? Number(end[1]) : null);
    if (printed !== null && printed !== 0) exit = printed;
  }
  return { exit, output };
}
