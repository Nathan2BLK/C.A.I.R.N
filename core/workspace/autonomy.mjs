// What Cairn answers for the person when an agent asks to act (docs/workspace/REQUIREMENTS.md, R24).
// Everything here is fixed rules: no model is asked, and nothing an agent writes about itself lowers a risk.
//
//   assess(request)  what the action is, how risky (low | medium | high) and why, in plain words
//   decide(...)      allow, ask or deny, from the session's level, the person's rules and the risk
//
// Levels: ask, edits and plan as before; `auto` (Assisted): low risk goes ahead, the rest asks; `full` (Full
// trust): everything goes ahead for a limited time. The person's "ask me" and "never" hold at every level.
// These are limits on what is approved, not a sandbox: what a tool allows by its own settings never asks Cairn.
import { commandRefusal, ordinaryEffects, secretFile } from '../security/command-scope.mjs';
import { editRefusal } from '../security/edit-scope.mjs';
import { isInside, pathApi, realPathOf } from '../security/real-path.mjs';
import { hasStrictRule, ruleFor, strictest } from '../../hub/ui/lib/autonomy-rules.mjs';

/** How long Full trust lasts before Cairn goes back to the level before it. */
export const FULL_TRUST_MINUTES = 60;

// What a command does, read from the whole text and again without its quotes: a word found anywhere counts, so
// quoting or chaining does not hide it. A command built from pieces can still hide what it does.
const COMMAND_SIGNS = [
  ['send', /\bgit(?:\.exe)?\b[^\n;|&]*\bpush\b|\b(?:npm|pnpm|yarn|cargo|gem|poetry|twine|vsce)\b[^\n;|&]*\b(?:publish|upload|push)\b|\bdocker\b[^\n;|&]*\bpush\b|\bgh\b[^\n;|&]*\b(?:create|merge|comment|edit|close|reopen|ready|review|upload|api|run|set|delete|sync|fork)\b|(?<![.\w-])(?:scp|sftp|rsync|ftp|sendmail|mailx?|nc|ncat|netcat|ssh)\b|\bsend-mailmessage\b|\bhttps?\b\s+(?:post|put|patch|delete)\b|\bwget\b[^\n;|&]*--(?:post|body|method)|\b(?:invoke-webrequest|invoke-restmethod|iwr|irm)\b[^\n;|&]*-(?:method|body|infile)|\b(?:deploy|terraform\s+apply|kubectl\s+(?:apply|delete)|aws|gcloud|az|vercel|netlify|flyctl|heroku|wrangler|firebase)\b/i, 'It sends or publishes something outside this computer.'],
  ['delete', /(?:^|[\s;|&('"`/\\])(?:rm|rmdir|rd|del|erase|unlink|shred|remove-item|ri|clear-content|format|mkfs\S*|dd|truncate)(?:\.exe)?(?=[\s"'`)]|$)|\s-delete\b|\bgit\b[^\n;|&]*\b(?:clean|reset|restore|stash|rebase|filter-branch|gc|prune)\b|\bgit\b[^\n;|&]*\bcheckout\s+(?!-b\b|[\w./-]+\s*(?:$|[\n;|&]))|\bgit\b[^\n;|&]*\bswitch\b[^\n;|&]*\s(?:-f|--force|--discard)|\b(?:rimraf|del-cli)\b|\bgit\b[^\n;|&]*\bbranch\b[^\n;|&]*\s-(?:D|d|-delete)|\bdrop\s+(?:table|database)\b|\brmtree\b|\brmSync\b/i, 'It deletes files or throws changes away.'],
  ['install', /\b(?:npm|pnpm|yarn|bun)\b[^\n;|&]*\b(?:install|i|add|ci|update|upgrade|link|dlx|create|exec)\b|\b(?:pip3?|pipx|uv|conda|brew|apt|apt-get|dnf|yum|pacman|winget|choco|scoop|gem|cargo|go|dotnet|code|install-module|install-package|msiexec|dpkg)\b[^\n;|&]*\b(?:install|add|get|sync)\b|\b(?:npx|uvx|bunx)\b|\binstall-(?:module|package)\b|\bmsiexec\b/i, 'It installs or downloads a program.'],
  ['online', /\b(?:curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm|start-bitstransfer|telnet|ping|nslookup|dig)\b|\bhttps?:\/\/|\bgit\b[^\n;|&]*\b(?:clone|fetch|pull|submodule|ls-remote)\b/i, 'It goes online.'],
];
// Case matters here: `-f` fails quietly, `-F` sends a form.
const CURL_SENDS = /\bcurl(?:\.exe)?\b[^\n;|&]*\s(?:-[A-Za-z]*[dFT]|--(?:data|form|json|upload-file|url-query)|-[A-Za-z]*X\s*["']?(?!GET\b|HEAD\b)\w|--request[\s=]+["']?(?!GET\b|HEAD\b)\w)/;
const ELSEWHERE = /(?:^|[\s"'=:,(])(?:~|\/(?!dev\/null\b|[a-z?]{1,2}(?:\s|$))|[A-Za-z]:[\\/]|\.\.(?:[\\/]|\s|$)|\$\{?HOME\b|\$env:|%\w+%)/i;
const RIGHTS = /(?:^|[\s;|&('"`/\\])(?:sudo|doas|su|runas|chmod|chown|icacls|takeown|setx|reg|regedit|schtasks|crontab|systemctl|launchctl|set-executionpolicy)(?:\.exe)?(?=[\s"'`)]|$)/i;

// Tools of a connected service, by the words of their name. An unknown word is never read as harmless.
const words = (name) => String(name ?? '').replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z\d]+/).filter(Boolean);
const SERVICE_SIGNS = [
  ['send', new Set(['send', 'reply', 'forward', 'share', 'publish', 'post', 'push', 'merge', 'invite', 'respond', 'submit', 'deploy', 'comment', 'notify', 'tweet', 'dispatch', 'transfer', 'pay', 'order', 'buy', 'checkout', 'upload'])],
  ['delete', new Set(['delete', 'remove', 'trash', 'purge', 'drop', 'clear', 'destroy', 'archive', 'erase', 'cancel', 'revoke', 'wipe'])],
  ['install', new Set(['install', 'uninstall', 'upgrade'])],
  ['run', new Set(['execute', 'exec', 'run', 'eval', 'evaluate', 'shell', 'sql', 'script', 'start', 'stop', 'restart', 'trigger', 'kill'])],
  ['edit', new Set(['create', 'update', 'edit', 'write', 'set', 'add', 'append', 'insert', 'modify', 'move', 'rename', 'copy', 'label', 'unlabel', 'mark', 'draft', 'save', 'patch', 'replace', 'put', 'schedule', 'apply', 'enable', 'disable', 'change', 'assign', 'close', 'open'])],
];
const SERVICE_READS = new Set(['get', 'list', 'search', 'read', 'find', 'fetch', 'query', 'describe', 'show', 'view', 'count', 'lookup', 'check', 'download', 'suggest']);

const SAY = {
  outside: 'It reads something outside the session folder.', edit: 'It changes something outside the session folder.', run: 'Cairn does not know what this command does.',
  online: 'It goes online.', install: 'It installs a program.', delete: 'It deletes something.', send: 'It sends something out.', other: 'Cairn does not know what this action does.',
};
const RISK = { outside: 'medium', edit: 'medium', run: 'medium', online: 'medium', install: 'high', delete: 'high', send: 'high', other: 'medium' };
const RANK = { low: 0, medium: 1, high: 2 };

/** Questions an agent puts to the person, and plans it wants approved: nobody answers for them. */
const FOR_THE_PERSON = new Set(['AskUserQuestion', 'ExitPlanMode']);

const unquoted = (text) => text.replace(/["'`^\\]/g, '');
const signsOf = (text) => COMMAND_SIGNS.filter(([action, pattern]) => pattern.test(text) || pattern.test(unquoted(text)) || (action === 'send' && CURL_SENDS.test(text)));

/** A tool named "query" or "get" can still write: what its input asks for counts too. */
function inputSigns(input) {
  const text = String(input ?? '');
  const signs = new Set();
  if (/\b(?:delete\s+from|drop\s+(?:table|database|schema|view|index|column|user|role)|truncate\s+(?:table\s+)?\w+)\b/i.test(text)) signs.add('delete');
  if (/\b(?:insert\s+into|update\s+\S+\s+set|merge\s+into|alter\s+(?:table|database|user|role)|create\s+(?:or\s+replace\s+)?(?:table|database|schema|function|view|trigger|user|role)|grant\s+\w+)\b|(?:^|["\s])mutation\b[^"]*\{/i.test(text)) signs.add('edit');
  if (/"method"\s*:\s*"(?:post|put|patch|delete)"/i.test(text)) signs.add('send');
  if (/\bhttps?:\/\//i.test(text)) signs.add('online');
  return signs;
}

function insideRead(cwd, paths, seams) {
  if (!paths.length) return false;
  const api = pathApi(seams.platform ?? process.platform);
  const root = realPathOf(cwd, seams);
  return paths.every((path) => { if (!api.isAbsolute(path)) return false; const real = realPathOf(path, seams); return Boolean(real && root && isInside(root, real, { platform: seams.platform, allowEqual: true })); });
}

/**
 * @param {{ kind: string, name?: string|null, title?: string|null, paths?: string[], command?: string|null, start?: string|null, input?: string|null }} request
 * @param {{ cwd: string, cairnHome?: string|null, seen?: { web: boolean, service: boolean }, seams?: object }} context
 *   `seen`: what the session has already read from outside
 * @returns {{ actions: string[], level: 'low'|'medium'|'high', reason: string, known: boolean, guarded: string|null }}
 *   `known`: Cairn is sure these are all the actions; `guarded`: why no level goes ahead with it
 */
export function assess({ kind, name = null, title = null, paths = [], command = null, start = null, input = null }, { cwd, cairnHome = null, seen = {}, seams = {} }) {
  const result = (actions, level, reason, extra = {}) => ({ actions, level, reason, known: true, guarded: null, ...extra });
  let found;
  if (FOR_THE_PERSON.has(name)) return result(['other'], 'medium', 'The agent asks you a question.', { guarded: 'The agent asks you a question.' });
  if (kind === 'agent' || kind === 'plan' || kind === 'think' || name === 'Skill') return result([], 'low', 'It only organises the work: each action it leads to is checked too.');
  if (kind === 'execute') {
    const refusal = commandRefusal(cwd, command, { ...seams, start });
    if (refusal === null) {
      const { writes, code } = ordinaryEffects(command, seams);
      // Tests and builds run what the agent may have just written: a rule cannot be sure of them, and after content
      // from outside that code may be someone else's idea.
      found = code && seen.changed
        ? result(['run'], 'medium', 'It runs the project’s own code, which the agent changed after reading content from outside.', { known: false, exposed: true })
        : result(writes ? ['run', 'edit'] : ['run'], 'low', 'Everyday work inside the session folder.', { known: !code });
    }
    else {
      const text = String(command ?? '');
      const signs = signsOf(text);
      const rights = RIGHTS.test(text) || RIGHTS.test(unquoted(text));
      const elsewhere = /outside the session folder|your home folder|another drive/.test(refusal) || ELSEWHERE.test(text.split(cwd).join('.').replace(/\b[a-z][\w+.-]*:\/\/\S*/gi, ''));
      const level = rights ? 'high' : signs.reduce((worst, [action]) => (RANK[RISK[action]] > RANK[worst] ? RISK[action] : worst), 'medium');
      const reason = rights ? 'It changes rights or settings of this computer.' : signs[0]?.[2] ?? (text ? `Not a command Cairn knows as ordinary work: ${refusal}.` : 'The tool did not say which command.');
      found = result(['run', ...signs.map(([action]) => action), ...(elsewhere ? ['outside'] : [])], level, reason, { known: false, rights });
    }
  } else if (kind === 'edit' || kind === 'move') {
    const refusal = paths.length ? paths.map((path) => editRefusal(cwd, path, seams)).find(Boolean) ?? null : 'the tool did not say which file';
    found = kind === 'edit' && !refusal ? result(['edit'], 'low', 'It changes a file inside the session folder.') : result(['edit'], 'medium', kind === 'move' ? 'It moves or renames files.' : `It changes a file that is not ordinary work: ${refusal}.`);
  } else if (kind === 'delete') found = result(['delete'], 'high', 'It deletes files.');
  else if (kind === 'read' || kind === 'search') {
    if (!insideRead(cwd, paths, seams)) found = result(['outside'], 'medium', SAY.outside);
    else found = paths.some(secretFile) ? result([], 'medium', 'It reads a file that may hold a password or a key.') : result([], 'low', 'It reads inside the session folder.', { inside: true });
  }
  else if (kind === 'fetch') {
    // With a command it is a command that goes online, and it can also send: the address alone does not say so.
    const signs = signsOf(command ?? '').filter(([action]) => action !== 'online');
    if (!command) found = result(['online'], 'medium', SAY.online);
    else found = result(['run', 'online', ...signs.map(([action]) => action)], signs.length ? 'high' : 'medium', signs[0]?.[2] ?? 'It is a command that goes online.', { known: false });
  }
  else {
    // A connected service (MCP) or a tool Cairn does not know. `name` is the tool's own identifier; a title may be
    // the agent's words, so it can raise the risk and never lower it.
    const tool = words(/^mcp__.+?__(.+)$/.exec(name ?? '')?.[1] ?? name);
    const said = [...tool, ...words(title)];
    const sent = inputSigns(input);
    const actions = SERVICE_SIGNS.filter(([action, list]) => sent.has(action) || said.some((word) => list.has(word))).map(([action]) => action);
    const draft = tool.includes('draft') && !tool.includes('send');
    const list = draft ? actions.filter((action) => action !== 'send') : actions;
    if (list.length) found = result(list, list.reduce((worst, action) => (RANK[RISK[action]] > RANK[worst] ? RISK[action] : worst), 'medium'), list[0] === 'edit' ? 'It changes something in a connected service.' : list[0] === 'run' ? 'It runs something in a connected service.' : SAY[list[0]], { known: Boolean(name) });
    // An address chosen by the agent: a page can be read that way, and so can something private be given away.
    else if (sent.has('online')) found = result(['online'], 'medium', SAY.online);
    else if (kind === 'mcp' && SERVICE_READS.has(tool[0])) found = result(['outside'], 'low', 'It reads from a service you connected.');
    // Only a title says it reads: a rule of the person may let it go, the Assisted level alone does not.
    else if (!name && said.some((word) => SERVICE_READS.has(word))) found = result(['outside'], 'medium', SAY.outside, { known: false });
    else found = result(['other'], 'medium', SAY.other, { known: false });
  }
  // After reading something private or written by others, what goes out may carry it, or may be someone else's idea.
  if (found.actions.includes('send') && (seen.web || seen.service)) Object.assign(found, { level: 'high', reason: `${found.reason} The agent may have read content from outside in this session: check that it is what you asked for.`, exposed: true });
  else if (found.actions.includes('online') && seen.service) Object.assign(found, { level: 'high', reason: `${found.reason} The agent may have read private content in this session: check the address.`, exposed: true });
  if (cairnHome && touchesCairn(cwd, cairnHome, { paths, text: `${command ?? ''}\n${input ?? ''}` })) Object.assign(found, { level: 'high', reason: 'It touches Cairn’s own settings, where your rules are.', guarded: 'It touches Cairn’s own settings, where your rules are.' });
  else if (!['read', 'search', 'fetch'].includes(kind) && found.level !== 'low' && touchesToolSettings(cwd, { paths, text: `${command ?? ''}\n${input ?? ''}` })) Object.assign(found, { guarded: 'It touches the settings of an AI tool, which decide what comes to Cairn.' });
  return found;
}

/** Where the AI tools keep what they allow by themselves: an agent that writes there could stop Cairn being asked. */
const TOOL_SETTINGS = /(?:^|[^\w.-])\.(?:claude|copilot|kiro|codex|mcp)(?![\w-])/;
function touchesToolSettings(cwd, { paths, text }) {
  const own = slashed(cwd).replace(/\/$/, '');
  return [...paths, text, unquoted(String(text))].some((one) => TOOL_SETTINGS.test(slashed(one).split(own).join(' ')));
}
const slashed = (value) => String(value).replace(/\\+/g, '/').toLowerCase();

/** An agent must not loosen its own rules: Cairn's state folder is always asked (the session's own folder aside). */
function touchesCairn(cwd, cairnHome, { paths, text }) {
  const flat = (value) => String(value).replace(/\\+/g, '/').toLowerCase();
  const home = flat(cairnHome).replace(/\/$/, '');
  const own = flat(cwd).replace(/\/$/, '');
  // A chat, or a copy, lives inside Cairn's own folder: from there, going up is enough to reach the settings.
  if (own.startsWith(`${home}/`) && /(?:^|[^\w.])\.\.(?![\w.])/.test(`${flat(text)}\n${unquoted(String(text))}`)) return true;
  // Once as written, once without the quotes that could cut the name in two.
  for (const left of [text, unquoted(String(text))].map((one) => flat(one).split(own).join(' '))) {
    if (left.includes(home) || /(?:^|[^\w.-])\.cairn(?![\w-])/.test(left)) return true;
  }
  return paths.some((path) => { const at = flat(path); return (at === home || at.startsWith(`${home}/`)) && !(at === own || at.startsWith(`${own}/`)); });
}

/**
 * @param {{ level: string, risk: object, rules: object, agents: string[] }} input `agents`: who may be asking
 * @returns {{ answer: 'allow'|'ask'|'deny', why: string|null, rule: string|null }} `why`: for the person, when it is not plain
 */
export function decide({ level, risk, rules, agents = [] }) {
  const answers = risk.actions.map((action) => [action, ruleFor(rules, action, agents)]);
  const worst = answers.length ? strictest(answers.map(([, answer]) => answer)) : '';
  if (worst === 'never') return { answer: 'deny', rule: 'never', why: 'Your rules never allow this.' };
  if (risk.guarded) return { answer: 'ask', rule: null, why: risk.guarded };
  if (worst === 'ask') return { answer: 'ask', rule: 'ask', why: 'Your rules ask you about this.' };
  if (risk.inside) return { answer: 'allow', rule: null, why: 'It reads inside the session folder.' };
  if (level === 'edits' && risk.level === 'low' && risk.actions.join() === 'edit') return { answer: 'allow', rule: null, why: 'Accept edits: a file inside the session folder.' };
  if (level !== 'auto' && level !== 'full') return { answer: 'ask', rule: null, why: null };
  // A command Cairn cannot read could be the very thing a rule holds back.
  if (!risk.known && hasStrictRule(rules, ['delete', 'send', 'install', 'online', 'edit', 'outside'])) return { answer: 'ask', rule: null, why: 'Cairn cannot tell whether this does something your rules hold back.' };
  if (risk.exposed && hasStrictRule(rules, ['send'])) return { answer: 'ask', rule: null, why: 'It could carry away what the agent read, and your rules hold back sending.' };
  if (level === 'full') return { answer: 'allow', rule: null, why: 'Full trust.' };
  if (risk.level === 'low') return { answer: 'allow', rule: null, why: 'Low risk.' };
  if (worst === 'alone' && risk.actions.every((action) => ruleFor(rules, action, agents) === 'alone') && !risk.exposed && !risk.rights) return { answer: 'allow', rule: 'alone', why: 'Your rules let this go ahead.' };
  return { answer: 'ask', rule: null, why: null };
}

/** What a finished or allowed action has shown the agent from outside the folder. */
export function seenAfter(seen, { kind, name = null, risk = null }) {
  // `changed`: files may have been written after that content was read.
  const wrote = ['edit', 'move', 'delete', 'mcp', 'other'].includes(kind) || risk?.actions.some((action) => action === 'edit' || (risk.level !== 'low' && ['run', 'delete'].includes(action)));
  if ((seen.web || seen.service) && wrote && name !== 'Skill') seen = { ...seen, changed: true };
  if (kind === 'fetch' || risk?.actions.includes('online')) return { ...seen, web: true };
  if (kind === 'mcp' || risk?.actions.includes('outside') || (kind === 'other' && name !== 'Skill')) return { ...seen, service: true };
  return seen;
}
