// What a command printed, as the session keeps it: the beginning and the end. The end is where a test run,
// a build or a push says how it went, so a long output loses its middle, never its last lines.
export const OUTPUT_CAP = 4000;
export const OUTPUT_TAIL = 1500;

/** `text` cut to OUTPUT_CAP characters: whole when short, else its start, a line that says what is left out, its end. */
export function clipOutput(text, cap = OUTPUT_CAP, tail = OUTPUT_TAIL) {
  const value = typeof text === 'string' ? text : '';
  if (value.length <= cap) return value;
  const note = `\n… (${value.length - cap} characters left out here) …\n`;
  const head = Math.max(0, cap - tail - note.length);
  return `${value.slice(0, head)}${note}${value.slice(value.length - tail)}`;
}

/** How a command ended, when the tool says it: an exit status under a known name, else null. */
export function exitOf(raw) {
  for (const holder of [raw, raw?.shellExecution, raw?.metadata, raw?.result]) {
    if (!holder || typeof holder !== 'object' || Array.isArray(holder)) continue;
    for (const key of ['exitCode', 'exit_code', 'exitStatus', 'exit_status']) {
      if (Number.isInteger(holder[key])) return holder[key];
    }
  }
  return null;
}
