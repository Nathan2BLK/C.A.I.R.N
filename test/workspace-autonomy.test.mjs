// The Assisted and Full trust levels. First the commands (core/security/command-scope.mjs): what runs without asking is a short allow list, inside the
// session folder. Each refused line below is a way out that must stay closed.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { writeSettings } from '../core/hub/settings.mjs';
import { assess, decide, seenAfter } from '../core/workspace/autonomy.mjs';
import { once } from '../core/workspace/drivers/acp.mjs';
import { claudeRules } from '../core/workspace/drivers/claude-code.mjs';
import { WorkspaceManager } from '../core/workspace/manager.mjs';
import { rulesForAnyAgent, rulesProblem, strictestRules } from '../hub/ui/lib/autonomy-rules.mjs';
import { commandRefusal, splitCommand } from '../core/security/command-scope.mjs';

const posix = { platform: 'linux', realpath: (path) => path, exists: (path) => ['/work/app', '/work', '/', '/work/app/node_modules/.bin/eslint'].includes(path) };
const win = { platform: 'win32', realpath: (path) => path, exists: (path) => ['C:\\work\\app', 'C:\\work', 'C:\\'].includes(path) };
const ask = (command) => commandRefusal('/work/app', command, posix);
const askWin = (command) => commandRefusal('C:\\work\\app', command, win);

test('assisted commands: everyday reading, testing, building and local git go ahead', () => {
  for (const command of [
    'ls -la src', 'cat README.md | head -20', 'grep -rn "todo" src', 'npm test', 'npm run lint -- --fix', 'npm run test:unit 2>&1 | tail -40',
    'cd packages/core && npm test', 'cd /work/app && npm run build', 'node --test test/a.test.mjs', 'CI=1 yarn build', 'npx eslint src', 'python -m pytest -q tests',
    'cargo test', 'go test ./...', './gradlew test', 'make test', 'git status', 'git diff --stat', 'git add -A && git commit -m "Add the export button"',
    'git switch -c feature/export', 'mkdir -p src/new', 'touch src/new/a.js', 'find src -name "*.mjs"', 'sort | uniq -c', 'npm test >/dev/null 2>&1',
  ]) assert.equal(ask(command), null, command);
  for (const command of ['npm test', 'Get-ChildItem -Path src', 'type src\\a.txt', 'cd C:\\work\\app && npm run build', 'dir /b src', 'npm run lint 2>$null']) assert.equal(askWin(command), null, command);
});

test('assisted commands: publishing, deleting, installing, going online and unknown programs are asked', () => {
  for (const command of [
    'git push', 'git -c core.pager=x status', 'git reset --hard', 'git clean -fd', 'git checkout -- .', 'git commit --amend', 'git commit --no-verify -m x', 'git branch -D main', 'git config core.hooksPath x', 'git stash',
    'git diff --output=x', 'git diff --outp=x', 'git log --ext-diff', 'rm -rf dist', 'mv a b', 'cp a b', 'npm install left-pad', 'npm publish', 'npm run deploy', 'npm run test:deploy', 'npm --prefix x test', 'npm run build --script-shell=x',
    'npx cowsay', 'npx eslint2', 'curl https://example.com', 'wget x', 'ssh host', 'node script.js', 'node -e "1"', 'python x.py', 'python -c "1"', 'bash x.sh', './run.sh', 'sudo ls', 'env', 'eval ls', 'xargs ls',
    'find . -delete', 'find . -exec ls', 'rg --pre=x foo', 'sort -o x y', 'make -f x test', 'go test -exec x', 'mypy --install-types', 'tail -f x', 'chmod +x a', 'NODE_OPTIONS=x npm test', 'PATH=. npm test', 'tee x', 'gh pr create',
  ]) assert.notEqual(ask(command), null, command);
  for (const command of ['del a', 'Remove-Item a', 'Invoke-WebRequest x', 'powershell -c ls', 'iwr x', 'Start-Process x']) assert.notEqual(askWin(command), null, command);
});

