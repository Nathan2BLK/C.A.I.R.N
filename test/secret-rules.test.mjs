// The one secret rule set (core/security/secrets.mjs): a positive and a negative sample for every rule,
// the same answer from every consumer (brain guard, security scan, backup), and a time bound per rule.
// Every fake value is assembled at runtime from parts, so this file never matches a secret scanner itself
// (GitHub push protection, `cairn security scan --path .`).
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  findSecretCategory, redactSecrets, scanText, SECRET_RULES, visibleText,
} from '../core/security/secrets.mjs';
import { findSecretCategory as brainFind } from '../core/brain/secrets.mjs';
import { scanForSecrets, scanLinesForSecrets } from '../core/install/security.mjs';
import { scanText as scanFromSecurityScan } from '../core/security/scan.mjs';

const j = (...parts) => parts.join('');
const run = (character, count) => character.repeat(count);
// A random-looking run of letters and digits of `length`, from a fixed seed (stable across runs).
const noise = (length, alphabet = 'aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW1xYz') => Array.from({ length }, (_, index) => alphabet[(index * 7 + 3) % alphabet.length]).join('');
const upper = (length) => noise(length, 'ABCDEFGHJKLMNPQRSTUVWXYZ234567');

// [category, positive sample, negative sample (close, but not a secret)]
const CORPUS = [
  ['private key', j('-----BEGIN ', 'RSA PRIVATE KEY-----'), '-----BEGIN PUBLIC KEY-----'],
  ['private key', j('-----BEGIN ', 'PRIVATE KEY-----'), 'the private key lives in the vault'],
  ['private key', j('-----BEGIN ', 'OPENSSH PRIVATE KEY-----'), '-----BEGIN CERTIFICATE-----'],
  ['private key', j('-----BEGIN ', 'PGP PRIVATE KEY BLOCK-----'), '-----BEGIN PGP PUBLIC KEY BLOCK-----'],
  ['private key', j('PuTTY-User-', 'Key-File-3: ssh-ed25519'), 'PuTTY user key files end in .ppk'],
  ['GitHub token', j('gh', 'p_', noise(36)), 'ghp_short'],
  ['GitHub fine-grained token', j('github', '_pat_', noise(22), '_', noise(59)), 'github_pat_ is the prefix'],
  ['GitLab token', j('gl', 'pat-', noise(20)), 'glpat-short'],
  ['Azure storage connection string', j('DefaultEndpointsProtocol=https;AccountName=acct;Account', 'Key=', noise(40), '=='), 'DefaultEndpointsProtocol=https;AccountName=acct;EndpointSuffix=core.windows.net'],
  ['Azure connection string', j('Endpoint=sb://ns.servicebus.windows.net/;SharedAccessKeyName=root;SharedAccess', 'Key=', noise(40)), 'Endpoint=sb://ns.servicebus.windows.net/;EntityPath=queue'],
  ['Azure SAS token', j('https://acct.blob.core.windows.net/c?sv=2022-11-02&', 'sig=', noise(43), '%3D'), 'https://example.com/?sig=short'],
  ['Azure client secret', j('client ', noise(3), '8Q', '~', noise(34)), 'version 1.8Q~ release'],
  ['Bitbucket token', j('ATBB', noise(28)), 'ATBB short'],
  ['Bitbucket token', j('bb', 'p_', noise(28)), 'bbp_short'],
  ['Atlassian token', j('ATATT', '3', noise(40)), 'ATATT3 short'],
  ['AWS access key', j('AK', 'IA', upper(16)), 'AKIA is the prefix of an access key'],
  ['AWS access key', j('AS', 'IA', upper(16)), 'ASIAN cooking'],
  ['Slack token', j('xo', 'xb-', noise(10), '-', noise(12)), 'xoxb- is a Slack bot prefix'],
  ['Slack token', j('xa', 'pp-1-', noise(30)), 'xapp-1'],
  ['Slack webhook', j('https://hooks.slack', '.com/services/T0000/B0000/', noise(24)), 'https://hooks.slack.com/services/'],
  ['Discord webhook', j('https://discord', '.com/api/webhooks/123456789012/', noise(60)), 'https://discord.com/api/webhooks/'],
  ['JWT', j('ey', 'J', noise(30), '.', 'ey', 'J', noise(30), '.', noise(30)), 'eyJhbGciOiJIUzI1NiJ9 alone'],
  ['Google API key', j('AI', 'za', noise(35)), 'AIza short'],
  ['Google OAuth token', j('ya', '29.', noise(40)), 'ya29. short'],
  ['Hugging Face token', j('h', 'f_', noise(34)), 'hf_hub_download'],
  ['Stripe key', j('sk', '_live_', noise(24)), 'sk_live_ prefix'],
  ['Stripe key', j('rk', '_live_', noise(24)), 'rk_live_ prefix'],
  ['SendGrid key', j('S', 'G.', noise(22), '.', noise(43)), 'SG.name.value'],
  ['package token', j('np', 'm_', noise(36)), 'npm_config_cache'],
  ['package token', j('//registry.npmjs.org/:_auth', 'Token=', noise(36)), '//registry.npmjs.org/:_authToken=${NPM_TOKEN}'],
  ['package token', j('pyp', 'i-AgE', noise(60)), 'pypi-AgE short'],
  ['OpenAI key', j('s', 'k-', noise(40)), 'sk-learn is a library'],
  ['OpenAI key', j('s', 'k-ant-api03-', noise(40)), 'sk-ant- prefix'],
  ['connection string', j('Server=db;Pass', 'word=', noise(14), ';'), 'Server=db;Password=${DB_PASSWORD};'],
  ['URL credentials', j('postgres://user:', noise(10), '@db.example.com/app'), 'postgres://db.example.com/app'],
  ['authorization token', j('Authorization: Bear', 'er ', noise(40)), 'Authorization: Bearer <token>'],
  ['authorization token', j('Bear', 'er ', run('abcdefghij', 4)), 'Bearer of bad news'],
  ['authorization token', j('Authorization: Ba', 'sic ', noise(24)), 'Authorization: Basic realm'],
  ['credential assignment', j('DB_PASS', 'WORD=', noise(16)), 'DB_PASSWORD=${DB_PASSWORD}'],
  ['credential assignment', j('SECRET', '_KEY=', noise(20)), 'SECRET_KEY=SECRET_KEY_FROM_VAULT'],
  ['credential assignment', j('GITHUB', '_TOKEN=', noise(24)), 'GITHUB_TOKEN=${{ secrets.GITHUB_TOKEN }}'],
  ['credential assignment', j('AUTH_', 'TOKEN: ', noise(24)), 'AUTH_TOKEN: <your token>'],
  ['credential assignment', j('client_', 'secret: ', noise(20)), 'client_secret: example-client-secret'],
  ['credential assignment', j('aws_secret_access', '_key = ', noise(40)), 'aws_secret_access_key = changeme'],
  ['credential assignment', j('"api', '_key": "', noise(20), '"'), '"api_key": "YOUR_API_KEY"'],
  ['credential assignment', j('"pass', 'word": "', 'Tr0ub4dor&3', '"'), '"password": "password"'],
  ['credential assignment', j('pass', 'word = "correct horse battery staple 9"'), 'password = "see the vault"'],
  ['credential assignment', j('api', 'Key = "', 'AbCdEfGhIjKlMn', '"'), "token: 'refresh-token'"],
];

