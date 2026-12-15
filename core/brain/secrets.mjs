const SECRET_RULES = [
  ['private key', /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{30,}\b/],
  ['Azure storage connection string', new RegExp('DefaultEndpointsProtocol=https;AccountName=[^;\\s]+;AccountKey=' + '[A-Za-z0-9+/=]{20,}', 'i')],
  ['Azure connection string', new RegExp('Endpoint=(?:https|sb):\\/\\/[^;\\s]+;SharedAccessKeyName=[^;\\s]+;SharedAccessKey=' + '[A-Za-z0-9+/=]{16,}', 'i')],
  ['Bitbucket token', /\bATBB[A-Za-z0-9_-]{20,}\b/],
  ['Bitbucket token', /\bbbp_[A-Za-z0-9_-]{20,}\b/],
  ['Atlassian token', /\bATATT3[A-Za-z0-9_-]{20,}\b/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Slack token', /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\b/],
  ['connection string', /\b(?:AccountKey|Password|SharedAccessKey)=\S{8,}/i],
  ['URL credentials', /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^@\s/]+@/i],
  ['credential assignment', /\b(?:password|passwd|pwd|secret|api[_-]?key|token)\s*[:=]\s*["']?(?=[^\s"'`<>{}$]*\d)(?=[^\s"'`<>{}$]*[A-Za-z])[^\s"'`<>{}$]{12,}/i],
  ['authorization token', /\bBearer\s+(?=[A-Za-z0-9._~+/-]*\d)[A-Za-z0-9._~+/-]{30,}\b/],
  ['GitHub fine-grained token', /\bgithub_pat_[A-Za-z0-9_]{22,}\b/],
  ['package token', /\bnpm_[A-Za-z0-9]{30,}\b/],
  ['OpenAI key', /\bsk-(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{20,}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
];

export function findSecretCategory(text) {
  return SECRET_RULES.find(([, pattern]) => pattern.test(String(text)))?.[0] ?? null;
}

export function assertNoSecrets(text) {
  const category = findSecretCategory(text);
  if (category) throw new Error(`Refused: content looks like a ${category}. Remove it or reference where it is stored.`);
}

/**
 * Replaces every match of the secret rules in `text` with `[redacted: <category>]`.
 * Returns { text, count, categories }. URL credentials keep the scheme and host, losing only the login.
 */
export function redactSecrets(text) {
  let result = String(text);
  let count = 0;
  const categories = new Set();
  for (const [category, pattern] of SECRET_RULES) {
    const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
    result = result.replace(global, (match) => {
      count += 1;
      categories.add(category);
      if (category === 'URL credentials') return match.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@]*@$/i, '$1[redacted]@');
      return `[redacted: ${category}]`;
    });
  }
  return { text: result, count, categories: [...categories] };
}
