import { isUuidv7 } from './id.mjs';

export const NOTE_TYPES = [
  'decision', 'gotcha', 'concept', 'reference', 'procedure', 'system', 'team',
  'person', 'topic', 'work-item', 'workstream', 'source', 'daily',
];

const REQUIRED = ['id', 'type', 'summary', 'owner', 'origin', 'visibility', 'classification', 'privacy'];
const ENUMS = {
  type: NOTE_TYPES,
  visibility: ['personal', 'team', 'department'],
  classification: ['public', 'internal', 'confidential', 'restricted'],
  privacy: ['green', 'orange', 'red'],
};

// Exported so the Obsidian baseline generator derives its property list from the same schema.
export const REQUIRED_PROPERTIES = Object.freeze([...REQUIRED]);

export function validateNote(props) {
  const findings = [];
  const add = (code, field, severity = 'error') => findings.push({ code, severity, field });

  for (const field of REQUIRED) {
    if (props?.[field] === undefined || props[field] === null || props[field] === '') add('MISSING_REQUIRED', field);
  }
  for (const [field, values] of Object.entries(ENUMS)) {
    if (props?.[field] !== undefined && !values.includes(props[field])) add('INVALID_ENUM', field);
  }
  if (props?.id !== undefined && !isUuidv7(props.id)) add('INVALID_UUIDV7', 'id');
  if (typeof props?.summary === 'string' && (props.summary.length < 40 || props.summary.length > 200)) {
    add('INVALID_SUMMARY_LENGTH', 'summary');
  }
  for (const field of ['owner', 'origin']) {
    if (props?.[field] !== undefined && (typeof props[field] !== 'string' || props[field].length === 0)) {
      add('INVALID_STRING', field);
    }
  }

  return findings;
}
