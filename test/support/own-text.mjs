// What an author does after `cairn pack new`: write their own text where the scaffold left "Replace with ...".
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function writeOwnText(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) { writeOwnText(path); continue; }
    if (!entry.isFile() || !/\.(md|json)$/.test(entry.name)) continue;
    const text = readFileSync(path, 'utf8');
    const own = text.replace(/Replace with |Replace this (body|line) with /g, 'Our text: ').replace(/replace-with-a-/g, 'our-');
    if (own !== text) writeFileSync(path, own);
  }
  return dir;
}
