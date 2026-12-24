// Text a person is asked to judge must not hide anything: characters that show nothing, or that change the
// order in which the rest is read, are written as their code instead. Shared by the server and the screens.

// Control and format characters (tab aside), separators, unusual spaces, and every character Unicode says may be
// drawn as nothing (fillers, variation selectors). No-break spaces are ordinary in written French and stay as they are.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}\p{Default_Ignorable_Code_Point}\u2800]/gu;
const PLAIN = new Set(['\t', ' ', '\u00A0', '\u202F']);
const PICTURE = /[\p{Extended_Pictographic}\p{Emoji_Modifier}]\uFE0F?$/u;
const KEYCAP = /[0-9#*]$/;

/** `text` with every hidden character written as ‹U+202E›, and how many there were. */
export function showHidden(text) {
  let count = 0;
  const shown = String(text ?? '').replace(HIDDEN, (c, at, all) => {
    if (PLAIN.has(c)) return c;
    // What an emoji is made of is part of the picture: a joiner between two of them, the selector after one, and
    // the selector of a keycap. Anywhere else, after a digit in a name for instance, it would show nothing.
    const before = all.slice(Math.max(0, at - 3), at);
    if (c === '\u200D' && PICTURE.test(before) && /^\p{Extended_Pictographic}/u.test(all.slice(at + 1, at + 3))) return c;
    if (c === '\uFE0F' && ((PICTURE.test(before) && !before.endsWith('\uFE0F')) || (KEYCAP.test(before) && all[at + 1] === '\u20E3'))) return c;
    count += 1;
    return `\u2039U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}\u203A`;
  });
  return { text: shown, count };
}

export const visible = (text) => showHidden(text).text;