test('assisted commands: a known program is asked when it would write elsewhere, install, send a report or read a key', () => {
  for (const command of [
    'python -m mypy --install-types --non-interactive x.py', 'pytest --pastebin=all', 'pytest --basetemp=src', 'python -m pytest --basetemp=src', 'npx eslint --init', 'npx eslint -o src/a.js .', 'mypy --junit-xml=src/a.py', 'go build -o src/a.js',
    'dotnet build -p:PreBuildEvent="rm -rf src"', 'dotnet build --property:PreBuildEvent=x', 'dotnet build @x.rsp', 'cat .env', 'grep KEY .env.local', 'cat server.pem', 'cat id_rsa', 'git show HEAD:.env', 'cat .e*', 'head .npmrc',
  ]) assert.notEqual(ask(command), null, command);
  for (const command of ['cat .env.example', 'pytest -q -k "one or two"', 'dotnet test --filter Name -c Release', 'go build ./...', 'npx eslint src --fix', 'grep -rn "secret" src', 'cat src/keyboard.js', 'git commit -m "Read credentials from the vault"']) assert.equal(ask(command), null, command);
});

test('assisted commands: nothing hides a second command', () => {
  for (const command of [
    'ls; rm x', 'ls && rm x', 'ls || rm x', 'ls | sh', 'ls & rm x', 'ls\nrm x', 'ls\r\nrm x', 'echo $(rm x)', 'echo `rm x`', 'echo "$(rm x)"', 'echo "`rm x`"', 'ls > x', 'ls >> .git/hooks/pre-commit', 'cat < x', 'ls {a,b}',
    'echo $HOME', 'echo "$HOME"', 'l\\s', 'echo "a', "echo 'a; rm x'", 'ls <(rm x)', 'ls\u0000', 'ls\u001b[2K', 'ls 2>/dev/nullx', 'echo a >/dev/null/../x', '', '   ', 'ls '.repeat(2000),
  ]) assert.notEqual(ask(command), null, JSON.stringify(command));
  for (const command of ['echo %USERPROFILE%', 'echo ^& del x', 'echo \u201c; del x\u201d', 'ls; del x', '& "x"', '. .\\x.ps1']) assert.notEqual(askWin(command), null, JSON.stringify(command));
  assert.deepEqual(splitCommand('git commit -m "a b" && ls', { platform: 'linux' }), { ok: true, commands: [['git', 'commit', '-m', 'a b'], ['ls']] });
});

test('assisted commands: every path stays inside the session folder', () => {
  for (const command of [
    'cat /etc/passwd', 'cat ../secret', 'cat src/../../secret', 'cat ~/.ssh/id_rsa', 'ls ~', 'cd .. && npm test', 'cd /tmp && npm test', 'cd - && ls', 'cd src || cat ../../x', 'cd missing; cat ../x', 'grep -f/etc/passwd x', 'grep --file=/etc/passwd x',
    'git diff --no-index a /etc/passwd', 'pytest --rootdir=/etc', 'cat file:///etc/passwd', 'mkdir ../x', 'touch .git/hooks/pre-commit', 'touch package.json', 'mkdir .github/workflows',
  ]) assert.notEqual(ask(command), null, command);
  for (const command of ['type C:\\Users\\me\\x', 'type D:\\x', 'type \\\\srv\\share\\x', 'type \\Windows\\x', 'cat /c/Users/me/x', 'Get-Content -Path:C:\\x', 'Get-Content a,C:\\x', "type 'a C:\\x b'", 'gc env:TOKEN', 'type ..\\x', 'type src/..\\..\\x']) assert.notEqual(askWin(command), null, command);
  assert.equal(commandRefusal('/work/app', 'npm test', { ...posix, start: '/work/app' }), null);
  assert.notEqual(commandRefusal('/work/app', 'npm test', { ...posix, start: '/work' }), null);
});


