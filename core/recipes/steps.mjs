// Carries out the steps of a recipe on values already read (core/recipes/run.mjs reads the files). Pure: no
// clock, no network, no disk, no random number, no locale. The same recipe and the same input give the same
// answer on every computer. Whatever is left out of a calculation is counted in `notes`, never silent.
import {
  RecipeError, ZERO, add, cellText, compareDecimals, dayOf, decimalOf, decimalText, divide, isEmpty, multiply, round,
  rowsFromCsv, rowsFromJson, rowsFromJsonLines, rowsFromLines, shown, subtract,
} from './values.mjs';
import { LIMITS, groupsOf } from './model.mjs';

const fail = (message) => { throw new RecipeError(message); };
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const keyOf = (row, fields) => JSON.stringify(fields.map((name) => cellText(row[name])));
const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function needColumns(table, fields, where) {
  const missing = fields.filter((name) => !table.columns.includes(name));
  if (missing.length) fail(`${where}: no column named ${missing.map((name) => shown(name)).join(', ')}. The columns are ${table.columns.slice(0, 30).map((name) => shown(name)).join(', ')}.`);
}
const withColumn = (columns, name) => (columns.includes(name) ? columns : [...columns, name]);

// Two cells in order: numbers by value, text (ISO dates included) by code unit.
function compareCells(a, b) {
  const [x, y] = [decimalOf(a), decimalOf(b)];
  if (x && y) return compareDecimals(x, y);
  // Numbers first, then text: one order for a column that mixes both.
  if (x || y) return x ? -1 : 1;
  return order(cellText(a), cellText(b));
}

function conditionTest(item, ctx, where) {
  const { field, is } = item;
  const value = item.value !== null && typeof item.value === 'object' && !Array.isArray(item.value) ? ctx.inputs[item.value.input] : item.value;
  // An optional input that was not given leaves its condition out, so one recipe serves "all" and "only these".
  if (value === undefined && !is.endsWith('empty')) return () => true;
  if (is === 'empty') return (row) => isEmpty(row[field]);
  if (is === 'not empty') return (row) => !isEmpty(row[field]);
  const same = (cell, wanted) => { const [x, y] = [decimalOf(cell), decimalOf(wanted)]; return x && y ? compareDecimals(x, y) === 0 : cellText(cell) === cellText(wanted); };
  if (is === '=') return (row) => same(row[field], value);
  if (is === '!=') return (row) => !same(row[field], value);
  if (is === 'in') return (row) => value.some((entry) => same(row[field], entry));
  if (is === 'contains') return (row) => cellText(row[field]).includes(cellText(value));
  if (is === 'starts with') return (row) => cellText(row[field]).startsWith(cellText(value));
  if (is === 'ends with') return (row) => cellText(row[field]).endsWith(cellText(value));
  if (is === 'matches') { const pattern = new RegExp(value, 'u'); return (row) => pattern.test(cellText(row[field])); }
  const wantedNumber = decimalOf(value);
  const wantedDay = wantedNumber ? null : dayOf(value);
  if (!wantedNumber && wantedDay === null) fail(`${where}: "${is}" needs a number or a date, not ${shown(value)}.`);
  return (row, number) => {
    if (isEmpty(row[field])) { ctx.note(`${where}: {n} with an empty ${shown(field)} left out`); return null; }
    const cell = wantedNumber ? decimalOf(row[field]) : dayOf(row[field]);
    if (cell === null) fail(`${where}: row ${number}, ${shown(field)} is ${shown(row[field])}, not a ${wantedNumber ? 'number' : 'date'}.`);
    const result = wantedNumber ? compareDecimals(cell, wantedNumber) : cell - wantedDay;
    return is === '>' ? result > 0 : is === '>=' ? result >= 0 : is === '<' ? result < 0 : result <= 0;
  };
}

function filter(table, step, ctx, where, keep) {
  needColumns(table, step.where.map(({ field }) => field), where);
  const tests = step.where.map((item) => conditionTest(item, ctx, where));
  // `null` (an empty cell that cannot be compared) neither matches "keep" nor "drop".
  return { ...table, rows: table.rows.filter((row, index) => {
    const results = tests.map((test) => test(row, index + 1));
    if (results.includes(null)) return !keep;
    return results.every(Boolean) === keep;
  }) };
}

const numberCell = (row, field, number, where) => {
  const value = decimalOf(row[field]);
  if (!value) fail(`${where}: row ${number}, ${shown(field)} is ${shown(row[field])}, not a number.`);
  return value;
};

