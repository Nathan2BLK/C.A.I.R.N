// One registry of keyboard shortcuts: the shortcuts sheet ("?"), the palette's help mode ("> ?") and
// the palette rows read it, so a key is described once. Go-to keys come from ROUTES.
import { ROUTES } from './router.mjs';

/** [{ group, rows: [{ keys: 'g h', what }] }]. Keys are space-separated chords; "Ctrl" reads "⌘" on a Mac. */
export const SHORTCUTS = [
  { group: 'Anywhere', rows: [
    { keys: 'Ctrl K', what: 'Open the command palette' },
    { keys: '/', what: 'Search everything (on Brain: the brain search)' },
    { keys: '?', what: 'Show all shortcuts' },
    { keys: 'g', what: 'Show where each key goes, for 3 seconds' },
    ...ROUTES.map((r) => ({ keys: `g ${r.key}`, what: `Go to ${r.label}` })),
    { keys: 'Esc', what: 'Close a panel or dialog' },
  ] },
  { group: 'On an agent, a pack, a brain, an improvement', rows: [
    { keys: 'Space', what: 'Preview it without opening it, then ↑ ↓ for the next ones' },
    { keys: 'p', what: 'With its card open: keep it aside, to compare it with another' },
    { keys: 'Shift F10', what: 'What you can do with it (the same as a right-click)' },
  ] },
  { group: 'Command palette', rows: [
    { keys: '↓ ↑', what: 'Move through the results' },
    { keys: 'Enter', what: 'Open or run' },
    { keys: 'Ctrl Enter', what: 'Open a note in Obsidian' },
    { keys: '>', what: 'Actions mode: type it first' },
    { keys: '?', what: 'Help mode: type it first' },
    { keys: 'in:', what: 'Notes of one brain, as in “in:life retry”' },
    { keys: 'Esc', what: 'Back to jump mode, then close' },
  ] },
  { group: 'Workspace', rows: [
    { keys: 'Ctrl O', what: 'Show less or more of the agents’ work' },
    { keys: 'Ctrl B', what: 'Show or hide your sessions' },
    { keys: 'Ctrl .', what: 'Show or hide agents, plan, files and usage' },
    { keys: 'Enter', what: 'Send (Ctrl Enter when you choose so in Customize)' },
  ] },
  { group: 'Home', rows: [{ keys: 'e', what: 'Customize the layout' }, { keys: 'r', what: 'Refresh all cards' }] },
  { group: 'Improvements', rows: [
    { keys: 'j k', what: 'Next or previous proposal' }, { keys: 'a', what: 'Accept (shows a preview first)' },
    { keys: 'x', what: 'Reject (shows a preview first)' }, { keys: 'v', what: 'Revert an accepted proposal' },
  ] },
  { group: 'Brain', rows: [
    { keys: '/', what: 'Search the brain' }, { keys: '↓ ↑', what: 'Move through the results' },
    { keys: 'Enter', what: 'Open the first result' }, { keys: 'Esc', what: 'Back to the search, then clear it' },
  ] },
];

export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');

/** 'Ctrl K' -> ['⌘', 'K'] on a Mac, ['Ctrl', 'K'] elsewhere. */
export const keyCaps = (keys, mac = IS_MAC) => String(keys).split(' ').filter(Boolean).map((k) => (mac && k === 'Ctrl' ? '⌘' : k));

/** Rows flattened with their group, for filtering in the palette's help mode. */
export const shortcutRows = () => SHORTCUTS.flatMap(({ group, rows }) => rows.map((r) => ({ ...r, group })));
