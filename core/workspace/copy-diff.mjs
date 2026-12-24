// What changed in a copy, as something a person can read: lines added and removed, and one file's change.
// Reads git objects only (two trees), so nothing on the copy or in the person's folder is touched, and no
// diff or conversion program of the repository's own configuration is ever started.
import { redactSecrets } from '../security/secrets.mjs';
import { git } from './copies.mjs';

export const MAX_DIFF_LINES = 1500;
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
 * One file's change between two trees, as lines; secrets masked, long ones cut. `path` is taken literally.
 * `program`: the change marks the file as one that can be run.
 */
export function diffLines(meta, from, to, path, { binary = false } = {}) {
  if (binary) return { lines: [], binary: true, cut: 0, program: false };
  const out = git(meta.root, ['diff', ...PLAIN, '--unified=3', from, to, '--', `:(top,literal)${path}`], { maxBuffer: 64 * 1024 * 1024 });
  const { text, count } = redactSecrets(out);
  const all = text.split('\n');
  const start = all.findIndex((l) => l.startsWith('@@'));
  const head = start < 0 ? all : all.slice(0, start);
  const body = start < 0 ? [] : all.slice(start).filter((l, n, list) => !(n === list.length - 1 && l === ''));
  const lines = body.slice(0, MAX_DIFF_LINES).filter((l) => !l.startsWith('\\ ')).map((l) => (l.startsWith('@@') ? { type: 'gap', text: '' } : { type: l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : 'ctx', text: l.slice(1, 1000) }));
  return { lines: lines[0]?.type === 'gap' ? lines.slice(1) : lines, binary: head.some((l) => l.startsWith('Binary files ')), cut: Math.max(0, body.length - MAX_DIFF_LINES), masked: count, program: head.some((l) => /^new (file )?mode 100755$/.test(l)) };
}
