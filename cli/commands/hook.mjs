import { readFileSync, statSync } from 'node:fs';
import { basename, extname, isAbsolute, relative, resolve } from 'node:path';
import { findVault, loadVaultConfig } from '../../core/brain/config.mjs';
import { parseNote } from '../../core/brain/frontmatter.mjs';
import { findSecretCategory } from '../../core/brain/secrets.mjs';
import { isEligibleNote } from '../../core/brain/retrieval.mjs';
import { listNotes } from '../../core/brain/vault.mjs';

const MAX_DIGEST_LENGTH = 1500;

function readInput() {
  return new Promise((resolveInput) => {
    let input = '';
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      process.stdin.pause();
      process.stdin.removeAllListeners();
      resolveInput(input);
    };
    const timer = setTimeout(finish, 50);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      input += chunk;
      if (input.length > 32_768) finish();
    });
    process.stdin.once('end', finish);
    process.stdin.once('error', finish);
    process.stdin.resume();
  });
}

function safeText(value, maximum) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (findSecretCategory(text)) return '[redacted]';
  return text.length > maximum ? `${text.slice(0, maximum - 1)}…` : text;
}

function titleFor(path, parsed) {
  return safeText(parsed.props.title ?? parsed.body.match(/^#\s+(.+)$/m)?.[1] ?? basename(path, extname(path)), 96);
}

function containsPath(parent, child) {
  const difference = relative(resolve(parent), resolve(child));
  return difference === '' || (difference !== '..' && !difference.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)
    && !isAbsolute(difference));
}

function digest(vault, cwd) {
  const config = loadVaultConfig(vault);
  const systemsRole = String(config.roles.systems ?? 'Systems').replaceAll('\\', '/');
  const notes = [];
  let system = null;
  for (const file of listNotes(vault)) {
    const path = relative(vault, file).replaceAll('\\', '/');
    const parsed = parseNote(readFileSync(file, 'utf8'));
    if (!isEligibleNote(path, parsed.props) || parsed.props.privacy === 'red') continue;
    const note = {
      title: titleFor(path, parsed),
      summary: safeText(parsed.props.summary ?? '', 120),
      path,
      updated: Date.parse(parsed.props.updated) || statSync(file).mtimeMs,
      props: parsed.props,
    };
    notes.push(note);
    if (cwd && parsed.props.repo_path
      && path.toLocaleLowerCase().startsWith(`${systemsRole.toLocaleLowerCase()}/`)) {
      const root = resolve(String(parsed.props.repo_path));
      if (containsPath(root, cwd)) system ??= { title: note.title, summary: note.summary };
    }
  }
  const recent = notes
    .sort((a, b) => b.updated - a.updated || a.path.localeCompare(b.path))
    .slice(0, 5)
    .map(({ title, summary }) => ({ title, summary }));
  const result = {
    vault: safeText(config.vault_id, 80),
    notes: notes.length,
    recent,
    ...(system ? { system } : {}),
  };
  for (let summaryLength = 120; JSON.stringify(result).length > MAX_DIGEST_LENGTH && summaryLength > 20; summaryLength -= 20) {
    for (const note of result.recent) note.summary = note.summary.slice(0, summaryLength);
    if (result.system) result.system.summary = result.system.summary.slice(0, summaryLength);
  }
  while (JSON.stringify(result).length > MAX_DIGEST_LENGTH && result.recent.length > 0) result.recent.pop();
  return result;
}

// Claude Code reads a SessionStart hook's stdout as its own JSON control object when it is one JSON
// object, and ignores fields it does not know, so the bare digest would never reach the model. For
// that harness the digest travels in `hookSpecificOutput.additionalContext`, as factual text.
function harnessOutput(harness, digestValue) {
  const json = JSON.stringify(digestValue);
  if (harness !== 'claude-code') return json;
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: `Cairn session digest (brain notes for this folder, as JSON): ${json}`,
    },
  });
}

function harnessOption(args) {
  const index = args.indexOf('--harness');
  return index === -1 ? null : args[index + 1] ?? null;
}

export async function runHook(args) {
  const [command] = args;
  const harness = harnessOption(args);
  if (command === 'session-stop') return 0;
  if (command !== 'session-start') return 0;
  let payload = {};
  try {
    const input = await readInput();
    if (input.trim()) payload = JSON.parse(input);
  } catch {
    payload = {};
  }
  try {
    const cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd();
    const vault = findVault(cwd);
    const output = vault ? digest(vault, cwd) : { vault: null, notes: 0, recent: [] };
    console.log(harnessOutput(harness, output));
  } catch {
    console.log(harnessOutput(harness, { vault: null, notes: 0, recent: [] }));
  }
  return 0;
}