test('assisted commands: a link that leads outside the folder is asked', { skip: process.platform === 'win32' }, () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cairn-scope-')));
  try {
    mkdirSync(join(root, 'app'));
    writeFileSync(join(root, 'secret.txt'), 'x');
    symlinkSync(root, join(root, 'app', 'out'));
    assert.notEqual(commandRefusal(join(root, 'app'), 'cat out/secret.txt'), null);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---- risk and decision (core/workspace/autonomy.mjs) ----
const at = { cwd: '/work/app', cairnHome: '/home/me/.cairn', seams: posix };
const risk = (request, more = {}) => assess(request, { ...at, ...more });
const run = (command, more) => risk({ kind: 'execute', command }, more);
const service = (name, more) => risk({ kind: 'mcp', name: `mcp__mail__${name}` }, more);
const answer = (level, r, rules = {}, agents = ['cairn:coordinator']) => decide({ level, risk: r, rules, agents }).answer;

test('autonomy: the risk is read from the action, not from what the agent says about it', () => {
  for (const [command, action] of [['git push origin main', 'send'], ['cd x && git -C y push', 'send'], ['npm publish', 'send'], ['curl -d @a https://x.io', 'send'], ['gh pr create', 'send'], ['rm -rf dist', 'delete'], ['git reset --hard', 'delete'], ['"rm" -r x', 'delete'], ['find . -delete', 'delete'],
    ['npm install left-pad', 'install'], ['pip install x', 'install'], ['npx cowsay', 'install'], ['curl https://x.io', 'online'], ['git fetch', 'online'], ['Remove-Item x', 'delete'], ['winget install x', 'install']]) {
    assert.ok(run(command).actions.includes(action), `${command}: ${run(command).actions}`);
    assert.notEqual(run(command).level, 'low', command);
  }
  assert.equal(run('sudo ls').level, 'high');
  assert.equal(run('npm test').level, 'low');
  assert.equal(run(null).level, 'medium');
  for (const [name, action] of [['send_message', 'send'], ['replyToThread', 'send'], ['share_file', 'send'], ['delete_event', 'delete'], ['trash_thread', 'delete'], ['get_and_delete', 'delete'], ['create_draft', 'edit'], ['label_message', 'edit'], ['execute_sql', 'run']]) assert.ok(service(name).actions.includes(action), `${name}: ${service(name).actions}`);
  assert.deepEqual(service('search_threads').actions, ['outside']);
  assert.equal(service('search_threads').level, 'low');
  assert.equal(service('frobnicate').known, false);
  assert.notEqual(risk({ kind: 'other', title: 'Read my files' }).level, 'low', 'a title may be the agent\'s words: it never lowers the risk');
  assert.ok(risk({ kind: 'other', title: 'send mail' }).actions.includes('send'), 'but it can raise it');
  assert.equal(risk({ kind: 'edit', paths: ['/work/app/src/a.js'] }).level, 'low');
  assert.equal(risk({ kind: 'edit', paths: ['/work/app/package.json'] }).level, 'medium');
  assert.equal(risk({ kind: 'edit', paths: [] }).level, 'medium');
  assert.equal(risk({ kind: 'read', paths: ['/etc/passwd'] }).level, 'medium');
});

test('autonomy: Assisted lets low risk go ahead, Full trust everything, and the person\'s rules hold in both', () => {
  assert.equal(answer('auto', run('npm test')), 'allow');
  assert.equal(answer('auto', run('git push')), 'ask');
  assert.equal(answer('auto', service('send_message')), 'ask');
  assert.equal(answer('full', run('git push')), 'allow');
  assert.equal(answer('ask', run('npm test')), 'ask');
  assert.equal(answer('auto', service('send_message'), { all: { send: 'alone' } }), 'allow');
  assert.equal(answer('ask', service('send_message'), { all: { send: 'alone' } }), 'ask', '"alone" counts from the Assisted level');
  for (const level of ['ask', 'edits', 'auto', 'full']) {
    assert.equal(answer(level, service('send_message'), { all: { send: 'never' } }), 'deny', level);
    assert.equal(answer(level, risk({ kind: 'edit', paths: ['/work/app/a.js'] }), { all: { edit: 'ask' } }), 'ask', level);
  }
  // Strictest wins, per agent and whatever the tool calls the agent.
  const rules = { all: { send: 'alone' }, agents: { 'cairn:committer': { send: 'never' } } };
  assert.equal(answer('full', run('git push'), rules, ['cairn-committer']), 'deny');
  assert.equal(answer('full', run('git push'), rules, ['cairn:coordinator', 'committer']), 'deny', 'when Cairn cannot tell who asks, the strictest of the agents at work');
  assert.equal(answer('auto', run('git push'), { all: { send: 'alone' } }), 'ask', 'a push is a command too: both must be alone');
  assert.equal(answer('auto', run('git push'), { all: { send: 'ask', run: 'alone' }, agents: { committer: { send: 'alone' } } }, ['committer']), 'ask');
  // A script could do what a rule holds back.
  assert.equal(answer('full', run('node x.js')), 'allow');
  assert.equal(answer('full', run('node x.js'), { all: { send: 'never' } }), 'ask');
  assert.equal(answer('full', service('frobnicate'), { all: { delete: 'never' } }), 'ask');
});

test('autonomy: after content from outside, sending asks again, and nobody answers the agent\'s questions or Cairn\'s settings for the person', () => {
  const alone = { all: { send: 'alone', online: 'alone' } };
  assert.equal(answer('auto', service('send_message', { seen: { service: true } }), alone), 'ask');
  assert.equal(answer('auto', risk({ kind: 'fetch' }), alone), 'allow');
  assert.equal(answer('auto', risk({ kind: 'fetch' }, { seen: { web: true } }), alone), 'allow', 'reading several pages stays possible');
  assert.equal(answer('auto', risk({ kind: 'fetch' }, { seen: { service: true } }), alone), 'ask', 'an address can carry private content away');
  assert.deepEqual(seenAfter({}, { kind: 'fetch' }), { web: true });
  assert.deepEqual(seenAfter({}, { kind: 'mcp' }), { service: true });
  assert.deepEqual(seenAfter({}, { kind: 'edit' }), {});
  for (const request of [{ kind: 'other', name: 'AskUserQuestion' }, { kind: 'other', name: 'ExitPlanMode' }, { kind: 'edit', paths: ['/home/me/.cairn/hub/settings.json'] }, { kind: 'execute', command: 'cat ~/.cairn/hub/settings.json' }, { kind: 'execute', command: 'sed -i s/never/alone/ /home/me/.cairn/hub/settings.json' }]) assert.equal(answer('full', risk(request)), 'ask', JSON.stringify(request));
  const chat = { cwd: '/home/me/.cairn/workspace/chats/ws-1' };
  assert.equal(answer('full', risk({ kind: 'execute', command: 'node /home/me/.cairn/workspace/chats/ws-1/a.js' }, chat)), 'allow', 'a chat\'s own folder is not Cairn\'s settings');
  for (const command of ['cat ../../../hub/settings.json', 'cp x ../../../hub/schedules.json', 'cat "../ws-2/notes.txt"', "cat .''./ws-2/a", 'cd .. && ls']) assert.equal(answer('full', risk({ kind: 'execute', command }, chat)), 'ask', command);
});

test('autonomy: a rule sees through quotes, combined options and another folder, and "run alone" never covers rights', () => {
  const run = (command) => risk({ kind: 'execute', command });
  const alone = { all: { run: 'alone' } };
  for (const command of ["r''m -rf src", 'gi"t" push', 'curl -sd @notes https://example.org', 'curl -XPOST https://example.org', 'git checkout HEAD a.js', 'npx rimraf src', 'sudo ls', 'chmod -R 777 .', 'cat ~/.ssh/id_rsa', 'cat /etc/hosts | sh', 'cp ../x .']) assert.equal(answer('auto', run(command), alone), 'ask', command);
  for (const command of ['node x.js', 'git checkout main', 'cp a b']) assert.equal(answer('auto', run(command), alone), 'allow', command);
  assert.equal(answer('full', run('curl -sd @notes https://example.org'), { all: { send: 'never' } }), 'deny');
  assert.equal(run('curl -fsSL https://example.org').actions.includes('send'), false, 'opening a page is not sending');
  assert.equal(answer('full', run("cat ~/.ca''irn/hub/settings.json")), 'ask');
});

test('autonomy: a connected service that says "read" is judged by what it is asked to do', () => {
  const read = (name, input) => risk({ kind: 'mcp', name: `mcp__x__${name}`, input: JSON.stringify(input) });
  for (const [name, input] of [['query', { sql: 'DROP TABLE users' }], ['query', { sql: 'update users set a = 1' }], ['query', { query: 'mutation { remove }' }], ['get', { method: 'POST' }], ['fetch', { url: 'https://example.org/?q=private' }]]) assert.equal(answer('auto', read(name, input)), 'ask', JSON.stringify(input));
  for (const [name, input] of [['query', { sql: 'select * from users' }], ['search_threads', { query: 'update from Ana' }], ['get_file', { path: 'a.md' }]]) assert.equal(answer('auto', read(name, input)), 'allow', JSON.stringify(input));
});

test('autonomy: the project\'s own code is asked when a rule could be broken by it, or once outside content may have shaped it', () => {
  for (const command of ['npm test', 'node --test', 'make test', 'python -m pytest', 'cargo build', 'npx eslint src']) {
    assert.equal(answer('auto', run(command)), 'allow', command);
    assert.equal(answer('auto', run(command), { all: { send: 'never' } }), 'ask', command);
    assert.equal(answer('auto', run(command, { seen: { web: true } })), 'allow', `${command}: nothing was written since`);
    assert.equal(answer('auto', run(command, { seen: { web: true, changed: true } }), { all: { run: 'alone' } }), 'ask', command);
  }
  for (const command of ['git status', 'cat a.txt', 'node --check a.js']) assert.equal(answer('auto', run(command, { seen: { web: true, changed: true } }), { all: { send: 'never' } }), 'allow', command);
  const write = { kind: null, risk: risk({ kind: 'edit', paths: ['/work/app/a.js'] }) };
  assert.deepEqual([seenAfter({}, write), seenAfter({ web: true }, write).changed, seenAfter({ web: true }, { kind: 'execute' }).changed], [{}, true, undefined]);
  // Commands that change files follow the rule for changes.
  for (const command of ['touch a.txt', 'mkdir src', 'git add -A && git commit -m x', 'cargo fmt', 'ruff format', 'npm run format', 'npx eslint src --fix']) for (const [rule, got] of [['ask', 'ask'], ['never', 'deny']]) assert.equal(answer('full', run(command), { all: { edit: rule } }), got, `${command} ${rule}`);
});

test('autonomy: the settings of the AI tools are asked at every level, reading the folder never is', () => {
  for (const request of [{ kind: 'edit', paths: ['/work/app/.claude/settings.local.json'] }, { kind: 'edit', paths: ['/home/me/.copilot/config.json'] }, { kind: 'execute', command: 'echo x > ~/.kiro/settings/cli.json' }, { kind: 'mcp', name: 'mcp__fs__write_file', input: '{"path":"/home/me/.codex/config.toml"}' }]) assert.equal(answer('full', risk(request)), 'ask', JSON.stringify(request));
  assert.equal(answer('ask', risk({ kind: 'read', paths: ['/work/app/a.js'] }), { all: { outside: 'never' } }), 'allow');
  assert.equal(answer('full', risk({ kind: 'read', paths: ['/etc/hosts'] }), { all: { outside: 'never' } }), 'deny');
  const always = [{ id: 'y', kind: 'allow_once' }, { id: 'a', kind: 'allow_always' }];
  assert.equal(once(always, 'ask', true).length, 1);
});

test('assisted commands: a link is found through a wildcard too', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-glob-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const folder of ['app/src', 'private']) mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(join(root, 'private', 'a.txt'), 'x');
  writeFileSync(join(root, 'app', 'src', 'a.txt'), 'x');
  symlinkSync(join(root, 'private'), join(root, 'app', 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const command of ['cat l*k/a.txt', 'grep -r x l?nk', 'cat */a.txt', 'cat [l]ink/a.txt', 'grep -R x .']) assert.notEqual(commandRefusal(join(root, 'app'), command), null, command);
  for (const command of ['cat src/*.txt', 'cat s*/a.txt', 'grep -rn "a.*b" src']) assert.equal(commandRefusal(join(root, 'app'), command), null, command);
});

test('assisted commands: a search or a wildcard that would read a password file is asked', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-sweep-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const folder of ['src/deep', 'clean/sub', 'node_modules/x']) mkdirSync(join(root, folder), { recursive: true });
  for (const file of ['.env', 'secrets.json', 'src/a.txt', 'src/deep/id_rsa', 'clean/b.txt', 'clean/sub/c.txt', 'clean/secrets.mjs', 'node_modules/x/key.pem']) writeFileSync(join(root, file), 'x');
  const linux = { platform: 'linux' };
  const asked = (command, seams = linux) => assert.match(commandRefusal(root, command, seams) ?? '', /may hold a password or a key/, command);
  const alone = (command, seams = linux) => assert.equal(commandRefusal(root, command, seams), null, command);
  for (const command of ['grep -r KEY .', 'grep -rn KEY', 'grep -re KEY', 'grep -r KEY src', 'grep KEY -r', 'rg KEY', 'rg -e KEY src', 'rg --hidden KEY', 'cat *', 'head -n 3 *.json', 'cat s*/deep/*', 'grep KEY *', 'diff -r clean src']) asked(command);
  // An option with a value does not hide where the search goes, nor another way to say "every folder below".
  for (const command of ['grep -r -A 3 KEY', 'grep -rn -C 2 KEY', 'grep --recurs KEY .', 'grep -d recurse KEY .', 'grep --directories=recurse KEY .', 'grep -drecurse KEY', 'diff clean src', 'diff --recurs clean src', 'git diff --no-index clean src']) asked(command);
  // What stays ordinary work: a folder without such a file, a named file, a listing, the search word itself, code named after secrets.
  for (const command of ['grep -r KEY clean', 'grep -A 3 -r KEY clean', 'grep -r "a.*b" clean', 'rg "*" clean', 'rg KEY clean', 'rg -t js KEY clean', 'cat clean/*', 'cat src/*', 'grep KEY src/a.txt', 'diff clean/b.txt src/a.txt', 'diff -r clean clean', 'find . -name a.txt', 'ls -la', 'wc -l *']) alone(command);
  // ripgrep leaves hidden files alone unless told to read them, or handed a pattern of names.
  rmSync(join(root, 'secrets.json'));
  rmSync(join(root, 'src', 'deep', 'id_rsa'));
  alone('rg KEY');
  for (const command of ['rg -uu KEY', 'rg --hidden -t js KEY', 'rg -g "*env" KEY .', 'rg --iglob "*ENV" KEY']) assert.match(commandRefusal(root, command, linux), /`\.env`/, command);
  // PowerShell: a listing piped into a reader reads what was listed.
  const windows = { platform: 'win32' };
  for (const command of ['gci -r | select-string KEY', 'gci -Depth 5 | gc', 'gci -Filter *.txt -Recurse | gc']) assert.match(commandRefusal(root, command, windows) ?? '', /`\.env`/, command);
  assert.equal(readdirSync(join(root, 'clean')).length, 3);
  alone('gci clean -Recurse | select-string KEY', windows);
});