const RUN = {
  read(step, table, ctx, where) {
    const source = step.from === undefined ? ctx.data[step.data] : ctx.sources[step.from];
    if (source === undefined) fail(`${where}: the input "${step.from}" was not given.`);
    const name = step.from === undefined ? step.data : step.from;
    const options = { where: `"${name}"`, delimiter: step.delimiter, decimal: step.decimal, at: step.at };
    const read = { csv: rowsFromCsv, json: rowsFromJson, jsonl: rowsFromJsonLines, lines: rowsFromLines }[step.as](source, options);
    ctx.read.push({ name, rows: read.rows.length });
    return read;
  },
  match(step, table, ctx, where) {
    const field = step.field ?? 'text';
    needColumns(table, [field], where);
    const pattern = new RegExp(step.pattern, 'u');
    const names = groupsOf(step.pattern);
    const rows = [];
    for (const row of table.rows) {
      const found = pattern.exec(cellText(row[field]));
      if (!found) continue;
      const next = Object.assign(Object.create(null), row);
      for (const name of names) next[name] = found.groups[name] ?? '';
      rows.push(next);
    }
    return { columns: names.reduce(withColumn, table.columns), rows };
  },
  keep: (step, table, ctx, where) => filter(table, step, ctx, where, true),
  drop: (step, table, ctx, where) => filter(table, step, ctx, where, false),
  calculate(step, table, ctx, where) {
    needColumns(table, step.of.filter((item) => typeof item === 'string'), where);
    const fixed = step.of.map((item) => (typeof item === 'string' ? null : typeof item === 'object' ? ctx.inputs[item.input] : item));
    step.of.forEach((item, index) => { if (typeof item === 'object' && fixed[index] === undefined) fail(`${where}: the input "${item.input}" was not given.`); });
    const rows = table.rows.map((row, index) => {
      const next = Object.assign(Object.create(null), row);
      const cells = step.of.map((item, at) => (typeof item === 'string' ? row[item] : fixed[at]));
      next[step.field] = '';
      if (cells.some(isEmpty)) { ctx.note(`${where}: {n} with an empty cell, ${shown(step.field)} left empty`); return next; }
      if (step.op === 'days between') {
        const days = cells.map((cell) => { const day = dayOf(cell); if (day === null) fail(`${where}: row ${index + 1}, ${shown(cell)} is not a date.`); return day; });
        next[step.field] = String(days[1] - days[0]);
        return next;
      }
      const numbers = cells.map((cell) => decimalOf(cell) ?? fail(`${where}: row ${index + 1}, ${shown(cell)} is not a number.`));
      let result;
      if (step.op === 'divide') {
        if (numbers[1].n === 0n) { ctx.note(`${where}: {n} divided by zero, ${shown(step.field)} left empty`); return next; }
        result = divide(numbers[0], numbers[1], step.round ?? 6);
      } else result = numbers.slice(1).reduce({ add, subtract, multiply }[step.op], numbers[0]);
      next[step.field] = decimalText(step.round === undefined ? result : round(result, step.round));
      return next;
    });
    return { columns: withColumn(table.columns, step.field), rows };
  },
  lookup(step, table, ctx, where) {
    const other = ctx.saved[step.in];
    needColumns(table, step.on, where);
    needColumns(other, [...step.on, ...step.take], `${where}, in "${step.in}"`);
    const index = new Map();
    for (const row of other.rows) {
      const key = keyOf(row, step.on);
      if (index.has(key)) fail(`${where}: "${step.in}" has ${step.on.map((name) => shown(row[name])).join(', ')} twice, so the answer would depend on which one is used.`);
      index.set(key, row);
    }
    const rows = [];
    table.rows.forEach((row, at) => {
      const found = index.get(keyOf(row, step.on));
      if (!found) {
        const wanted = step.on.map((name) => shown(row[name])).join(', ');
        if ((step.missing ?? 'fail') === 'fail') fail(`${where}: row ${at + 1}, ${wanted} is not in "${step.in}".`);
        ctx.note(`${where}: {n} not found in "${step.in}"${step.missing === 'drop' ? ' left out' : ', left empty'}`);
        if (step.missing === 'drop') return;
      }
      const next = Object.assign(Object.create(null), row);
      for (const name of step.take) next[name] = found ? found[name] : '';
      rows.push(next);
    });
    return { columns: step.take.reduce(withColumn, table.columns), rows };
  },
  group(step, table, ctx, where) {
    const by = step.by ?? [];
    const kinds = ['sum', 'average', 'min', 'max'].flatMap((kind) => Object.entries(step[kind] ?? {}).map(([name, field]) => ({ kind, name, field })));
    needColumns(table, [...by, ...kinds.map(({ field }) => field)], where);
    const groups = new Map();
    // One total over nothing is still an answer: a count of 0.
    if (!by.length) groups.set('[]', { row: null, count: 0, values: kinds.map(() => ({ total: ZERO, count: 0, best: null })) });
    table.rows.forEach((row, index) => {
      const key = keyOf(row, by);
      if (!groups.has(key)) groups.set(key, { row, count: 0, values: kinds.map(() => ({ total: ZERO, count: 0, best: null })) });
      const group = groups.get(key);
      group.count += 1;
      kinds.forEach(({ kind, field }, at) => {
        if (isEmpty(row[field])) { ctx.note(`${where}: {n} with an empty ${shown(field)} left out of the ${kind}`); return; }
        const value = group.values[at];
        value.count += 1;
        if (kind === 'sum' || kind === 'average') value.total = add(value.total, numberCell(row, field, index + 1, where));
        // The smallest and largest work on numbers or on dates; a mix stops the recipe.
        else {
          const number = decimalOf(row[field]);
          const day = number ? null : dayOf(row[field]);
          if (!number && day === null) fail(`${where}: row ${index + 1}, ${shown(field)} is ${shown(row[field])}, not a number or a date.`);
          if (value.best && Boolean(value.best.number) !== Boolean(number)) fail(`${where}: ${shown(field)} mixes numbers and dates.`);
          const against = value.best ? (number ? compareDecimals(number, value.best.number) : order(cellText(row[field]).trim(), value.best.text)) : null;
          if (against === null || (kind === 'min' ? against < 0 : against > 0)) value.best = { number, text: cellText(row[field]).trim() };
        }
      });
    });
    const rows = [...groups.values()].map((group) => {
      const next = Object.create(null);
      for (const name of by) next[name] = group.row[name];
      if (step.count !== undefined) next[step.count] = String(group.count);
      kinds.forEach(({ kind, name }, at) => {
        const value = group.values[at];
        if (kind === 'sum') next[name] = decimalText(step.round === undefined ? value.total : round(value.total, step.round));
        else if (kind === 'average') next[name] = value.count ? decimalText(divide(value.total, { n: BigInt(value.count), s: 0 }, step.round ?? 6)) : '';
        else next[name] = value.best ? (value.best.number ? decimalText(value.best.number) : value.best.text) : '';
      });
      return next;
    });
    return { columns: [...by, ...(step.count === undefined ? [] : [step.count]), ...kinds.map(({ name }) => name)], rows };
  },
  compare(step, table, ctx, where) {
    const older = ctx.saved[step.with];
    needColumns(table, step.on, where);
    needColumns(older, step.on, `${where}, in "${step.with}"`);
    const fields = step.fields ?? table.columns.filter((name) => older.columns.includes(name) && !step.on.includes(name));
    needColumns(table, fields, where);
    needColumns(older, fields, `${where}, in "${step.with}"`);
    const indexed = (rows, label) => {
      const index = new Map();
      for (const row of rows) {
        const key = keyOf(row, step.on);
        if (index.has(key)) fail(`${where}: ${label} has ${step.on.map((name) => shown(row[name])).join(', ')} twice, so rows cannot be paired.`);
        index.set(key, row);
      }
      return index;
    };
    const [before, after] = [indexed(older.rows, `"${step.with}"`), indexed(table.rows, 'the newer list')];
    const rows = [];
    const put = (change, row, field, old, now) => {
      const next = Object.assign(Object.create(null), { change });
      for (const name of step.on) next[name] = row[name];
      rows.push(Object.assign(next, { field, before: old, after: now }));
    };
    for (const [key, row] of after) {
      const old = before.get(key);
      if (!old) { put('added', row, '', '', ''); continue; }
      for (const name of fields) {
        const [x, y] = [decimalOf(old[name]), decimalOf(row[name])];
        if (x && y ? compareDecimals(x, y) !== 0 : cellText(old[name]) !== cellText(row[name])) put('changed', row, name, old[name], row[name]);
      }
    }
    for (const [key, row] of before) if (!after.has(key)) put('removed', row, '', '', '');
    return { columns: ['change', ...step.on, 'field', 'before', 'after'], rows };
  },
  unique(step, table, ctx, where) {
    const by = step.by ?? table.columns;
    needColumns(table, by, where);
    const seen = new Set();
    return { ...table, rows: table.rows.filter((row) => { const key = keyOf(row, by); if (seen.has(key)) return false; seen.add(key); return true; }) };
  },
  sort(step, table, ctx, where) {
    needColumns(table, step.by, where);
    const sign = step.order === 'down' ? -1 : 1;
    // Empty cells go last in both orders; equal rows keep the order they came in.
    return { ...table, rows: [...table.rows].sort((a, b) => {
      for (const name of step.by) {
        const [x, y] = [isEmpty(a[name]), isEmpty(b[name])];
        if (x || y) { if (x !== y) return x ? 1 : -1; continue; }
        const result = compareCells(a[name], b[name]);
        if (result) return sign * result;
      }
      return 0;
    }) };
  },
  first(step, table, ctx, where) {
    const count = typeof step.count === 'object' ? Number(ctx.inputs[step.count.input]) : step.count;
    if (!Number.isInteger(count) || count < 0) fail(`${where}: the count must be a whole number.`);
    return { ...table, rows: table.rows.slice(0, count) };
  },
  columns(step, table, ctx, where) {
    needColumns(table, step.keep, where);
    const name = (field) => step.rename?.[field] ?? field;
    const columns = step.keep.map(name);
    if (new Set(columns).size !== columns.length) fail(`${where} makes two columns with the same name.`);
    return { columns, rows: table.rows.map((row) => { const next = Object.create(null); for (const field of step.keep) next[name(field)] = row[field]; return next; }) };
  },
};

