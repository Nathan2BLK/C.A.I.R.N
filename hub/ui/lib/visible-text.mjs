// Text a person is asked to judge must not hide anything: characters that show nothing, or that change the
// order in which the rest is read, are written as their code instead. Shared by the server and the screens.

// Control and format characters (tab aside), separators, fillers that look empty, unusual spaces, and
// variation selectors. No-break spaces are ordinary in written French and stay as they are.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}\u034F\u115F\u1160\u17B4\u17B5\u2800\u3164\uFFA0\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu;
const PLAIN = new Set(['\t', ' ', '\u00A0', '\u202F']);
const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}0-9#*\uFE0F]$/u;

/** `text` with every hidden character written as ‹U+202E›, and how many there were. */
export function showHidden(text) {
  let count = 0;
  const shown = String(text ?? '').replace(HIDDEN, (c, at, all) => {
    if (PLAIN.has(c)) return c;
    // The two joiners an emoji is made of, right after one: part of the picture.
    if ((c === '\uFE0F' || c === '\u200D') && all[at - 1] !== c && EMOJI.test(all.slice(Math.max(0, at - 2), at))) return c;
    count += 1;
    return `\u2039U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}\u203A`;
  });
  return { text: shown, count };
}

export const visible = (text) => showHidden(text).text;
