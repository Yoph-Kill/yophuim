import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VAULT_ITERATIONS, normaliseOrigin, originFromInput, originLabel, sameCredentials,
  credentialProblem, isSecureOrigin, isBase64, newSalt, newVaultKey, seal, open, deriveKek,
  wrapVaultKey, unwrapVaultKey, encryptEntry, decryptEntry,
} from '../src/shared/passwords.js';

test('an origin is a bare http or https site, nothing more', () => {
  assert.equal(normaliseOrigin('https://example.com'), 'https://example.com');
  assert.equal(normaliseOrigin('https://Example.COM:443'), 'https://example.com');
  assert.equal(normaliseOrigin('http://localhost:12000'), 'http://localhost:12000');
  assert.equal(normaliseOrigin('https://example.com/'), 'https://example.com');
  assert.equal(normaliseOrigin('https://example.com/login'), '', 'a path is not an origin');
  assert.equal(normaliseOrigin('https://example.com/?q=1'), '', 'a query is not an origin');
  assert.equal(normaliseOrigin('https://user:pass@example.com'), '', 'credentials are not an origin');
  assert.equal(normaliseOrigin('file:///etc/passwd'), '', 'a file is not a website');
  assert.equal(normaliseOrigin('javascript:alert(1)'), '');
  assert.equal(normaliseOrigin(''), '');
  assert.equal(normaliseOrigin('x'.repeat(400)), '');
});

test('a typed host gets https, and a label is the host without www', () => {
  assert.equal(originFromInput('example.com'), 'https://example.com');
  assert.equal(originFromInput('http://example.com'), 'http://example.com');
  assert.equal(originFromInput('example.com/login'), '', 'the path is still refused');
  assert.equal(originFromInput(''), '');
  assert.equal(originLabel('https://www.example.com'), 'example.com');
  assert.equal(originLabel('https://accounts.example.com:8443'), 'accounts.example.com:8443');
});

test('a login is only used on an encrypted page or loopback', () => {
  assert.equal(isSecureOrigin('https://example.com'), true);
  assert.equal(isSecureOrigin('http://localhost:12000'), true);
  assert.equal(isSecureOrigin('http://127.0.0.1:3000'), true);
  assert.equal(isSecureOrigin('http://example.com'), false, 'plain HTTP is not a password page');
  assert.equal(isSecureOrigin('file:///tmp/login.html'), false);
  assert.equal(isSecureOrigin(''), false);
});

test('the same login is recognised exactly', () => {
  assert.equal(sameCredentials({ username: 'ada', password: 'p' }, { username: 'ada', password: 'p' }), true);
  assert.equal(sameCredentials({ username: 'ada', password: 'p' }, { username: 'ada', password: 'q' }), false);
  assert.equal(sameCredentials({ username: 'ada', password: 'p' }, { username: 'grace', password: 'p' }), false);
  assert.equal(sameCredentials(null, { username: 'ada', password: 'p' }), false);
});

test('a credential has to have a password and sane lengths', () => {
  assert.match(credentialProblem('ada', ''), /empty/);
  assert.match(credentialProblem('a'.repeat(321), 'p'), /username/);
  assert.match(credentialProblem('ada', 'p'.repeat(4097)), /too long/);
  assert.equal(credentialProblem('ada@example.com', 'correct horse'), '');
});

test('base64 is checked by length and alphabet', () => {
  assert.equal(isBase64('aXY='), true);
  assert.equal(isBase64('not base64!'), false);
  assert.equal(isBase64(''), false);
  assert.equal(isBase64('A'.repeat(20), 10), false);
});

test('AES-GCM round-trips, and a wrong key does not open', () => {
  const key = newVaultKey();
  const other = newVaultKey();
  const sealed = seal(key, 'the quick brown fox');
  assert.equal(open(key, sealed.iv, sealed.data), 'the quick brown fox');
  assert.equal(open(other, sealed.iv, sealed.data), null, 'a wrong key fails authentication');
  assert.equal(open(key, sealed.iv, sealed.data.slice(0, -4)), null, 'a truncated body fails');
});

test('the key that wraps the vault is derived from the account password', async () => {
  const salt = newSalt();
  const first = await deriveKek('correct horse battery staple', salt, 120000);
  const second = await deriveKek('correct horse battery staple', salt, 120000);
  assert.equal(first.toString('base64'), second.toString('base64'), 'the same password and salt agree');
  assert.equal(first.length, 32);
  const otherSalt = await deriveKek('correct horse battery staple', newSalt(), 120000);
  assert.notEqual(first.toString('base64'), otherSalt.toString('base64'), 'a new salt makes a new key');
  const otherPassword = await deriveKek('wrong password', salt, 120000);
  assert.notEqual(first.toString('base64'), otherPassword.toString('base64'));
});

test('a derived key refuses a malformed salt or work factor', async () => {
  await assert.rejects(() => deriveKek('x', 'not base64!', 120000), /cannot be unlocked/);
  await assert.rejects(() => deriveKek('x', newSalt(), 1000), /cannot be unlocked/);
  await assert.rejects(() => deriveKek('x', newSalt(), 9000000), /cannot be unlocked/);
});

test('the vault key wraps and unwraps with the derived key', async () => {
  const salt = newSalt();
  const kek = await deriveKek('a password', salt, 120000);
  const vaultKey = newVaultKey();
  const wrapped = wrapVaultKey(kek, vaultKey);
  const unwrapped = unwrapVaultKey(kek, wrapped.iv, wrapped.data);
  assert.ok(unwrapped);
  assert.equal(unwrapped.toString('base64'), vaultKey.toString('base64'));

  const wrong = await deriveKek('another password', salt, 120000);
  assert.equal(unwrapVaultKey(wrong, wrapped.iv, wrapped.data), null);
  assert.equal(unwrapVaultKey(kek, wrapped.iv, 'AAAA'), null, 'a short body is not a key');
});

test('an entry keeps the username and password together, encrypted', () => {
  const key = newVaultKey();
  const entry = encryptEntry(key, { username: 'ada@example.com', password: 'hunter2' });
  assert.ok(entry.iv && entry.cipher);
  assert.equal(entry.cipher.includes('ada@example.com'), false, 'the username is not in the clear');
  const read = decryptEntry(key, entry.iv, entry.cipher);
  assert.deepEqual(read, { username: 'ada@example.com', password: 'hunter2' });
  assert.equal(decryptEntry(newVaultKey(), entry.iv, entry.cipher), null, 'a wrong key reads nothing');
  assert.equal(decryptEntry(key, entry.iv, 'AAAA'), null, 'damaged ciphertext reads nothing');
});

test('the default work factor is the one the app uses', () => {
  assert.equal(VAULT_ITERATIONS, 600000);
});

test('an entry is bound to the origin it was saved for', () => {
  const key = newVaultKey();
  const entry = encryptEntry(key, { origin: 'https://a.example', username: 'ada', password: 'hunter2' });
  assert.deepEqual(decryptEntry(key, entry.iv, entry.cipher, 'https://a.example'), {
    username: 'ada', password: 'hunter2',
  });
  assert.equal(decryptEntry(key, entry.iv, entry.cipher, 'https://b.example'), null,
    'an entry moved to another origin does not open');
});

test('an entry saved before origin binding still opens', () => {
  const key = newVaultKey();
  const legacy = seal(key, JSON.stringify({ u: 'ada', p: 'hunter2' }));
  assert.deepEqual(decryptEntry(key, legacy.iv, legacy.data, 'https://a.example'), {
    username: 'ada', password: 'hunter2',
  });
});