const MAX_CELL = 300;
const oneLine = (value) => { const text = cellText(value).replace(/\s+/g, ' ').trim(); return text.length > MAX_CELL ? `${text.slice(0, MAX_CELL - 1)}…` : text; };
const csvCell = (value) => { const text = cellText(value); return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text; };

function written(recipe, table, ctx) {
  const { as = 'table', text, empty, limit = 50 } = recipe.output ?? {};
  const count = table.rows.length;
  const fill = (template) => template.replace(/\{([^{}]*)\}/g, (_, hole) => {
    if (hole === 'count') return String(count);
    if (hole.startsWith('input.')) return oneLine(ctx.inputs[hole.slice(6)] ?? '');
    const field = hole.slice(4);
    if (!table.columns.includes(field)) fail(`The output text names the column ${shown(field)}, which the last step does not give.`);
    return count ? oneLine(table.rows[0][field]) : '';
  });
  if (!count && empty) return { text: fill(empty), shown: 0 };
  const parts = text ? [fill(text)] : [];
  const rows = as === 'text' ? [] : table.rows.slice(0, limit);
  if (as === 'table' && rows.length) {
    const line = (cells) => `| ${cells.map((cell) => oneLine(cell).replaceAll('|', '\\|')).join(' | ')} |`;
    parts.push([line(table.columns), `|${table.columns.map(() => '---').join('|')}|`, ...rows.map((row) => line(table.columns.map((name) => row[name])))].join('\n'));
  } else if (as === 'csv') parts.push([table.columns, ...rows.map((row) => table.columns.map((name) => row[name]))].map((cells) => cells.map(csvCell).join(',')).join('\n'));
  else if (as === 'json') parts.push(JSON.stringify(rows));
  if (!parts.length) parts.push('No rows.');
  if (as !== 'text' && count > rows.length) parts.push(`${plural(count - rows.length, 'more row')} not shown.`);
  return { text: parts.join('\n\n'), shown: rows.length };
}

