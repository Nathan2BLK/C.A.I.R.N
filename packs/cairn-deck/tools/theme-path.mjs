// Pure helpers of deck-check.mjs, kept apart so a test can import them without running the tool.
import path from 'node:path';
import { homedir } from 'node:os';

// The theme as Slidev takes it: relative to the deck's folder, with forward slashes and a './' prefix.
// An absolute Windows path ("C:\...") is read by Slidev as a package name and fails, so it is never passed.
// `api` is path.posix or path.win32 (default: the running system) so both styles can be tested anywhere.
export function themeArg(deck, theme, api = path) {
  const from = api.dirname(api.resolve(deck));
  const target = api.resolve(theme);
  const relative = api.relative(from, target);
  if (api.isAbsolute(relative)) {
    throw new Error(`cannot give the theme to Slidev relative to the deck: ${target} is not reachable from ${from} (another drive?). Copy the deck next to the theme or onto the same drive.`);
  }
  const slashed = relative.split(api.sep).join('/');
  if (slashed === '') return '.';
  return slashed.startsWith('../') || slashed === '..' ? slashed : `./${slashed}`;
}

// The one persistent folder where Playwright is installed once for every deck.
export function playwrightDir(env = process.env, home = homedir(), api = path) {
  return env.CAIRN_PLAYWRIGHT_DIR ? api.resolve(env.CAIRN_PLAYWRIGHT_DIR) : api.join(home, '.cairn-playwright');
}

// The one-time install command printed when Playwright cannot be found.
export function playwrightInstallCommand(dir) {
  return `npm install --prefix "${dir}" playwright-chromium@1.57.0 && npm exec --prefix "${dir}" -- playwright install chromium`;
}
