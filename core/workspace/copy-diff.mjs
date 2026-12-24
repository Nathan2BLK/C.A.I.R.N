// What changed in a copy, as something a person can read: lines added and removed, and one file's change.
// Reads git objects only (two trees), so nothing on the copy or in the person's folder is touched, and no
// diff or conversion program of the repository's own configuration is ever started.
import { redactSecrets } from '../security/secrets.mjs';
import { showHidden } from '../../hub/ui/lib/visible-text.mjs';
import { git } from './copies.mjs';

export const MAX_DIFF_LINES = 1500;
export const MAX_LINE = 2000;
const PLAIN = ['--no-renames', '--no-ext-diff', '--no-textconv', '--no-color'];

/** Lines added and removed per file (null for a binary one). */
export function lineCounts(meta, from, to) {
  const counts = new Map();
  for (const row of git(meta.root, ['diff', ...PLAIN, '--numstat', '-z', from, to], { maxBuffer: 256 * 1024 * 1024 }).split('\0')) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(row);
    if (match) counts.set(match[3], match[1] === '-' ? { add: null, del: null, binary: true } : { add: Number(match[1]), del: Number(match[2]) });
  }
  return counts;
}

/**
 * One file's change between two trees, as lines; secrets masked. `path` is taken literally. Whatever is not
 * shown is said: `cut` lines left out, `more` characters missing at the end of a line (`long` counts those
 * lines), `hidden` characters written as their code, `endings` when line endings are mixed. `program`: the
 * change marks the file as one that can be run.
 */
export function diffLines(meta, from, to, path, { binary = false } = {}) {
  if (binary) return { lines: [], binary: true, cut: 0, program: false };
  const out = git(meta.root, ['diff', ...PLAIN, '--unified=3', from, to, '--', `:(top,literal)${path}`], { maxBuffer: 64 * 1024 * 1024 });
  const { text, count } = redactSecrets(out);
  const all = text.split('\n');
  const start = all.findIndex((l) => l.startsWith('@@'));
  const head = start < 0 ? all : all.slice(0, start);
  const body = start < 0 ? [] : all.slice(start).filter((l, n, list) => !(n === list.length - 1 && l === ''));
  let hidden = 0; let long = 0;
  const endings = new Set();
  const lines = [];
  for (const [n, row] of body.entries()) {
    if (row.startsWith('\\ ')) continue;
    if (row.startsWith('@@')) { if (n < MAX_DIFF_LINES) lines.push({ type: 'gap', text: '' }); continue; }
    // A line ending is not content, but a file that mixes them is said. The last line may have none.
    const crlf = row.endsWith('\r');
    if (!body[n + 1]?.startsWith('\\ ')) endings.add(crlf);
    const shown = showHidden(crlf ? row.slice(1, -1) : row.slice(1));
    hidden += shown.count;
    const more = Math.max(0, shown.text.length - MAX_LINE);
    if (more) long += 1;
    if (n < MAX_DIFF_LINES) lines.push({ type: row[0] === '+' ? 'add' : row[0] === '-' ? 'del' : 'ctx', text: more ? shown.text.slice(0, MAX_LINE) : shown.text, ...(more ? { more } : {}) });
  }
  return { lines: lines[0]?.type === 'gap' ? lines.slice(1) : lines, binary: head.some((l) => l.startsWith('Binary files ')), cut: Math.max(0, body.length - MAX_DIFF_LINES), masked: count, hidden, long, endings: endings.size > 1, program: head.some((l) => /^new (file )?mode 100755$/.test(l)) };
}
