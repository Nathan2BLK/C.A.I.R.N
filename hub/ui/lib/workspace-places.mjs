// The places a Workspace session can work in, and the words that explain each one. Pure, so the hub server
// (core/workspace/copies.mjs) and the screens say exactly the same thing.
//
// One rule for this file: never describe more protection than Cairn applies. A separate copy keeps the
// person's files as they are; it does not lock the agent in. A closed room (a copy the operating system
// locks) is listed so people know it is planned, and is never available until Cairn can really close it.

const isWindows = (platform) => platform === 'win32' || platform === 'windows';

/**
 * @param {{ platform?: string }} input  Node's process.platform or the screen's platform name.
 * @returns {{ id: 'folder'|'copy'|'room', label: string, available: boolean, needs?: string, hint: string }[]}
 */
export function workPlaces({ platform = 'linux' } = {}) {
  const roomWhy = isWindows(platform)
    ? 'Not available yet. On Windows, locking a program in takes an administrator setup (a separate Windows account, firewall rules, file permissions) that Cairn does not do. Cairn will not show a closed room it cannot really close.'
    : 'Not available yet. Locking a program in depends on system parts that are missing or switched off on many computers, and the AI tool must stay online to reach its own service, so Cairn could not promise that nothing gets out. Cairn will not show a closed room it cannot really close.';
  return [
    { id: 'folder', label: 'In my folder', available: true,
      hint: 'The agent works directly in your files. Quickest, good for small things you watch as they happen.' },
    { id: 'copy', label: 'On a separate copy', available: true, needs: 'git',
      hint: 'Like a photocopy of your project on a second desk. The agent works there; your own files stay as they are until you bring the work back. It is not a locked room: the agent can still reach other folders and the internet, within the approvals you chose.' },
    { id: 'room', label: 'In a closed room', available: false, hint: roomWhy },
  ];
}

/** Files git ignores that were made on the copy: they are never brought back, so they exist only there. */
export const ignoredLine = (n) => `${n === 1 ? '1 file or folder that git ignores exists' : `${n} files or folders that git ignores exist`} only on the copy: bringing back leaves ${n === 1 ? 'it' : 'them'} there.`;

/** Why a file is pointed out before the work is brought back. */
export const careWord = (care) => (care === 'link' ? 'a link, it may lead outside your folder' : 'can run commands or change how your tools behave');

/** One line on what a copy holds, for the session's bar. `status` is GET .../copy. */
export function copyLine(status) {
  if (!status) return 'Checking the copy…';
  if (!status.exists) return 'The copy was removed. The session\'s history stays.';
  if (!status.known) return `Cairn could not read the copy (${status.why}). Nothing in it will be deleted without asking you.`;
  const files = (n) => (n === 1 ? '1 file' : `${n} files`);
  const only = status.ignored ? ` ${ignoredLine(status.ignored)}` : '';
  if (status.unrecovered) return `${files(status.unrecovered)} changed on the copy, not in your folder yet.${only}`;
  if (status.changed) return `All the tracked work on the copy is in your folder.${only}`;
  return status.ignored ? ignoredLine(status.ignored) : 'Nothing changed on the copy yet. Your folder is as you left it.';
}
