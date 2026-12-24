// The review of a session's work before it reaches the person's folder: which file is kept, which is left out,
// which was not looked at yet. Pure functions; the screen is components/ws-review.mjs.
//
// A choice is { does: 'keep' | 'leave', version }: it holds for the exact version of the file it was made on.
// When the agent changes the file afterwards, the choice is dropped and the file is to be read again.

export const choiceOf = (choices, file) => { const c = choices[file.path]; return c && c.version === file.version ? c.does : null; };
/** The person decided on this file, then the agent changed it. */
export const isStale = (choices, file) => Boolean(choices[file.path] && choices[file.path].version !== file.version);

export function decide(choices, file, does) {
  const next = { ...choices };
  if (choiceOf(choices, file) === does || does === null) delete next[file.path];
  else next[file.path] = { does, version: file.version };
  return next;
}

/** The choices as kept in the window while the person is elsewhere; anything unreadable counts as none. */
export function readChoices(text) {
  let saved;
  try { saved = JSON.parse(text); } catch { return {}; }
  return Object.fromEntries(Object.entries(saved && typeof saved === 'object' ? saved : {}).filter(([, c]) => ['keep', 'leave'].includes(c?.does) && typeof c.version === 'string'));
}

/** Keep every file nobody decided on. One that can run commands or is a link must have been opened first. */
export function keepRest(choices, files, opened) {
  const next = { ...choices };
  for (const file of files) if (!choiceOf(choices, file) && (!file.care || opened[file.path] === file.version)) next[file.path] = { does: 'keep', version: file.version };
  return next;
}

export function tally(choices, files) {
  const kept = files.filter((f) => choiceOf(choices, f) === 'keep');
  const left = files.filter((f) => choiceOf(choices, f) === 'leave');
  return { kept, left, open: files.length - kept.length - left.length };
}

/** After a decision: the next file still to decide, further down first, then from the top. Null when none is left. */
export function nextOpen(choices, files, path) {
  const at = files.findIndex((f) => f.path === path);
  return [...files.slice(at + 1), ...files.slice(0, Math.max(at, 0))].find((f) => !choiceOf(choices, f))?.path ?? null;
}

/** What goes in the message box, for the person to finish: the files left out, and room for why. */
export function leftOutMessage(left) {
  const shown = left.slice(0, 20).map((f) => `- ${f.path}`);
  if (left.length > 20) shown.push(`- and ${left.length - 20} more`);
  return `I did not keep your changes to ${left.length === 1 ? 'this file' : 'these files'}:\n${shown.join('\n')}\n\nWhat I want instead: `;
}

/** "src/lib/chart.ts" as its folder and its name, so the name stays readable in a narrow list. */
export function splitPath(path) {
  const at = path.lastIndexOf('/');
  return at < 0 ? { folder: '', name: path } : { folder: path.slice(0, at + 1), name: path.slice(at + 1) };
}
