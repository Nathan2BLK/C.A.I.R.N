// Team › Create view model: pure helpers between the form and POST /api/actions/author-* (tested under Node).

/** The words to give the AI: the coach takes over with the `create` skill and the same checks. */
export function aiPrompt(text, kind) {
  const what = String(text || '').trim();
  const kindWords = kind ? `${/^[aeiou]/.test(kind) ? 'an' : 'a'} ${kind}` : 'an agent, skill, mode, rule or pack';
  return `Ask the coach to create ${kindWords} for my Cairn team with the create skill and Cairn's checks${what ? `: ${what}` : '.'}`;
}

/** A field's value as the form shows it: lists one item per line. */
export function shownValue(field, value) {
  if (field.type === 'list') return Array.isArray(value) ? value.join('\n') : (value ?? '');
  if (field.type === 'choices') return Array.isArray(value) ? value : [];
  if (field.type === 'boolean') return value === true;
  return value === false || value === undefined || value === null ? '' : String(value);
}

/** The draft sent to Cairn: empty values left out, lists split by line. */
export function draftToSend(kind, values, fields) {
  const draft = {};
  for (const field of fields) {
    const value = values[field.id];
    if (field.type === 'boolean') { if (value === true) draft[field.id] = true; continue; }
    if (field.type === 'choices') { if (Array.isArray(value) && value.length) draft[field.id] = value; continue; }
    if (field.type === 'list') {
      const lines = String(value ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
      if (lines.length) draft[field.id] = lines;
      continue;
    }
    if (typeof value === 'string' && value.trim()) draft[field.id] = value.trim();
  }
  return draft;
}

/** Findings by field, errors first: the first one shows under the field. */
export function findingsByField(findings = []) {
  const map = new Map();
  for (const finding of findings) {
    if (!finding.field) continue;
    if (!map.has(finding.field)) map.set(finding.field, finding);
  }
  return map;
}
