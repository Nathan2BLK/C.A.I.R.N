// Values a recipe works on: rows of cells, read from CSV, JSON or lines, and exact decimal numbers.
// Everything here is pure and strict. A recipe's answer is trusted because it is fixed, so a value that cannot
// be read stops the recipe with the row and the column; it is never skipped or guessed.
import { parseJson } from '../fs/json.mjs';
import { unsafeKey } from '../security/safe-keys.mjs';

export class RecipeError extends Error {
  constructor(message) { super(message); this.name = 'RecipeError'; }
}
const fail = (message) => { throw new RecipeError(message); };

export const MAX_ROWS = 200_000;
export const MAX_COLUMNS = 200;
const MAX_DIGITS = 40;

const shown = (value, max = 40) => { const text = String(value ?? '').replace(/\s+/g, ' '); return `"${text.length > max ? `${text.slice(0, max - 1)}…` : text}"`; };

// ---------------------------------------------------------------- numbers
// { n, s } is n / 10^s with a BigInt n: sums and products are exact (0.1 + 0.2 is 0.3), on every machine.

const DECIMAL = /^([+-]?)(\d+)(?:\.(\d+))?$/;
/** The exact decimal a cell holds, or null when it is not a plain number. */
export function decimalOf(value) {
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  const match = DECIMAL.exec(String(value ?? '').trim());
  if (!match) return null;
  const [, sign, whole, fraction = ''] = match;
  if (whole.length + fraction.length > MAX_DIGITS) return null;
  const n = BigInt(whole + fraction);
  return { n: sign === '-' ? -n : n, s: fraction.length };
}
const scaled = (value, s) => value.n * 10n ** BigInt(s - value.s);
const both = (a, b) => { const s = Math.max(a.s, b.s); return [scaled(a, s), scaled(b, s), s]; };
export const ZERO = Object.freeze({ n: 0n, s: 0 });
export const add = (a, b) => { const [x, y, s] = both(a, b); return { n: x + y, s }; };
export const subtract = (a, b) => { const [x, y, s] = both(a, b); return { n: x - y, s }; };
export const multiply = (a, b) => ({ n: a.n * b.n, s: a.s + b.s });
export const compareDecimals = (a, b) => { const [x, y] = both(a, b); return x < y ? -1 : x > y ? 1 : 0; };
// Integer division rounded half away from zero, the rounding people do by hand.
const divideRounded = (a, b) => {
  const negative = (a < 0n) !== (b < 0n);
  const [x, y] = [a < 0n ? -a : a, b < 0n ? -b : b];
  const result = (2n * x + y) / (2n * y);
  return negative ? -result : result;
};
/** a / b with `places` decimals; b must not be zero. */
export const divide = (a, b, places) => { const [x, y] = both(a, b); return { n: divideRounded(x * 10n ** BigInt(places), y), s: places }; };
export const round = (a, places) => (a.s <= places ? a : { n: divideRounded(a.n, 10n ** BigInt(a.s - places)), s: places });
/** The shortest text of a decimal: no trailing zeros, no exponent. */
export function decimalText({ n, s }) {
  const digits = (n < 0n ? -n : n).toString().padStart(s + 1, '0');
  const whole = s ? digits.slice(0, -s) : digits;
  const fraction = s ? digits.slice(-s).replace(/0+$/, '') : '';
  const text = fraction ? `${whole}.${fraction}` : whole;
  return n < 0n ? `-${text}` : text;
}

// ---------------------------------------------------------------- dates
const DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/;
/** The day number of an ISO date (its time of day is ignored), or null when it is not a real date. */
export function dayOf(value) {
  const match = DATE.exec(String(value ?? '').trim());
  if (!match) return null;
  const [year, month, day] = match.slice(1, 4).map(Number);
  const at = Date.UTC(year, month - 1, day);
  const back = new Date(at);
  return back.getUTCMonth() === month - 1 && back.getUTCDate() === day ? at / 86_400_000 : null;
}

// ---------------------------------------------------------------- rows
export const cellText = (value) => (value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value));
export const isEmpty = (value) => cellText(value).trim() === '';

function checkColumns(columns, where) {
  if (columns.length > MAX_COLUMNS) fail(`${where} has ${columns.length} columns; the limit is ${MAX_COLUMNS}.`);
  const seen = new Set();
  for (const name of columns) {
    if (!name) fail(`${where} has a column without a name.`);
    if (unsafeKey(name)) fail(`${where} has a column named ${shown(name)}, which is refused.`);
    if (seen.has(name)) fail(`${where} has two columns named ${shown(name)}.`);
    seen.add(name);
  }
}
const tooMany = (count, where) => { if (count > MAX_ROWS) fail(`${where} has more than ${MAX_ROWS} rows.`); };
const newRow = () => Object.create(null);

