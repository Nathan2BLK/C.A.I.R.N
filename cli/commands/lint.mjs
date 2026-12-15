import { statSync } from 'node:fs';
import { formatTable, lintBlocking, lintDefinitions, lintErrors } from '../../core/lint/definitions.mjs';
import { REPO_ROOT } from '../../core/spec/leak-guard.mjs';

export function runLint(args) {
  const rest = [...args];
  if (rest[0] === 'definitions') rest.shift();
  let json = false;
  let strict = false;
  let leakGuard = false;
  let root;
  let rendered;
  let personalRoot;
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index];
    if (argument === '--json') json = true;
    else if (argument === '--strict') strict = true;
    else if (argument === '--leak-guard') leakGuard = true;
    else if (argument === '--root' || argument === '--rendered' || argument === '--personal') {
      const value = rest[++index];
      if (!value || value.startsWith('--')) {
        console.error(`${argument} requires a value`);
        return 1;
      }
      if (argument === '--root') root = value;
      else if (argument === '--personal') personalRoot = value;
      else rendered = value;
    } else {
      console.error(`Unknown lint option: ${argument}`);
      return 1;
    }
  }
  // A folder that is not there lints nothing: say so rather than report a false green.
  for (const [flag, value] of [['--root', root], ['--rendered', rendered], ['--personal', personalRoot]]) {
    if (value === undefined) continue;
    let folder = false;
    try { folder = statSync(value).isDirectory(); } catch { folder = false; }
    if (!folder) {
      console.error(`${flag} ${value} is not a folder`);
      return 1;
    }
  }
  const findings = lintDefinitions({ root, rendered, personalRoot, repoRoot: leakGuard ? REPO_ROOT : undefined });
  if (json) console.log(JSON.stringify({ schema: 'cairn.lint/1', strict, count: findings.length, findings }, null, 2));
  else console.log(formatTable(findings));
  return (strict ? lintBlocking(findings) : lintErrors(findings)).length > 0 ? 1 : 0;
}
