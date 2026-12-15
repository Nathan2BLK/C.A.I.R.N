const SECRET_PATTERNS = [
  { code: 'PRIVATE_KEY', pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { code: 'GITHUB_TOKEN', pattern: /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/ },
  { code: 'AWS_ACCESS_KEY', pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/ },
  { code: 'GENERIC_SECRET', pattern: /\b(?:api[_-]?key|client[_-]?secret|access[_-]?token|password)\s*[:=]\s*["'][^"'\r\n]{8,}["']/i },
];

export function validateGitRemote(remote) {
  if (typeof remote !== 'string' || remote.trim() === '') throw new Error('Backup remote is required');
  const value = remote.trim();
  if (/[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/\s]+@/.test(value)) {
    throw new Error('Backup remote must not contain embedded credentials');
  }
  if (/^(?:[^@\s:/]+)@[^:\s/]+:[^\s]+$/.test(value) || /^ssh:\/\/(?:[^@\s]+@)?[^/\s]+\/[^\s]+$/.test(value)) return value;
  if (/^https:\/\/[^/\s]+\/[^\s]+$/.test(value)) return value;
  if (/^[A-Za-z]:[\\/]|^\\\\|^\/[^\s]+$/.test(value)) return value;
  throw new Error('Backup remote must be an HTTPS, SSH, or local git URL');
}

/** Line-level secret findings, [{ line, category }] (never the matched text); [] for a binary file. */
export function scanLinesForSecrets(bytes) {
  const text = Buffer.isBuffer(bytes) ? bytes.toString('utf8') : String(bytes);
  if (text.includes('\0')) return [];
  const findings = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    for (const { code, pattern } of SECRET_PATTERNS) {
      if (pattern.test(line)) findings.push({ line: index + 1, category: code });
    }
  }
  return findings;
}

export function scanForSecrets(bytes) {
  const text = Buffer.isBuffer(bytes) ? bytes.toString('utf8') : String(bytes);
  if (text.includes('\0')) return [];
  return SECRET_PATTERNS.filter(({ pattern }) => pattern.test(text)).map(({ code }) => code);
}