test('every rule has a positive sample and none of the negatives matches', () => {
  const covered = new Set(CORPUS.map(([category]) => category));
  for (const { category } of SECRET_RULES) assert.ok(covered.has(category), `no sample for ${category}`);
  for (const [category, positive, negative] of CORPUS) {
    assert.equal(findSecretCategory(positive), category, `positive for ${category}: ${positive.slice(0, 30)}`);
    assert.equal(findSecretCategory(negative), null, `negative for ${category}: ${negative}`);
  }
});

test('ordinary prose, code and configuration do not match', () => {
  for (const text of [
    'The password policy asks for 12 characters.',
    'tokenize=true',
    'secretary: Alice',
    'const token = getToken();',
    'password: ${DB_PASSWORD}',
    'api_key: process.env.API_KEY',
    'https://example.com/path?page=2',
    'git@github.com:owner/repo.git',
    'sha256: 3f786850e387550fdab836ed7e6dc881de23001b',
    'id: 0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
  ]) assert.equal(findSecretCategory(text), null, text);
});

test('a zero-width or bidi character inside a token does not hide it', () => {
  const token = j('gh', 'p_', noise(36));
  for (const mark of ['\u200b', '\u200d', '\u2060', '\u202e', '\u00ad', '\ufeff']) {
    const hidden = `${token.slice(0, 2)}${mark}${token.slice(2)}`;
    assert.equal(findSecretCategory(hidden), 'GitHub token', JSON.stringify(mark));
    assert.equal(redactSecrets(`see ${hidden} here`).text, 'see [redacted: GitHub token] here');
  }
  assert.equal(visibleText(`a\u200bb`), 'ab');
  // Full-width letters are folded too (NFKC).
  assert.equal(findSecretCategory(j('\uff47\uff48', 'p_', noise(36))), 'GitHub token');
});

