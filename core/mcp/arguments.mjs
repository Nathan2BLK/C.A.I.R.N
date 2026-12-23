// A tool refuses an argument it does not announce. Ignoring it would answer another question than the one asked
// (a filter misspelt, an option of a newer Cairn), and the model would never know.
const quoted = (name) => `"${name.length > 40 ? `${name.slice(0, 39)}…` : name}"`;

/** Throws when `args` holds a name that is not in `known` (the tool's own list, in its order). */
export function refuseUnknownArguments(tool, args, known) {
  const unknown = Object.keys(args ?? {}).filter((name) => !known.includes(name));
  if (!unknown.length) return;
  const more = unknown.length > 3 ? ` and ${unknown.length - 3} more` : '';
  throw new Error(`Invalid argument: ${tool} does not know ${unknown.slice(0, 3).map(quoted).join(', ')}${more}. ${known.length ? `It takes: ${known.join(', ')}.` : 'It takes no argument.'}`);
}
