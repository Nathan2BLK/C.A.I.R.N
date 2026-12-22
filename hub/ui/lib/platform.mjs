// The operating system this browser runs on, for wording and example paths (Finder or Explorer,
// ~/Documents/brain or C:\Users\you\Documents\brain). Pure: `platformOf` takes the navigator, so tests pass their own.

/** 'windows' | 'mac' | 'linux' from a navigator-like object (userAgentData first, then platform, then userAgent). */
export function platformOf(nav = typeof navigator !== 'undefined' ? navigator : null) {
  const text = String((nav && ((nav.userAgentData && nav.userAgentData.platform) || nav.platform || nav.userAgent)) || '');
  if (/\bwin/i.test(text)) return 'windows';
  if (/mac|iphone|ipad/i.test(text)) return 'mac';
  return 'linux';
}

export const PLATFORM = platformOf();

/** The OS name in words ("Windows", "macOS", "Linux"). */
export const osName = (platform = PLATFORM) => ({ windows: 'Windows', mac: 'macOS', linux: 'Linux' })[platform] || 'your system';

/** An example folder (a brain's, or `name` inside the person's own folder), in the shape this OS uses. */
export const examplePath = (platform = PLATFORM, name = 'Documents/brain') => (platform === 'windows'
  ? `C:\\Users\\you\\${name.replaceAll('/', '\\')}`
  : `${platform === 'mac' ? '/Users' : '/home'}/you/${name}`);

/** How to copy a folder's full path in this OS's file manager. */
export const copyPathHint = (platform = PLATFORM) => (platform === 'windows'
  ? 'In Explorer: Shift + right-click the folder, then Copy as path.'
  : platform === 'mac' ? 'In Finder: select the folder and press Option + Command + C.'
    : 'In your file manager: open the folder, press Ctrl + L, then copy the address.');

/** How to get Git on this OS. */
export const gitInstallHint = (platform = PLATFORM) => (platform === 'windows'
  ? 'Install Git for Windows (git-scm.com), then open a new terminal.'
  : platform === 'mac' ? 'Run xcode-select --install (or install Git from git-scm.com), then open a new terminal.'
    : 'Install git with your package manager (for example sudo apt install git), then open a new terminal.');
