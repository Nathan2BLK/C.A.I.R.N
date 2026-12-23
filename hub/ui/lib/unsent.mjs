// The message being written in the Workspace, kept until it is sent: the page reloads by itself when Cairn
// restarts, and going to another chat takes the box off the screen. In sessionStorage, so it goes with the window.
// `key`: a session id, or "new" for the first message of a new chat.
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
