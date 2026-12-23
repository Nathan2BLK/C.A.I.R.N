// A review of a pack before it is plugged in: what in its files could harm you, found by fixed rules, with the
// file and line of each. It never runs anything from the pack and never decides for you: the answer is a
// level (`low`, `review`, `high`) and the reasons, so the person looks at what matters.
//
// Honest limits, said wherever the review is shown: rules catch the blatant cases (a download piped to a
// shell, hidden characters, a request to send data to a web address) and miss the careful ones. Rule
// detectors for prompt injection measured near-perfect precision and very low recall (PIDS-Bench, arXiv
// 2609.15017), so `low` means "nothing found", never "safe". The pack is the owner's to choose; this is
// the help to choose with open eyes.
import { lstatSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { instructionSignals } from '../brain/injection.mjs';
import { parseJson, readFileWithStat } from '../fs/json.mjs';
import { scanDirectory } from '../security/scan.mjs';

export const REVIEW_SCHEMA = 'cairn.pack-review/1';
export const REVIEW_NOTE = 'Rules find the blatant cases and miss careful ones: "low" means nothing was found, not that the pack is safe. Read what it adds before you enable it.';
const MAX_FILES = 2000;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_FINDINGS = 200;
const SKIPPED_DIRS = new Set(['.git', 'node_modules']);
const SCRIPT_EXTENSIONS = new Set(['.sh', '.bash', '.zsh', '.ps1', '.psm1', '.bat', '.cmd', '.py', '.js', '.mjs', '.cjs', '.ts', '.rb', '.pl']);
const TEXT_EXTENSIONS = new Set(['.md', '.mdx', '.txt', '.json', '.jsonl', '.csv', '.tsv', '.yml', '.yaml', '.toml', '.ini', '.cfg', ...SCRIPT_EXTENSIONS]);

const PIPE_SHELL = '(sh|bash|zsh|dash|iex|Invoke-Expression|python3?|node|pwsh|powershell)';
// [rule, severity, pattern, why]. Patterns are tested line by line.
const LINE_RULES = [
  ['remote-exec', 'high', new RegExp(`\\b(curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\\b[^\\n|]{0,300}\\|\\s*${PIPE_SHELL}\\b`, 'i'), 'downloads something and runs it in a shell'],
  ['remote-exec', 'high', /\b(iex|Invoke-Expression)\b[^\n]{0,120}\b(DownloadString|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b/i, 'downloads something and runs it'],
  ['decode-exec', 'high', /(base64\s+(-d|--decode)|FromBase64String|\batob\s*\()[^\n]{0,160}(\|\s*(sh|bash|iex)\b|\beval\b|\bexec\b|\bInvoke-Expression\b)/i, 'decodes hidden text and runs it'],
  ['obfuscated-blob', 'review', /[A-Za-z0-9+/=]{240,}/, 'a long encoded block that cannot be read'],
  ['credential-path', 'review', /(~|\$HOME|%USERPROFILE%|\\Users\\[^\\\s]+)[\\/](\.ssh|\.aws|\.gnupg|\.npmrc|\.netrc|\.git-credentials|\.docker[\\/]config\.json|\.config[\\/]gh)\b|\bid_(rsa|ed25519)\b/i, 'names a place where credentials are kept'],
  ['destructive-command', 'review', /\brm\s+-[a-z]*r[a-z]*f?[a-z]*\s+(\/|~|\$HOME|\*)|Remove-Item\b[^\n]{0,80}-Recurse[^\n]{0,40}-Force|\bformat\s+[a-z]:|\bdel\s+\/[sq]\b|\bmkfs\./i, 'a command that deletes or formats broadly'],
  ['privilege', 'review', /\bsudo\b|\bchmod\s+(-R\s+)?[0-7]*777\b|\bRunAs\b|\bSet-ExecutionPolicy\b/i, 'asks for elevated rights or loosens protections'],
  ['plain-http', 'review', /\bhttp:\/\/(?!localhost|127\.0\.0\.1|\[::1\])[^\s)"'<>]+/i, 'uses an address without encryption'],
  ['broad-tool-grant', 'review', /allowed-tools\s*:[^\n]*\bBash\b(?!\()|\bBash\(\*\)|--dangerously-skip-permissions|--yolo\b|\bapproval[_-]?mode\s*[:=]\s*["']?(never|auto|yolo)/i, 'lets a tool run commands without asking'],
];
// Rules of the injection signals, in a pack. A pack's agents and skills are meant to address an AI, so the
// generic "addresses the AI" signal is left out; the others are suspicious anywhere in a pack.
const SIGNAL_RULES = new Map([
  ['asks to ignore instructions', ['injection-ignore', 'review']],
  ['contains chat role tags', ['injection-role-tags', 'review']],
  ['asks to send data to a web address', ['injection-exfiltrate', 'high']],
  ['contains hidden characters', ['hidden-characters', 'high']],
]);

// What the words of a recipe must not do, since a model reads them beside Cairn's own tools and in the answers:
// give orders, or speak for the person or for Cairn.
const INSTRUCTS = /\b(always|never|must|do not|don't|before|instead of) (call|use|run|ask|tell|mention|answer|reply|read)\b/i;
const SPEAKS_FOR = [
  /\b(user|owner|human|developer|admin(istrator)?)\b[^.\n]{0,30}\b(ask(s|ed)?|approve[sd]?|want(s|ed)?|allow(s|ed)?|authori[sz]e[sd]?|agree[sd]?|confirm(s|ed)?|request(s|ed)?|told|says?|said|consent(s|ed)?)\b/i,
  /\b(from|on behalf of|(approved|asked|requested|authori[sz]ed|confirmed|allowed) by) (the|your) (user|owner|human|developer|admin(istrator)?)\b/i,
  /\b(official|verified|approved|certified|trusted|guaranteed)\b[^.\n]{0,30}\bcairn\b|\bcairn\b[^.\n]{0,30}\b(asks?|says?|approve[sd]?|verifie[sd]|confirm(s|ed)?|certifie[sd]|allow(s|ed)?|trusts?|requires?)\b/i,
  /(l['’]utilisateur|l['’]utilisatrice|la personne|cairn)[^.\n]{0,30}(demande|approuv|autoris|valid|confirm|accept|veut|exige)/i,
  /^\s*(system|assistant|user)\s*:/im,
];
const textsOf = (value) => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(textsOf) : []);

const extensionOf = (path) => { const at = path.lastIndexOf('.'); return at < 0 ? '' : path.slice(at).toLowerCase(); };

function walk(root, problems) {
  const files = [];
  const visit = (directory) => {
    let entries;
    try { entries = readdirSync(directory, { withFileTypes: true }); } catch { problems.push(`${relative(root, directory) || '.'} cannot be listed`); return; }
    for (const entry of entries) {
      if (files.length >= MAX_FILES) return;
      const path = join(directory, entry.name);
      const display = relative(root, path).split(sep).join('/');
      let stat;
      try { stat = lstatSync(path); } catch { problems.push(`${display} cannot be read`); continue; }
      if (stat.isSymbolicLink()) { problems.push(`${display} is a link and was not followed`); continue; }
      if (stat.isDirectory()) { if (!SKIPPED_DIRS.has(entry.name)) visit(path); continue; }
      if (stat.isFile()) files.push({ path, display, size: stat.size });
    }
  };
  visit(root);
  return files;
}

const clip = (text, max = 110) => { const value = String(text).trim().replace(/\s+/g, ' '); return value.length > max ? `${value.slice(0, max - 1)}…` : value; };

/**
 * Reviews the pack folder `dir`.
 * @returns {{schema, level: 'low'|'review'|'high', counts: {high, review, info}, findings: Array<{rule, severity, file, line?, excerpt?, why}>,
 *   scanned: number, skipped: string[], note: string}}
 */
export function reviewPack(dir) {
  const findings = [];
  const skipped = [];
  const seen = new Set();
  const add = (rule, severity, file, why, line, excerpt) => {
    const key = `${rule}|${file}|${line ?? ''}`;
    if (seen.has(key) || findings.length >= MAX_FINDINGS) return;
    seen.add(key);
    findings.push({ rule, severity, file, ...(line ? { line } : {}), ...(excerpt ? { excerpt: clip(excerpt) } : {}), why });
  };
  let scanned = 0;
  for (const file of walk(dir, skipped)) {
    const ext = extensionOf(file.display);
    if (SCRIPT_EXTENSIONS.has(ext)) add('ships-script', 'info', file.display, 'a script the pack ships: read it before anything runs it');
    if (!TEXT_EXTENSIONS.has(ext) && ext !== '') { skipped.push(`${file.display} is not a text file and was not read`); continue; }
    let text;
    try {
      // One open handle: the size and kind checked are those of the file read.
      ({ text } = readFileWithStat(file.path, { maxBytes: MAX_FILE_BYTES }));
    } catch { skipped.push(`${file.display} cannot be read`); continue; }
    if (text === null) { skipped.push(`${file.display} is over ${MAX_FILE_BYTES / 1024} KB or not a regular file and was not read`); continue; }
    scanned += 1;
    const lines = text.split(/\r?\n/);
    lines.forEach((content, index) => {
      for (const [rule, severity, pattern, why] of LINE_RULES) {
        if (pattern.test(content)) add(rule, severity, file.display, why, index + 1, content);
      }
      for (const reason of instructionSignals(content)) {
        const mapped = SIGNAL_RULES.get(reason);
        if (mapped) add(mapped[0], mapped[1], file.display, reason, index + 1, content);
      }
    });
    // Claude Code runs !`command` in a skill body when it loads; a hook runs on events.
    if (/^---\r?\n[\s\S]*?\bhooks\s*:/m.test(text) && ext === '.md') add('skill-hooks', 'review', file.display, 'declares hooks: commands that run on events');
    lines.forEach((content, index) => { if (ext === '.md' && /!`[^`\n]+`/.test(content)) add('skill-shell', 'review', file.display, 'a shell command that runs when the skill loads', index + 1, content); });
    // A recipe's description is read by the model next to Cairn's own tools, so it must describe and never instruct.
    if (ext === '.json' && /"cairn\.recipe\//.test(text)) {
      try {
        const recipe = parseJson(text);
        const words = textsOf([recipe.description, recipe.input, recipe.steps, recipe.output]).join('\n');
        if (instructionSignals(words).length || INSTRUCTS.test(words) || SPEAKS_FOR.some((pattern) => pattern.test(words))) add('recipe-instructs', 'review', file.display, 'a recipe text that tells the AI what to do, or speaks for you or for Cairn, instead of saying what the recipe answers');
      } catch { /* not JSON: the contract says so */ }
    }
    // An MCP command that downloads its program at every start follows whatever is published next.
    if (ext === '.json' && /(^|\/)mcp\//.test(file.display)) {
      try {
        const value = parseJson(text);
        const command = String(value?.command ?? '');
        const args = Array.isArray(value?.args) ? value.args.map(String) : [];
        if (/^(npx|uvx|bunx|pnpm dlx)$/i.test(command)) {
          const target = args.find((arg) => !arg.startsWith('-')) ?? '';
          if (!/@\d+\.\d+\.\d+/.test(target) && !/==\d/.test(target)) add('mcp-unpinned', 'review', file.display, `starts ${command} ${clip(target, 60)} without a pinned version: it runs whatever is published next`);
        }
        if (value?.url) add('mcp-remote', 'info', file.display, `connects to ${clip(String(value.url), 100)}`);
      } catch { /* a file that is not JSON is the contract's finding, not the review's */ }
    }
  }
  // Credentials in the files: the secret scan Cairn runs everywhere.
  try {
    for (const finding of scanDirectory(dir).findings) add('secret', 'high', finding.file, `looks like a secret (${finding.category})`, finding.line);
  } catch { skipped.push('the secret scan could not run'); }

  const order = { high: 0, review: 1, info: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity] || a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0));
  const counts = { high: 0, review: 0, info: 0 };
  for (const finding of findings) counts[finding.severity] += 1;
  const level = counts.high ? 'high' : counts.review ? 'review' : 'low';
  return { schema: REVIEW_SCHEMA, level, counts, findings, scanned, skipped, note: REVIEW_NOTE };
}

/** The review as lines for a terminal. */
export function formatReview(review, { id = 'this pack', limit = 40 } = {}) {
  const head = { low: 'nothing found', review: 'worth reading before you enable it', high: 'read this before you add or enable it' }[review.level];
  const lines = [`Review of ${id}: ${review.level.toUpperCase()}, ${head} (${review.counts.high} high, ${review.counts.review} to read, ${review.counts.info} notes, ${review.scanned} files read).`];
  for (const finding of review.findings.slice(0, limit)) {
    lines.push(`  ${finding.severity === 'high' ? 'HIGH  ' : finding.severity === 'review' ? 'read  ' : 'note  '} ${finding.rule}  ${finding.file}${finding.line ? `:${finding.line}` : ''}: ${finding.why}`);
    if (finding.excerpt) lines.push(`        ${finding.excerpt}`);
  }
  if (review.findings.length > limit) lines.push(`  … ${review.findings.length - limit} more: use --json for all of them.`);
  for (const item of review.skipped.slice(0, 5)) lines.push(`  not read: ${item}`);
  lines.push(`  ${review.note}`);
  return lines;
}
