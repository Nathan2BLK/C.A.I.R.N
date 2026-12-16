// The one secret rule set of Cairn. Every check that asks "does this look like a key, token or password?"
// reads it: brain writes, export, share and ingest, `cairn security scan`, the brain guard and push checks,
// `cairn backup run`, the MCP output filter and the redaction of transcripts and support reports.
//
// Rules are written to run in linear time on any input (no nested or unbounded overlapping quantifiers;
// every look-ahead is bounded), because they run on whole files up to 5 MB, on one line at a time, and in
// the single-threaded MCP server. test/secret-rules.test.mjs holds a positive and a negative sample for
// every rule and a time bound on a 200 kB adversarial line.
//
// Text is matched as written, then once more with invisible format characters removed and NFKC applied,
// so a zero-width space or a bidi mark inside a token does not hide it.

// The names a credential is stored under, in a key such as DB_PASSWORD, "api_key", client_secret,
// aws_secret_access_key or GITHUB_TOKEN (a prefix or a suffix around the word is allowed).
// Matched without regard to case, but a suffix must start with a separator or a capital letter
// (api_key_id, secretKey), so `tokenize=` or `secretary:` are not credential keys.
const anyCase = (word) => word.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`);
const KEY_WORDS = (words) => `(?:${words.map(anyCase).join('|')})`;
const KEY = `${KEY_WORDS(['password', 'passwd', 'passphrase', 'pwd', 'secret', 'token', 'credential', 'apikey', 'api_key', 'api-key', 'accesskey', 'access_key', 'access-key', 'privatekey', 'private_key', 'private-key'])}[sS]?`;
const PASSWORD_KEY = `${KEY_WORDS(['password', 'passwd', 'passphrase', 'pwd', 'secret'])}[sS]?`;
const KEY_TAIL = String.raw`(?:[_.-][A-Za-z0-9_.-]{0,40}|[A-Z][A-Za-z0-9_]{0,40})?["']?[ \t]{0,8}[:=][ \t]{0,8}`;
const VALUE = String.raw`[^\s"'\x60<>{}$()\[\],;]`;

// A value that only names where the secret is, or stands for one: an example or test value, a file name.
// (An environment variable name, all capitals, is checked apart: case matters there.)
const PLACEHOLDER = /example|placeholder|changeme|change-me|redacted|dummy|sample|fake|(?:^|[^a-z])test(?:[^a-z]|$)|not-a-real|your[-_ ]|xxxx|^[$%]|\*{3}|\.{3}|<|^(?:none|null|nil|true|false|undefined|empty|unset|password|passwd|secret|token|hidden|masked)$|^[\w./-]*\.(?:json|ya?ml|toml|env|txt|md|pem|key|crt|cfg|conf|ini)$/i;
const notPlaceholder = (match, groups) => {
  const value = groups?.value ?? match;
  // An all-capitals name is an environment variable (case matters there, so it is checked apart).
  return !PLACEHOLDER.test(value) && !/^[A-Z][A-Z0-9_]*$/.test(value);
};
// A quoted value with no digit still counts when it mixes capitals and small letters (a generated key);
// a plain word or a phrase in small letters (`token: 'refresh-token'`) does not.
const randomLooking = (match, groups) => notPlaceholder(match, groups)
  && (/\d/.test(groups.value) || (/[a-z]/.test(groups.value) && /[A-Z]/.test(groups.value)));

const rule = (category, source, flags = '', accept = null) => Object.freeze({
  category,
  pattern: new RegExp(source, flags),
  global: new RegExp(source, flags.includes('g') ? flags : `${flags}g`),
  accept,
});

export const SECRET_RULES = Object.freeze([
  rule('private key', String.raw`-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----`),
  rule('private key', String.raw`PuTTY-User-Key-File-\d{1,2}:`),
  rule('GitHub token', String.raw`\bgh[pousr]_[A-Za-z0-9]{30,}\b`),
  rule('GitHub fine-grained token', String.raw`\bgithub_pat_[A-Za-z0-9_]{22,}\b`),
  rule('GitLab token', String.raw`\bglpat-[A-Za-z0-9_-]{20,}`),
  // Split so that this file does not match its own rules.
  rule('Azure storage connection string', String.raw`DefaultEndpointsProtocol=https;AccountName=[^;\s]{1,256};AccountKey` + String.raw`=[A-Za-z0-9+/=]{20,}`, 'i'),
  rule('Azure connection string', String.raw`Endpoint=(?:https|sb):\/\/[^;\s]{1,256};SharedAccessKeyName=[^;\s]{1,256};SharedAccessKey` + String.raw`=[A-Za-z0-9+/=]{16,}`, 'i'),
  rule('Azure SAS token', String.raw`[?&]sig=[A-Za-z0-9%+/=]{30,}`),
  rule('Azure client secret', String.raw`(?:^|[^A-Za-z0-9_~.-])[A-Za-z0-9_~.-]{3}\dQ~[A-Za-z0-9_~.-]{31,34}(?![A-Za-z0-9_~.-])`),
  rule('Bitbucket token', String.raw`\bATBB[A-Za-z0-9_-]{20,}`),
  rule('Bitbucket token', String.raw`\bbbp_[A-Za-z0-9_-]{20,}`),
  rule('Atlassian token', String.raw`\bATATT3[A-Za-z0-9_-]{20,}`),
  rule('AWS access key', String.raw`\b(?:AKIA|ASIA)[0-9A-Z]{16}\b`),
  rule('Slack token', String.raw`\bxox[abprse]-[A-Za-z0-9-]{10,}`),
  rule('Slack token', String.raw`\bxapp-[A-Za-z0-9-]{20,}`),
  rule('Slack webhook', String.raw`hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9_\/-]{20,}`),
  rule('Discord webhook', String.raw`discord(?:app)?\.com\/api\/webhooks\/\d{5,30}\/[A-Za-z0-9_-]{30,}`),
  rule('JWT', String.raw`\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}`),
  rule('Google API key', String.raw`\bAIza[0-9A-Za-z_-]{35}`),
  rule('Google OAuth token', String.raw`\bya29\.[A-Za-z0-9_-]{30,}`),
  rule('Hugging Face token', String.raw`\bhf_[A-Za-z0-9]{30,}`),
  rule('Stripe key', String.raw`\b[rs]k_live_[A-Za-z0-9]{20,}`),
  rule('SendGrid key', String.raw`\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}`),
  rule('package token', String.raw`\bnpm_[A-Za-z0-9]{30,}`),
  rule('package token', String.raw`:_authToken[ \t]{0,8}=[ \t]{0,8}(?![$"'])[^\s]{16,}`),
  rule('package token', String.raw`\bpypi-AgE[A-Za-z0-9_-]{50,}`),
  // A digit somewhere in the key, checked on the match: a look-ahead at every `sk-` cost 200 steps each.
  rule('OpenAI key', String.raw`\bsk-[A-Za-z0-9_-]{20,}`, '', (match) => /\d/.test(match)),
  rule('connection string', String.raw`\b(?:AccountKey|Password|SharedAccessKey)=[^\s;]{8,}`, 'i', (match) => !PLACEHOLDER.test(match.replace(/^[^=]*=/, ''))),
  // The scheme is bounded (L1: an unbounded one made this rule quadratic on a long line).
  rule('URL credentials', String.raw`\b[a-z][a-z0-9+.-]{0,30}:\/\/[^/\s:@]{1,256}:[^@\s/]{1,256}@`, 'i'),
  rule('authorization token', String.raw`\bBearer[ \t]{1,8}(?=[A-Za-z0-9._~+/=-]{0,200}?[A-Za-z])[A-Za-z0-9._~+/=-]{30,}`),
  rule('authorization token', String.raw`\bAuthorization:[ \t]{0,8}Basic[ \t]{1,8}[A-Za-z0-9+/]{16,}`, 'i'),
  // KEY = value, unquoted or quoted, without spaces: a letter and a digit, 12 characters at least.
  rule('credential assignment', String.raw`${KEY}${KEY_TAIL}["']?(?<value>(?=${VALUE}{0,200}?\d)(?=${VALUE}{0,200}?[A-Za-z])${VALUE}{12,})`, '', notPlaceholder),
  // KEY = "value" in quotes, one word of 8 characters at least, with a digit or mixed case.
  rule('credential assignment', String.raw`${KEY}${KEY_TAIL}(?<quote>["'])(?<value>${VALUE}{8,200})\k<quote>`, '', randomLooking),
  // A passphrase in quotes (words and spaces) under a password or secret key: a letter and a digit. No
  // brackets, commas or semicolons, so code between two string literals is not read as one.
  rule('credential assignment', String.raw`${PASSWORD_KEY}${KEY_TAIL}(?<quote>["'])(?<value>(?=[^"'\r\n]{0,200}?\d)(?=[^"'\r\n]{0,200}?[A-Za-z])[^"'\r\n<>{}$()\[\],;]{8,200})\k<quote>`, '', notPlaceholder),
]);

// Invisible characters (zero-width, bidi marks, soft hyphen...) and compatibility forms (full-width letters).
const FORMAT_CHARACTERS = /\p{Cf}/gu;
/** The text the rules see a second time: NFKC, without format characters. */
export function visibleText(text) {
  return String(text).normalize('NFKC').replace(FORMAT_CHARACTERS, '');
}

function matches(found, text) {
  for (const entry of SECRET_RULES) {
    if (!entry.accept) {
      if (entry.pattern.test(text)) return found(entry);
      continue;
    }
    entry.global.lastIndex = 0;
    for (const match of text.matchAll(entry.global)) {
      if (entry.accept(match[0], match.groups)) return found(entry);
    }
  }
  return null;
}

/** The kind of the first secret found in `text` ('GitHub token', 'credential assignment'...), or null. */
export function findSecretCategory(text) {
  const value = String(text ?? '');
  const category = matches((entry) => entry.category, value);
  if (category) return category;
  const visible = visibleText(value);
  return visible === value ? null : matches((entry) => entry.category, visible);
}

export function assertNoSecrets(text) {
  const category = findSecretCategory(text);
  if (category) throw new Error(`Refused: content looks like a ${category}. Remove it or reference where it is stored.`);
}

/** Line-level findings for a text: [{ line, category }], never the matched text. */
export function scanText(text) {
  const findings = [];
  for (const [index, line] of String(text).split(/\r\n|\r|\n/).entries()) {
    const category = findSecretCategory(line);
    if (category) findings.push({ line: index + 1, category });
  }
  return findings;
}

function redactOnce(text, counter) {
  let result = text;
  for (const entry of SECRET_RULES) {
    entry.global.lastIndex = 0;
    result = result.replace(entry.global, (...args) => {
      const match = args[0];
      const groups = typeof args.at(-1) === 'object' ? args.at(-1) : undefined;
      if (entry.accept && !entry.accept(match, groups)) return match;
      counter.count += 1;
      counter.categories.add(entry.category);
      if (entry.category === 'URL credentials') return match.replace(/^([a-z][a-z0-9+.-]{0,30}:\/\/)[^@]*@$/i, '$1[redacted]@');
      // Keep what came before the secret on the same match (a key name, a separator).
      const lead = entry.category === 'Azure client secret' ? (/^[^A-Za-z0-9_~.-]/.exec(match)?.[0] ?? '') : '';
      return `${lead}[redacted: ${entry.category}]`;
    });
  }
  return result;
}

/**
 * Replaces every match of the secret rules in `text` with `[redacted: <category>]`.
 * Returns { text, count, categories }. URL credentials keep the scheme and host, losing only the login.
 * A secret hidden by invisible characters is redacted in the cleaned text (NFKC, no format characters).
 */
export function redactSecrets(text) {
  const counter = { count: 0, categories: new Set() };
  let result = redactOnce(String(text ?? ''), counter);
  if (findSecretCategory(result)) result = redactOnce(visibleText(result), counter);
  return { text: result, count: counter.count, categories: [...counter.categories] };
}
