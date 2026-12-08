import { formatTable, lintBlocking, lintDefinitions } from '../../core/lint/definitions.mjs';

export function runLint(args) {
  const rest = [...args];
  if (rest[0] === 'definitions') rest.shift();
  let json = false;
  let strict = false;
  let root;
  let rendered;
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index];
    if (argument === '--json') json = true;
    else if (argument === '--strict') strict = true;
    else if (argument === '--root' || argument === '--rendered') {
      const value = rest[++index];
      if (!value || value.startsWith('--')) {
        console.error(`${argument} requires a value`);
        return 1;
      }
      if (argument === '--root') root = value;
      else rendered = value;
    } else {
      console.error(`Unknown lint option: ${argument}`);
      return 1;
    }
  }
  const findings = lintDefinitions({ root, rendered });
  if (json) console.log(JSON.stringify({ strict, count: findings.length, findings }, null, 2));
  else console.log(formatTable(findings));
  return strict && lintBlocking(findings).length > 0 ? 1 : 0;
}
