/* The rules and the cryptography behind saved passwords. The device does the
   encrypting; the Yoph account only ever holds a wrapped key and ciphertext.

   The vault key is random. It is wrapped with a key derived from the account
   password (PBKDF2-SHA256) and sealed again with the OS keyring for this
   machine, so a restart does not ask for the password. Entries are sealed with
   the vault key and a fresh IV each time. */

import crypto from 'node:crypto';

export const VAULT_ITERATIONS = 600000;
export const MIN_ITERATIONS = 100000;
export const MAX_ITERATIONS = 2000000;
export const ORIGIN_MAX = 300;
export const CIPHER_MAX = 16 * 1024;
export const USERNAME_MAX = 320;
export const PASSWORD_MAX = 4096;

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** A bare http(s) origin, or '' when the value is anything else. Paths and
    query strings are refused rather than silently dropped: a credential is
    for the site, not for one page on it. */
export function normaliseOrigin(value) {
  const text = String(value || '').trim();
  if (!text || text.length > ORIGIN_MAX) return '';
  let url;
  try { url = new URL(text); } catch { return ''; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
  if (url.username || url.password) return '';
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash) return '';
  return url.origin;
}

/** What a person types into the add form: a bare host gets https://. */
export function originFromInput(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : 'https://' + text;
  return normaliseOrigin(withScheme);
}

export function originLabel(value) {
  const origin = normaliseOrigin(value);
  if (!origin) return String(value || '');
  try { return new URL(origin).host.replace(/^www\./, ''); } catch { return origin; }
}

export function sameCredentials(a, b) {
  if (!a || !b) return false;
  return String(a.username || '') === String(b.username || '')
    && String(a.password || '') === String(b.password || '');
}

export function credentialProblem(username, password) {
  if (!String(password || '')) return 'The password is empty.';
  if (String(password).length > PASSWORD_MAX) return 'That password is too long.';
  if (String(username || '').length > USERNAME_MAX) return 'That username is too long.';
  return '';
}

export function isBase64(value, max = CIPHER_MAX) {
  return typeof value === 'string' && Boolean(value) && value.length <= max && BASE64.test(value);
}

export function newSalt() {
  return crypto.randomBytes(16).toString('base64');
}

export function newVaultKey() {
  return crypto.randomBytes(32);
}

/** AES-256-GCM. `data` is the ciphertext with its 16-byte tag appended.
    `aad` binds the ciphertext to a context, such as the entry's origin. */
export function seal(key, text, aad = '') {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  if (aad) cipher.setAAD(Buffer.from(String(aad), 'utf8'));
  const body = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  return {
    iv: iv.toString('base64'),
    data: Buffer.concat([body, cipher.getAuthTag()]).toString('base64'),
  };
}

export function open(key, iv, data, aad = '') {
  try {
    if (!Buffer.isBuffer(key) || key.length !== 32) return null;
    const raw = Buffer.from(String(data || ''), 'base64');
    if (raw.length < 17) return null;
    const body = raw.subarray(0, raw.length - 16);
    const tag = raw.subarray(raw.length - 16);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(String(iv || ''), 'base64'));
    if (aad) decipher.setAAD(Buffer.from(String(aad), 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** PBKDF2-SHA256, the key that wraps the vault key. */
export function deriveKek(password, salt, iterations = VAULT_ITERATIONS) {
  return new Promise((resolve, reject) => {
    const count = Number(iterations);
    if (!isBase64(String(salt || ''), 200) || !Number.isInteger(count)
      || count < MIN_ITERATIONS || count > MAX_ITERATIONS) {
      reject(new Error('That vault cannot be unlocked.'));
      return;
    }
    crypto.pbkdf2(String(password || ''), Buffer.from(salt, 'base64'), count, 32, 'sha256', (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export function wrapVaultKey(kek, vaultKey) {
  return seal(kek, vaultKey.toString('base64'));
}

export function unwrapVaultKey(kek, iv, wrappedKey) {
  const text = open(kek, iv, wrappedKey);
  if (!text) return null;
  try {
    const key = Buffer.from(text, 'base64');
    return key.length === 32 ? key : null;
  } catch {
    return null;
  }
}

export function encryptEntry(vaultKey, { origin = '', username = '', password = '' } = {}) {
  const sealed = seal(vaultKey, JSON.stringify({ u: String(username), p: String(password) }), origin);
  return { iv: sealed.iv, cipher: sealed.data };
}

export function decryptEntry(vaultKey, iv, cipher, origin = '') {
  /* Entries saved before 0.9.2 carry no origin in their AAD. Try the bound
     form first, then the old form, so an upgrade does not lose a login. */
  let text = origin ? open(vaultKey, iv, cipher, origin) : null;
  if (!text) text = open(vaultKey, iv, cipher);
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') return null;
    return { username: String(parsed.u || ''), password: String(parsed.p || '') };
  } catch {
    return null;
  }
}
