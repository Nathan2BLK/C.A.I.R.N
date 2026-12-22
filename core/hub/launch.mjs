import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { win32 } from 'node:path';
import { appShimDir } from '../install/cairn-on-path.mjs';

// Who may open the hub's screens. The desktop app is the standard way in; a browser is the fallback for
// macOS and Linux (no app yet) or when asked for (`cairn hub --browser`).
//
// The page carries the hub token (every write needs it), so it is handed only to a client that proves it
// was sent by Cairn itself: it opens `/?launch=<key>` once, where the key is derived from the token, which
// only processes of this user can read (~/.cairn/hub/service.json, or the hub's own process). The hub then
// sets an HttpOnly, SameSite=Strict cookie holding the key and moves to the address without it. Without the key or
// the cookie, the screens answer with a short page that says how to open Cairn, and no token. Typing
// 127.0.0.1:<port> in a browser, or any other program on the computer fetching the page, gets no token.

export const LAUNCH_PARAM = 'launch';
export const LAUNCH_COOKIE = 'cairn_hub';

/** The launch key of a hub token: a one-way derivation, so the key never gives the token itself. */
export function launchKey(token) {
  return createHash('sha256').update(`cairn-hub-launch:${token}`).digest('base64url');
}

/** `url` (the hub's address) with the launch key that opens its screens. */
export function launchUrl(url, token) {
  if (!url || !token) return url ?? null;
  const target = new URL(url);
  target.searchParams.set(LAUNCH_PARAM, launchKey(token));
  return target.toString();
}

/** True when `given` is this hub's launch key (timing-safe). */
export function sameLaunchKey(given, token) {
  const left = Buffer.from(String(given ?? ''));
  const right = Buffer.from(launchKey(token));
  return left.length === right.length && timingSafeEqual(left, right);
}

/** The value of one cookie in a Cookie header, or null. */
export function cookieValue(header, name) {
  for (const part of String(header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

/**
 * True when the Cairn desktop app is installed for this user (Windows: its launcher folder exists). Then
 * the hub opens in the app, and a browser only on request (`--browser`).
 */
export function desktopAppInstalled({ env = process.env, platform = process.platform, exists = existsSync } = {}) {
  const dir = appShimDir({ env, platform });
  return Boolean(dir) && exists(win32.join(dir, 'cairn.cmd'));
}

/** The page that sets the cookie and moves on to `path` (this hub's own address, without the key). */
export function launchPage(path) {
  const target = String(path).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="refresh" content="0; url=${target}">
<meta name="color-scheme" content="light dark">
<title>Cairn</title>
</head>
<body></body>
</html>
`;
}

export const LOCKED_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Cairn</title>
</head>
<body>
<h1>Open Cairn from its app</h1>
<p>Cairn runs here, but its screens open in the Cairn desktop app, which proves it was started by you.
A browser tab opened by hand gets no access, so another page or program on this computer cannot drive Cairn.</p>
<p>No app on this computer (macOS, Linux)? Run <code>cairn hub</code>: it opens this page in your browser with access.
On Windows, <code>cairn hub --browser</code> does the same.</p>
<p>The documentation stays open to everyone: <a href="/docs/">/docs/</a>.</p>
</body>
</html>
`;
