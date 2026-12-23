// The message being written in the Workspace, kept until it is sent: the page reloads by itself when Cairn
// restarts, and going to another chat takes the box off the screen. In sessionStorage, so it goes with the window.
// `key`: a session id, or "new" for the first message of a new chat.
import { fmtInt } from './format.mjs';

const PREFIX = 'cairn-unsent:';
const MAX = 100_000;
const memory = new Map(); // storage off or full: kept for this page only

export function readUnsent(key, store = globalThis.sessionStorage) {
  if (memory.has(key)) return memory.get(key);
  try { return store?.getItem(PREFIX + key) ?? ''; } catch { return ''; }
}

export function keepUnsent(key, text, store = globalThis.sessionStorage) {
  memory.delete(key);
  try {
    if (!text) { store.removeItem(PREFIX + key); return; }
    if (text.length > MAX) throw new Error('too long to store');
    store.setItem(PREFIX + key, text);
  } catch { if (text) memory.set(key, text); }
}

/**
 * One gesture sends one message: a second Enter that lands before the screen has caught up is dropped, so it never
 * starts the same work twice. Another text goes through. Returns (text, send) => what `send` returned, or false.
 */
export function sendGate() {
  let going = null;
  return (text, send) => {
    if (going === text) return false;
    const sent = send();
    if (typeof sent?.then !== 'function') return sent;
    going = text;
    const done = () => { if (going === text) going = null; };
    sent.then(done, done);
    return sent;
  };
}

/** A message that could not be sent goes back into the box, above what was written in the meantime. */
export const putBack = (message, now) => (String(now ?? '').trim() ? `${message}\n\n${now}` : message);

/** The longest message Cairn passes on (core/workspace/manager.mjs, MAX_TEXT_IN). */
export const MAX_MESSAGE = 100_000;
/** What to say of a message that is too long to leave, or null. */
export const tooLongNote = (text) => (String(text ?? '').length > MAX_MESSAGE
  ? `Too long: ${fmtInt(String(text).length)} characters, ${fmtInt(MAX_MESSAGE)} at most. Save it as a file and give the agent its path.` : null);

/** The beginning of a long message (a pasted log) for the conversation, or null when all of it fits. */
export function messageStart(text, { lines = 24, chars = 3000 } = {}) {
  const value = String(text ?? '');
  const rows = value.split('\n');
  if (rows.length <= lines * 1.5 && value.length <= chars * 1.5) return null;
  const cut = rows.slice(0, lines).join('\n').slice(0, chars);
  return `${cut.replace(/[\ud800-\udbff]$/, '').trimEnd()}…`;
}
