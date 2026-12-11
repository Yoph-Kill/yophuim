/* Small JSON files on disk, and the one secret this app keeps.
   With an OS keyring, safeStorage encrypts the session token. Without one
   (a bare Linux box, a locked-down Windows profile) the token is encrypted
   with a per-install key stored next to it: that is file permissions, not a
   keyring, and docs/security.md says so. */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(temp, file);
}

export function createSecretStore({ file, safeStorage }) {
  const keyFile = `${file}.key`;

  function localKey() {
    try {
      const raw = fs.readFileSync(keyFile);
      if (raw.length === 32) return raw;
    } catch { /* first run */ }
    const key = crypto.randomBytes(32);
    fs.mkdirSync(path.dirname(keyFile), { recursive: true });
    fs.writeFileSync(keyFile, key, { mode: 0o600 });
    return key;
  }

  function seal(text) {
    if (safeStorage && safeStorage.isEncryptionAvailable()) {
      return { mode: 'os', value: safeStorage.encryptString(text).toString('base64') };
    }
    const key = localKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    return { mode: 'local', value: [iv, cipher.getAuthTag(), body].map(part => part.toString('base64')).join('.') };
  }

  function open(sealed) {
    if (!sealed || !sealed.value) return '';
    try {
      if (sealed.mode === 'os') {
        if (!safeStorage || !safeStorage.isEncryptionAvailable()) return '';
        return safeStorage.decryptString(Buffer.from(sealed.value, 'base64'));
      }
      const [iv, tag, body] = String(sealed.value).split('.').map(part => Buffer.from(part, 'base64'));
      const decipher = crypto.createDecipheriv('aes-256-gcm', localKey(), iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
    } catch {
      return '';
    }
  }

  return {
    save({ username, token }) {
      writeJson(file, { username, secret: seal(token), at: new Date().toISOString() });
    },
    load() {
      const raw = readJson(file, null);
      if (!raw || !raw.secret) return null;
      const token = open(raw.secret);
      if (!token) return null;
      return { username: String(raw.username || ''), token };
    },
    clear() {
      try { fs.unlinkSync(file); } catch { /* nothing saved */ }
    },
    mode() {
      return safeStorage && safeStorage.isEncryptionAvailable() ? 'os' : 'local';
    },
  };
}
