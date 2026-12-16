// The secret rules are the shared ones (core/security/secrets.mjs): backup used to keep its own four.
import { findSecretCategory, scanText } from '../security/secrets.mjs';

// A query or fragment key that carries a credential (`?token=…`, `#access_token=…`).
const CREDENTIAL_PARAMETER = /[?#&](?:[\w-]*token|key|secret|password|passwd|pwd|auth[\w-]*|sig|signature)=/i;

export function validateGitRemote(remote) {
  if (typeof remote !== 'string' || remote.trim() === '') throw new Error('Backup remote is required');
  const value = remote.trim();
  if (/[\u0000-\u001f]/.test(value)) throw new Error('Backup remote must be one line without control characters');
  if (/[A-Za-z][A-Za-z0-9+.-]{0,30}:\/\/[^/\s]+@/.test(value)) {
    throw new Error('Backup remote must not contain embedded credentials');
  }
  // A token in the query string, or anywhere in the URL (CLI audit finding 37): it would be stored in
  // config.json, and every later backup run would then refuse that file as a secret.
  const secret = scanForSecrets(value);
  if (secret.length > 0 || CREDENTIAL_PARAMETER.test(value)) {
    throw new Error(`Backup remote must not contain embedded credentials (${secret[0] ?? 'a credential parameter'}): use SSH or a git credential helper`);
  }
  if (/^(?:[^@\s:/]+)@[^:\s/]+:[^\s]+$/.test(value) || /^ssh:\/\/(?:[^@\s]+@)?[^/\s]+\/[^\s]+$/.test(value)) return value;
  if (/^https:\/\/[^/\s?#]+\/[^\s?#]+$/.test(value)) return value;
  if (/^https:\/\//.test(value) && /[?#]/.test(value)) throw new Error('Backup remote must not have a query string or fragment (?… or #…): a git URL has none');
  // Local: a drive letter, a UNC share, an absolute POSIX path (spaces allowed: "My Drive/backup.git"), file://.
  if (/^[A-Za-z]:[\\/]|^\\\\|^\/\S/.test(value) || /^file:\/\/\S/.test(value)) return value;
  throw new Error('Backup remote must be an HTTPS, SSH, or local git URL');
}

const asText = (bytes) => (Buffer.isBuffer(bytes) ? bytes.toString('utf8') : String(bytes));

/** Line-level secret findings, [{ line, category }] (never the matched text); [] for a binary file. */
export function scanLinesForSecrets(bytes) {
  const text = asText(bytes);
  if (text.includes('\0')) return [];
  return scanText(text);
}

/** The kinds of secret found in a text ([] for none or a binary file). */
export function scanForSecrets(bytes) {
  const text = asText(bytes);
  if (text.includes('\0')) return [];
  const category = findSecretCategory(text);
  return category ? [category] : [];
}
