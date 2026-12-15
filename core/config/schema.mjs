// The schema id of ~/.cairn/config.json (docs/STABILITY.md, "Cairn configuration"). Written on every
// save; a file that names a newer id is still read (keys this Cairn knows), never fails, and keeps
// its id when saved, so going back to an older Cairn never rewrites newer data down.
export const CONFIG_SCHEMA = 'cairn.config/1';
const KNOWN = 1;
const ID = /^cairn\.config\/(\d+)$/;

/** The schema number of a config value: 1 when it names none (files written before 1.0), null when unreadable. */
export function configSchemaNumber(value) {
  const schema = value?.schema;
  if (schema === undefined) return KNOWN;
  const match = typeof schema === 'string' ? ID.exec(schema) : null;
  return match ? Number(match[1]) : null;
}

/** A doctor warning when the config was written by a newer Cairn or names a schema it cannot read; else null. */
export function configSchemaWarning(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.schema === undefined) return null;
  const number = configSchemaNumber(value);
  if (number === null) {
    return { rule: 'config-schema-unknown', key: 'schema', message: `config.json names schema ${JSON.stringify(value.schema)}, which this Cairn does not know: the keys it knows are used and the rest is kept` };
  }
  if (number > KNOWN) {
    return { rule: 'config-newer', key: 'schema', message: `config.json was written by a newer Cairn (${value.schema}; this Cairn reads ${CONFIG_SCHEMA}): the keys it knows are used and the rest is kept. Update Cairn to use them all.` };
  }
  return null;
}

/** `value` with its schema id first: the one it names when that is newer or unknown, else this Cairn's. */
export function withConfigSchema(value) {
  const keep = value.schema !== undefined && configSchemaNumber(value) !== KNOWN;
  return { schema: keep ? value.schema : CONFIG_SCHEMA, ...value, ...(keep ? {} : { schema: CONFIG_SCHEMA }) };
}