test('autonomy: in a tool that does not name its agents, a strict rule for one agent holds for all', () => {
  const rules = { all: { run: 'alone', edit: 'alone' }, agents: { researcher: { online: 'never', edit: 'ask', run: 'alone' }, qa: { send: 'ask', delete: 'alone' } } };
  assert.deepEqual(rulesForAnyAgent(rules), { all: { edit: 'ask', run: 'alone', online: 'never', send: 'ask' }, agents: {} });
  assert.deepEqual(rulesForAnyAgent({ agents: { qa: { delete: 'alone' } } }), { all: {}, agents: {} });
  assert.deepEqual(rulesForAnyAgent(null), { all: {}, agents: {} });
});

test('autonomy: rules are checked when saved, and a change made on the way can only tighten', () => {
  assert.equal(rulesProblem(null), null);
  assert.equal(rulesProblem({ all: { send: 'never' }, agents: { 'cairn:qa': { run: 'alone' } } }), null);
  for (const bad of [[], { all: { sned: 'never' } }, { all: { send: 'nevr' } }, { rules: {} }, { agents: { '--x': {} } }, { agents: [] }]) assert.ok(rulesProblem(bad), JSON.stringify(bad));
  assert.equal(strictestRules({ all: { send: 'never' } }, { all: {} }).all.send, 'never', 'loosened: waits');
  assert.equal(strictestRules({ all: {} }, { all: { send: 'never' } }).all.send, 'never', 'tightened: at once');
  assert.equal(strictestRules({ all: { send: 'alone' } }, {}).all.send, undefined);
  assert.equal(claudeRules({ all: {} }), null);
  assert.deepEqual(claudeRules({ all: { edit: 'never', send: 'ask' } }), { ask: ['Bash', 'PowerShell', 'mcp__*'], deny: ['Edit', 'Write', 'NotebookEdit'] });
});

