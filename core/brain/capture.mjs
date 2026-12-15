// `cairn brain capture`: the fastest way to put a thought into a brain. The note goes through the same
// safe write path as `brain new` (UUIDv7 id, front matter, zone labels, secret guard, log entries,
// index refresh). Without --type it lands in the Inbox (the raw layer, sorted later); with --type it is
// filed in that type's folder and validated like `brain new`. No model: the title is the first line,
// and a type is guessed only from an explicit prefix, whose rule is named in the result.
import { NOTE_TYPES } from './validate.mjs';
import { createBrainNote, planBrainNote } from './write.mjs';

const MAX_TITLE = 80;
const MAX_SUMMARY = 200;

// Explicit keyword rules, checked in order on the start of the text (case ignored). Nothing else is guessed.
export const CAPTURE_RULES = Object.freeze([
  { id: 'todo', pattern: /^todo\b\s*[:\-–—]?\s*/i, type: 'work-item', label: 'starts with "TODO"' },
  ...NOTE_TYPES.filter((type) => type !== 'daily').map((type) => ({
    id: `${type}-prefix`,
    pattern: new RegExp(`^${type.replace('-', '[- ]?')}\\s*:\\s*`, 'i'),
    type,
    label: `starts with "${type.charAt(0).toUpperCase()}${type.slice(1)}:"`,
  })),
]);

/** The type a text announces with an explicit prefix, the rule that matched, and the text without it. */
export function guessCaptureType(text) {
  const trimmed = String(text).trimStart();
  for (const rule of CAPTURE_RULES) {
    const match = rule.pattern.exec(trimmed);
    if (match) return { type: rule.type, rule: rule.id, label: rule.label, rest: trimmed.slice(match[0].length) };
  }
  return null;
}

function clip(text, limit) {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > limit * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** First non-empty line, without a Markdown heading mark, clipped at a word to 80 characters, first letter upper case. */
export function captureTitle(text) {
  const line = String(text).split(/\r?\n/).map((item) => item.replace(/^#{1,6}\s+/, '').trim()).find(Boolean) ?? '';
  const title = clip(line, MAX_TITLE);
  return `${title.charAt(0).toLocaleUpperCase()}${title.slice(1)}`;
}

/** The whole text on one line, clipped at a word to 200 characters (the summary limit). */
export function captureSummary(text) {
  return clip(String(text).replace(/^#{1,6}\s+/gm, '').replace(/\s+/g, ' ').trim(), MAX_SUMMARY);
}

/**
 * Turns a capture request into `brain new` options, and says how: which type and why, where the note goes.
 * @param {{text: string, type?: string, title?: string, summary?: string, source?: string[], now?: Date}} request
 */
export function captureOptions({ text, type, title, summary, source }) {
  const raw = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!raw) throw new Error('Nothing to capture: give the text, or --from-stdin.');
  let chosen = null;
  let rule = null;
  let content = raw;
  if (type) {
    if (!NOTE_TYPES.includes(type)) throw new Error(`Unknown type '${type}'. Known: ${NOTE_TYPES.join(', ')}.`);
    chosen = type;
    rule = { id: 'explicit', label: '--type given' };
  } else {
    const guess = guessCaptureType(raw);
    if (guess && guess.rest.trim()) {
      chosen = guess.type;
      rule = { id: guess.rule, label: guess.label };
      content = guess.rest.trim();
    } else rule = { id: 'none', label: 'no keyword rule matched: left untyped in the Inbox' };
  }
  const finalTitle = String(title ?? '').trim() || captureTitle(content);
  if (!finalTitle) throw new Error('Cannot derive a title: give --title.');
  const body = `# ${finalTitle}\n\n${raw}\n`;
  return {
    rule,
    options: {
      ...(chosen ? { type: chosen } : {}),
      title: finalTitle,
      summary: String(summary ?? '').trim() || captureSummary(content),
      body,
      // Only an explicit --type files the note in its type's folder; a guessed type stays in the Inbox.
      inbox: !type,
      ...(source?.length ? { source } : {}),
    },
  };
}

/** Plans (dryRun) or writes a capture. Returns what was (or would be) written, with the rule that typed it. */
export function captureBrainNote(vault, request, { dryRun = false, now = new Date() } = {}) {
  const { rule, options } = captureOptions(request);
  if (dryRun) {
    const plan = planBrainNote(vault, options, now);
    return {
      dryRun: true, path: plan.rel, id: plan.displayId, type: options.type ?? null, rule, inbox: options.inbox,
      title: options.title, relaxed: plan.relaxed, also: plan.also, text: plan.text,
    };
  }
  const result = createBrainNote(vault, options, now);
  return {
    dryRun: false, path: result.rel, id: result.displayId, type: options.type ?? null, rule, inbox: options.inbox,
    title: options.title, relaxed: result.relaxed ?? [], index: result.index,
  };
}
