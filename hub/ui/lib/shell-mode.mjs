// Where the hub page runs: inside the Cairn desktop app, in a browser, or in the Workspace window.
// The app adds `app=1` to the address of its main window; the Workspace window is the same page asked for
// with `window=workspace` (the app opens it from the control board, see desktop/src-tauri/src/main.rs).
// Query string, not hash: the screens change the hash on every click and must not lose where they run.

/** `{ inApp, window }` from a query string ("?app=1&window=workspace"). `window` is 'workspace' or null. */
export function shellMode(search = typeof location === 'undefined' ? '' : location.search) {
  const q = new URLSearchParams(search);
  return { inApp: q.get('app') === '1', window: q.get('window') === 'workspace' ? 'workspace' : null };
}

/** The address of the Workspace window for a Workspace route ("/workspace/<id>", "/workspace/new?text=…"). */
export function workspaceWindowHref(raw, { inApp = false } = {}) {
  const path = typeof raw === 'string' && /^\/workspace(\/|\?|$)/.test(raw) ? raw : '/workspace';
  return `/?${inApp ? 'app=1&' : ''}window=workspace#${path}`;
}

/** The address of Cairn's control board, from the Workspace window (the app opens it in the main window). */
export function controlBoardHref({ inApp = true } = {}) {
  return inApp ? '/?app=1#/' : '/#/';
}