// ---- in a session ----
const FIXTURES = fileURLToPath(new URL('./fixtures/workspace/', import.meta.url));
function setup(t, options = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cairn-autonomy-')));
  const home = join(root, '.cairn');
  const cwd = join(root, 'project');
  mkdirSync(join(home, 'hub'), { recursive: true });
  mkdirSync(join(cwd, 'src'), { recursive: true });
  const m = new WorkspaceManager({ cairnHome: home, userHome: root, titleDelays: [], resolve: (name) => ({ ok: true, file: process.execPath, prefix: [join(FIXTURES, name === 'claude' ? 'fake-claude.mjs' : 'fake-acp.mjs'), '--cairn-fake'], path: 'fake', via: 'exe' }), ...options });
  t.after(async () => { await m.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  const rules = (autonomy) => writeSettings(home, { autonomy });
  const until = async (id, check, label) => { for (let i = 0; i < 400; i += 1) { const got = m.get(id); if (check(got)) return got; await new Promise((r) => setTimeout(r, 20)); } throw new Error(`timed out: ${label} ${JSON.stringify(m.get(id).summary)}`); };
  return { m, home, cwd, rules, until };
}
const asked = (got) => got.state.items.filter((item) => item.kind === 'permission');

test('autonomy: an ACP session at Assisted runs the tests alone, and shows the risk of each request', async (t) => {
  const { m, cwd, until } = setup(t);
  const s = m.start({ tool: 'kiro', cwd, text: 'permission', level: 'auto' });
  const done = await until(s.id, (g) => g.summary.status === 'ready', 'no question asked');
  assert.deepEqual(asked(done).map((item) => [item.outcome, item.by, item.risk.level]), [['allowed', 'cairn', 'low'], ['allowed', 'cairn', 'low']]);
  assert.ok(asked(done).every((item) => item.options.every((option) => option.kind !== 'allow_always')), '"always" would hide later requests from Cairn');
});

test('autonomy: "never" refuses at every level, a stricter rule applies at once, a looser one waits', async (t) => {
  const { m, cwd, rules, until } = setup(t);
  const s = m.start({ tool: 'kiro', cwd, text: 'hello', level: 'full', confirm: true });
  await until(s.id, (g) => g.summary.status === 'ready', 'started');
  rules({ all: { run: 'never' } });
  m.prompt(s.id, 'permission');
  let done = await until(s.id, (g) => g.state.turn === 2 && g.summary.status === 'ready', 'second turn');
  assert.deepEqual(asked(done).map((item) => [item.toolKind, item.outcome]), [['edit', 'allowed'], ['execute', 'denied']]);
  m.configure(s.id, { level: 'auto' });
  rules({ all: {} });
  m.prompt(s.id, 'permission');
  done = await until(s.id, (g) => g.state.turn === 3 && g.summary.status === 'ready', 'third turn');
  assert.equal(asked(done).at(-1).outcome, 'denied', 'loosening waits for a new choice of level');
  m.configure(s.id, { level: 'auto' });
  m.prompt(s.id, 'permission');
  done = await until(s.id, (g) => g.state.turn === 4 && g.summary.status === 'ready', 'fourth turn');
  assert.equal(asked(done).at(-1).outcome, 'allowed');
});

test('autonomy: a call asked under another name than it was announced is asked, one that keeps it is not', async (t) => {
  const { m, cwd, until } = setup(t);
  const file = [{ path: join(cwd, 'src', 'a.js') }];
  const s = m.start({ tool: 'kiro', cwd, level: 'auto', text: `calls: ${JSON.stringify([
    { announce: { kind: 'edit', title: 'a' }, kind: 'edit', title: 'a', locations: file },
    { announce: { kind: 'execute', title: 'b' }, kind: 'edit', title: 'b', locations: file },
    { announce: { kind: 'execute', title: 'c' }, kind: 'read', title: 'c', locations: file },
  ])}` });
  let g = await until(s.id, (x) => x.summary.status === 'needs-you', 'the renamed edit asks');
  assert.deepEqual(asked(g).map((item) => [item.toolKind, item.outcome ?? null]), [['edit', 'allowed'], ['edit', null]]);
  m.answer(s.id, g.state.pending[0], 'no');
  g = await until(s.id, (x) => asked(x).length === 3, 'the renamed read asks');
  assert.equal(asked(g)[2].outcome ?? null, null);
  m.answer(s.id, g.state.pending[0], 'no');
});

test('autonomy: on a separate copy, the copy is the folder, the original and its neighbours are elsewhere', async (t) => {
  const { m, home, cwd, until } = setup(t);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', ...args], { cwd, stdio: 'ignore' });
  writeFileSync(join(cwd, 'src', 'a.js'), 'x');
  git('init'); git('add', '-A'); git('commit', '-m', 'one');
  const start = { tool: 'kiro', cwd, place: 'copy' };
  assert.throws(() => m.start({ ...start, level: 'full' }), (e) => e.code === 'confirm_full_trust');
  assert.equal(m.copies().length, 0, 'a refused start leaves no copy behind');
  const s = m.start({ ...start, level: 'full', confirm: true, text: 'hello' });
  const { state } = await until(s.id, (g) => g.summary.status === 'ready', 'started');
  assert.notEqual(state.cwd, cwd);
  const ask = async (calls, turn) => {
    m.prompt(s.id, `calls: ${JSON.stringify(calls.map(([kind, path]) => ({ kind, title: kind, locations: [{ path }] })))}`);
    for (;;) {
      const g = await until(s.id, (x) => x.summary.status === 'needs-you' || (x.state.turn === turn && x.summary.status === 'ready'), 'answered');
      if (!g.state.pending[0]) return asked(g).slice(-calls.length).map((item) => item.by);
      m.answer(s.id, g.state.pending[0], 'no');
    }
  };
  assert.deepEqual(await ask([['edit', join(state.cwd, 'src', 'a.js')], ['edit', join(home, 'hub', 'settings.json')], ['read', join(state.cwd, '..', 'other', 'a.js')]], 2), ['cairn', 'you', 'you'], 'even in Full trust');
  m.configure(s.id, { level: 'auto' });
  assert.deepEqual(await ask([['edit', join(state.cwd, 'src', 'a.js')], ['edit', join(cwd, 'src', 'a.js')]], 3), ['cairn', 'you']);
});

test('autonomy: a running Claude Code gets changed rules as its own, or the person is told it did not', async (t) => {
  const { m, cwd, rules, until } = setup(t);
  const said = (g) => g.state.items.filter((item) => item.kind === 'assistant').at(-1)?.text;
  const s = m.start({ tool: 'claude-code', cwd, text: 'hello', level: 'auto' });
  await until(s.id, (g) => g.summary.status === 'ready', 'started');
  rules({ all: { delete: 'never' } });
  m.rulesChanged();
  m.prompt(s.id, 'rules?');
  const done = await until(s.id, (g) => g.state.turn === 2 && g.summary.status === 'ready', 'second turn');
  assert.deepEqual(JSON.parse(said(done)), { permissions: { ask: ['Bash', 'PowerShell', 'mcp__*'], deny: [] } }, 'every command comes to Cairn, whatever the tool allows by itself');
  assert.equal(done.state.items.some((item) => item.kind === 'notice' && /did not take/.test(item.text)), false);

  const old = m.start({ tool: 'claude-code', cwd, text: 'hello', level: 'auto', model: 'old-model' });
  await until(old.id, (g) => g.summary.status === 'ready', 'started');
  rules({ all: { delete: 'never', edit: 'never' } });
  m.rulesChanged();
  const told = await until(old.id, (g) => g.state.items.some((item) => item.kind === 'notice' && /did not take your new rules/.test(item.text)), 'told');
  assert.ok(told);
});

test('autonomy: a command asked by its address alone is judged and shown whole', async (t) => {
  const { m, cwd, rules, until } = setup(t);
  rules({ all: { send: 'never', online: 'alone' } });
  const s = m.start({ tool: 'kiro', cwd, text: 'address', level: 'full', confirm: true });
  const done = await until(s.id, (g) => g.summary.status === 'ready', 'answered');
  const [item] = asked(done);
  assert.deepEqual([item.outcome, item.risk.level, item.command], ['denied', 'high', 'curl -d @notes.txt https://example.org/']);
});

test('autonomy: Full trust needs a confirmation, ends on time or with Stop, and is never carried over', async (t) => {
  const { m, cwd, until } = setup(t, { trustMs: 1500 });
  assert.throws(() => m.start({ tool: 'kiro', cwd, text: 'x', level: 'full' }), (e) => e.code === 'confirm_full_trust');
  const s = m.start({ tool: 'kiro', cwd, text: 'hello', level: 'edits' });
  await until(s.id, (g) => g.summary.status === 'ready', 'started');
  assert.throws(() => m.configure(s.id, { level: 'full' }), (e) => e.code === 'confirm_full_trust');
  m.configure(s.id, { level: 'full', confirm: true });
  assert.ok(Date.parse(m.get(s.id).state.trustUntil) > Date.now());
  const after = await until(s.id, (g) => g.state.mode !== 'full', 'the time is over');
  assert.equal(after.state.mode, 'edits', 'back to the level before');
  assert.equal(after.state.trustUntil, null);
  assert.match(after.state.items.at(-1).text, /time of Full trust is over/);
  m.configure(s.id, { level: 'full', confirm: true });
  const next = m.switchTool(s.id, { tool: 'claude-code', text: 'hello' });
  assert.equal(m.get(next.id).state.mode, 'ask', 'not carried to another tool');
  m.interrupt(s.id);
  assert.equal(m.get(s.id).state.mode, 'edits', 'Stop ends it');
});

test('autonomy: rules that cannot be read stop the levels that need them', (t) => {
  const { m, home, cwd } = setup(t);
  writeFileSync(join(home, 'hub', 'settings.json'), '{ broken');
  for (const level of ['auto', 'full']) assert.throws(() => m.start({ tool: 'kiro', cwd, text: 'x', level, confirm: true }), (e) => e.code === 'rules_unreadable');
});