// RFC 4180: quoted cells may hold the separator, line breaks and doubled quotes. Yields [cells, line number].
function* csvRecords(text, delimiter, where) {
  let cells = [];
  let cell = '';
  let quoted = false;
  let wasQuoted = false;
  let line = 1;
  let start = 1;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') { cell += '"'; index += 1; } else quoted = false;
      } else { if (char === '\n') line += 1; cell += char; }
      continue;
    }
    if (char === '"' && cell === '' && !wasQuoted) { quoted = true; wasQuoted = true; continue; }
    if (char === delimiter) { cells.push(cell); cell = ''; wasQuoted = false; continue; }
    if (char === '\r' && text[index + 1] === '\n') continue;
    if (char === '\n') {
      cells.push(cell);
      yield [cells, start, wasQuoted];
      cells = []; cell = ''; wasQuoted = false; line += 1; start = line;
      continue;
    }
    if (wasQuoted) fail(`${where}, line ${line}: text after a closing quote.`);
    cell += char;
  }
  if (quoted) fail(`${where}: the quoted cell that starts at line ${start} is never closed.`);
  if (cell !== '' || cells.length || wasQuoted) { cells.push(cell); yield [cells, start, wasQuoted]; }
}

export function rowsFromCsv(text, { delimiter = ',', decimal = '.', where = 'The CSV' } = {}) {
  let columns = null;
  const rows = [];
  for (const [cells, line, wasQuoted] of csvRecords(text, delimiter, where)) {
    if (cells.length === 1 && cells[0].trim() === '' && !wasQuoted) continue; // an empty line
    if (!columns) { columns = cells.map((name) => name.trim()); checkColumns(columns, where); continue; }
    if (cells.length !== columns.length) fail(`${where}, line ${line}: ${cells.length} cells, but the header has ${columns.length}.`);
    const row = newRow();
    columns.forEach((name, index) => {
      const value = cells[index].trim();
      row[name] = decimal === ',' && /^[+-]?\d+,\d+$/.test(value) ? value.replace(',', '.') : value;
    });
    rows.push(row);
    tooMany(rows.length, where);
  }
  if (!columns) fail(`${where} is empty: a header line is needed.`);
  return { columns, rows };
}

function rowsFromObjects(list, where) {
  tooMany(list.length, where);
  const columns = [];
  const seen = new Set();
  const rows = list.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail(`${where}: item ${index + 1} is not an object.`);
    const row = newRow();
    for (const [name, value] of Object.entries(item)) {
      if (!seen.has(name)) { seen.add(name); columns.push(name); }
      row[name] = value !== null && typeof value === 'object' ? JSON.stringify(value) : value;
    }
    return row;
  });
  checkColumns(columns, where);
  for (const row of rows) for (const name of columns) if (!(name in row)) row[name] = '';
  return { columns, rows };
}

// A JSON number with more digits than a computer number holds is kept as it is written, so it stays exact.
const exactNumber = (key, value, context) => (typeof value === 'number' && context?.source && !/e/i.test(context.source) && String(value) !== context.source ? context.source : value);

export function rowsFromJson(text, { at = '', where = 'The JSON' } = {}) {
  let value;
  try { value = parseJson(text, exactNumber); } catch (error) { fail(`${where} is not valid JSON: ${String(error.message).slice(0, 120)}`); }
  for (const part of at ? at.split('.') : []) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) fail(`${where} has nothing at "${at}".`);
    value = value[part];
  }
  if (!Array.isArray(value)) {
    if (!value || typeof value !== 'object') fail(`${where} must hold a list of objects${at ? ` at "${at}"` : ''}.`);
    value = [value];
  }
  return rowsFromObjects(value, where);
}

export function rowsFromJsonLines(text, { where = 'The JSON lines' } = {}) {
  const list = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (!line.trim()) return;
    try { list.push(parseJson(line, exactNumber)); } catch { fail(`${where}, line ${index + 1}: not valid JSON.`); }
  });
  return rowsFromObjects(list, where);
}

export function rowsFromLines(text, { where = 'The text' } = {}) {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  tooMany(lines.length, where);
  return { columns: ['line', 'text'], rows: lines.map((value, index) => Object.assign(newRow(), { line: index + 1, text: value })) };
}
export { shown };