/**
 * Runs `recipe` (checked by recipeProblems). `inputs` holds the values, `sources` the text of each file or
 * text input a step reads, `data` the text of each file of the pack.
 * @returns {{text, count, shown, columns, rows, notes: string[], read: Array<{name, rows}>}} `rows` are the rows shown
 */
export function runSteps(recipe, { inputs = {}, sources = {}, data = {} } = {}) {
  const counts = new Map();
  const ctx = {
    inputs, sources, data, saved: Object.create(null), read: [],
    note: (message) => counts.set(message, (counts.get(message) ?? 0) + 1),
  };
  let table = null;
  recipe.steps.forEach((step, index) => {
    const where = `Step ${index + 1} (${step.do})`;
    const from = step.use === undefined ? table : ctx.saved[step.use];
    table = RUN[step.do](step, from, ctx, where);
    if (step.save !== undefined) ctx.saved[step.save] = table;
  });
  const out = written(recipe, table, ctx);
  return {
    text: out.text, count: table.rows.length, shown: out.shown, columns: table.columns,
    rows: table.rows.slice(0, recipe.output?.limit ?? Math.min(50, LIMITS.outputRows)),
    notes: [...counts].map(([message, count]) => `${message.replace('{n}', plural(count, 'row'))}.`), read: ctx.read,
  };
}
