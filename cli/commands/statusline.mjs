// `cairn statusline`: prints one line for Claude Code's `statusLine` setting. Never fails: any error,
// including bad input, prints the fallback line and exits 0, so the status bar never shows an error.
// `--print-config` prints the settings snippet to paste; Cairn never edits Claude Code's settings.
import { fileURLToPath } from 'node:url';
import { FALLBACK_LINE, statusOf } from '../../core/statusline/status.mjs';
import { parseJson } from '../../core/fs/json.mjs';

const ENTRY = fileURLToPath(new URL('../bin/statusline.mjs', import.meta.url));
// Claude Code may start the command with no stdin attached; never wait longer than this for it.
const STDIN_TIMEOUT_MS = 300;

export function readStdin(stream = process.stdin, timeout = STDIN_TIMEOUT_MS) {
  if (!stream || stream.isTTY) return Promise.resolve('');
  return new Promise((done) => {
    const chunks = [];
    const finish = () => { clearTimeout(timer); stream.removeAllListeners('data'); stream.removeAllListeners('end'); stream.removeAllListeners('error'); stream.pause?.(); done(Buffer.concat(chunks).toString('utf8')); };
    const timer = setTimeout(finish, timeout);
    stream.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    stream.on('end', finish);
    stream.on('error', finish);
  });
}

/**
 * The `statusLine` block for Claude Code's settings.json. It names this Node and the light entry
 * script, both absolute with forward slashes (Claude Code on Windows runs it in Git Bash, and the
 * full `cairn` CLI loads more than a status line needs).
 */
export function statuslineConfig({ node = process.execPath, entry = ENTRY, home } = {}) {
  const slashes = (path) => path.replaceAll('\\', '/');
  const quote = (path) => `"${slashes(path)}"`;
  // The status bar runs the command in a POSIX shell (Git Bash on Windows): in single quotes nothing is
  // expanded or split ($, a backtick, a double quote, spaces); a single quote is written '\''.
  const literal = (path) => `'${slashes(path).replace(/'/g, "'\\''")}'`;
  const unsafe = [node, entry, home ?? ''].some((path) => /["$`\n]/.test(path));
  const command = unsafe ? `cairn statusline${home ? ` --home ${literal(home)}` : ''}` : `${quote(node)} ${quote(entry)}${home ? ` --home ${quote(home)}` : ''}`;
  return { statusLine: { type: 'command', command, padding: 0 } };
}

export async function runStatusline(args = [], { stdin = process.stdin, env = process.env, now = new Date(), write = (text) => process.stdout.write(text) } = {}) {
  let json = false;
  try {
    let home;
    let printConfig = false;
    for (let index = 0; index < args.length; index += 1) {
      const argument = args[index];
      if (argument === '--json') json = true;
      else if (argument === '--print-config') printConfig = true;
      else if (argument === '--home') {
        home = args[++index];
        if (!home || home.startsWith('--')) throw new Error('--home requires a value');
      } else throw new Error(`Unknown statusline option: ${argument}`);
    }
    if (printConfig) {
      write(`${JSON.stringify(statuslineConfig({ home }), null, 2)}\n`);
      return 0;
    }
    const text = await readStdin(stdin);
    let input = {};
    let inputError = null;
    if (text.trim()) {
      try { input = parseJson(text); } catch { inputError = 'the session input is not JSON'; }
    }
    const status = statusOf({ input, home, env, now });
    if (inputError) status.omitted.unshift({ segment: 'input', reason: inputError });
    write(json ? `${JSON.stringify(status, null, 2)}\n` : `${status.line}\n`);
    return 0;
  } catch (error) {
    write(json ? `${JSON.stringify({ schema: 'cairn.statusline/1', line: FALLBACK_LINE, error: error.message }, null, 2)}\n` : `${FALLBACK_LINE}\n`);
    return 0;
  }
}
