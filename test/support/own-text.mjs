// What an author does after `cairn pack new`: write their own text where the scaffold left "Replace with ...".
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function writeOwnText(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (name === '.git') continue;
    if (statSync(path).isDirectory()) { writeOwnText(path); continue; }
    if (!/\.(md|json)$/.test(name)) continue;
    const text = readFileSync(path, 'utf8');
    const own = text.replace(/Replace with |Replace this (body|line) with /g, 'Our text: ').replace(/replace-with-a-/g, 'our-');
    if (own !== text) writeFileSync(path, own);
  }
  return dir;
}