test('every consumer reads the same rules: brain guard, security scan, backup', () => {
  const line = j('SECRET', '_KEY=', noise(20));
  const text = `safe\n${line}\nsafe`;
  assert.equal(brainFind(line), 'credential assignment');
  assert.deepEqual(scanText(text), [{ line: 2, category: 'credential assignment' }]);
  assert.deepEqual(scanFromSecurityScan(text), [{ line: 2, category: 'credential assignment' }]);
  assert.deepEqual(scanLinesForSecrets(Buffer.from(text)), [{ line: 2, category: 'credential assignment' }]);
  assert.deepEqual(scanForSecrets(text), ['credential assignment']);
  // Formats the old backup rules missed (H3) are found by the backup too.
  for (const sample of [j('xo', 'xb-', noise(10), '-', noise(12)), j('postgres://u:', noise(10), '@db'), j('-----BEGIN ', 'DSA PRIVATE KEY-----')]) {
    assert.equal(scanLinesForSecrets(sample).length, 1, sample.slice(0, 12));
  }
  assert.deepEqual(scanLinesForSecrets(Buffer.from([0, 1, 2])), [], 'a binary file is not scanned');
});

test('redaction keeps the text around a secret, and URL credentials keep the host', () => {
  const key = j('AK', 'IA', upper(16));
  assert.equal(redactSecrets(`key ${key} end`).text, 'key [redacted: AWS access key] end');
  const url = redactSecrets(j('postgres://user:', noise(10), '@db.example.com/app'));
  assert.equal(url.text, 'postgres://[redacted]@db.example.com/app');
  assert.deepEqual(url.categories, ['URL credentials']);
  assert.equal(redactSecrets(j('DB_PASS', 'WORD=${DB_PASSWORD}')).count, 0, 'a placeholder is kept');
});

test('every rule runs in linear time: a 200 kB adversarial line in under 200 ms', () => {
  const size = 200_000;
  const fill = (piece) => piece.repeat(Math.ceil(size / piece.length)).slice(0, size);
  const lines = [
    fill('a'), fill('a-'), `${fill('a-')}://x`, fill('a:'), fill('a://'), fill('://a:b'), fill('password='),
    fill('PASSWORD_'), fill('token: "'), fill('secret="a1 '), fill('-----BEGIN '), fill('Bearer '), fill('Bearer a1'),
    fill('eyJ'), fill('eyJaaaaaaaaaaaaaaaaaaaaa.'), fill('sk-'), fill('sk-a'), fill('?sig='), fill('aaa8Q~'), fill('a8Q~'),
    fill('hooks.slack.com/services/'), fill(':_authToken='), fill('Password='), fill('Authorization: Basic '),
    fill('1'), fill(' '), fill('"'), fill('ghp_'), fill('SG.aaaaaaaaaaaaaaaaaaaa.'), fill('a\u200b'),
  ];
  for (const line of lines) {
    for (const { category, pattern, global } of SECRET_RULES) {
      const started = performance.now();
      pattern.test(line);
      global.lastIndex = 0;
      for (const match of line.matchAll(global)) void match;
      const ms = performance.now() - started;
      assert.ok(ms < 200, `${category} took ${ms.toFixed(0)} ms on ${JSON.stringify(line.slice(0, 12))}...`);
    }
    const started = performance.now();
    findSecretCategory(line);
    redactSecrets(line);
    const ms = performance.now() - started;
    assert.ok(ms < 1_000, `all rules took ${ms.toFixed(0)} ms on ${JSON.stringify(line.slice(0, 12))}...`);
  }
});
