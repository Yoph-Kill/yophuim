/* Saved passwords. The vault lives in the Yoph account as ciphertext; this
   module is the only place that holds the key, and only while the account is
   signed in and the vault is unlocked.

   A login is captured in the page preload and offered here after the page has
   moved on. Nothing is saved unless the person says so. */

import { createSecretStore } from './store.js';
import { describe } from '../shared/account.js';
import {
  VAULT_ITERATIONS, USERNAME_MAX, normaliseOrigin, originFromInput, sameCredentials, credentialProblem,
  newSalt, newVaultKey, deriveKek, wrapVaultKey, unwrapVaultKey, encryptEntry, decryptEntry,
} from '../shared/passwords.js';

const PROMPT_DELAY_MS = 1200;
const PENDING_MAX_MS = 30000;

export function createPasswords({ account, file, safeStorage, onPrompt, onChange, now = () => new Date().toISOString() } = {}) {
  const sealed = createSecretStore({ file, safeStorage });
  let enabled = true;
  let signedIn = false;
  let username = '';
  let vaultKey = null;
  let vault = null;
  let entries = new Map();
  let remembered = new Map();
  let pending = null;
  let timer = null;

  const notify = () => { if (onChange) onChange(status()); };
  const stopTimer = () => { if (timer) { clearTimeout(timer); timer = null; } };

  /** The sealed key is only good for the vault it was made for. Without this,
      a reset on another device would leave this machine encrypting new
      entries with a key the account no longer wraps. */
  const fingerprint = value => (value
    ? [value.salt, value.iterations, value.iv, value.wrappedKey].map(String).join('.')
    : '');
  const clear = () => {
    stopTimer();
    vaultKey = null;
    vault = null;
    entries = new Map();
    remembered = new Map();
    pending = null;
  };

  function status() {
    return {
      signedIn,
      enabled,
      unlocked: Boolean(vaultKey) && enabled,
      hasVault: Boolean(vault),
      count: entries.size,
      mode: sealed.mode(),
    };
  }

  /** The same site often answers on both example.com and www.example.com.
      Only the host changes; the scheme and port must still match. */
  function originVariants(origin) {
    try {
      const url = new URL(origin);
      const other = url.hostname.startsWith('www.')
        ? url.hostname.slice(4)
        : 'www.' + url.hostname;
      return [origin, url.protocol + '//' + other + (url.port ? ':' + url.port : '')];
    } catch {
      return [origin];
    }
  }

  function findByOrigin(origin) {
    for (const candidate of originVariants(origin)) {
      for (const entry of entries.values()) {
        if (entry.origin === candidate) return entry;
      }
    }
    return null;
  }

  async function fetchVault() {
    const result = await account.call('passwords.get');
    vault = result.ok && result.json && result.json.vault ? result.json.vault : null;
    return result;
  }

  async function refreshEntries() {
    if (!vaultKey) { entries = new Map(); return { ok: false, message: 'Unlock your saved passwords first.' }; }
    const result = await account.call('passwords.list');
    if (!result.ok) return { ok: false, message: describe(result.json, 'Saved passwords could not be read.') };
    const next = new Map();
    for (const row of (result.json && result.json.entries) || []) {
      const id = String(row.id || '');
      const origin = normaliseOrigin(row.origin);
      if (!id || !origin) continue;
      const read = decryptEntry(vaultKey, row.iv, row.cipher, origin);
      if (!read) continue;
      next.set(id, { id, origin, username: read.username, password: read.password, updatedAt: String(row.updatedAt || '') });
    }
    entries = next;
    return { ok: true };
  }

  function setSession(nextSignedIn, nextUsername) {
    const nextUser = String(nextUsername || '');
    const changed = signedIn !== Boolean(nextSignedIn) || username !== nextUser;
    signedIn = Boolean(nextSignedIn);
    username = nextUser;
    if (!signedIn) {
      clear();
      sealed.clear();
      notify();
      return status();
    }
    if (changed) {
      clear();
      const saved = sealed.load();
      if (saved && saved.username !== username) sealed.clear();
    }
    notify();
    return status();
  }

  /** A token survives a restart, but the key does not unless the OS keyring
      kept it. That is what makes a boot quiet and a new machine locked. */
  async function restore() {
    if (!signedIn || !enabled) return { ok: false, locked: Boolean(signedIn) };
    const saved = sealed.load();
    if (sealed.mode() !== 'os' || !saved || saved.username !== username || !saved.token) {
      /* Learn whether a vault exists, so the page can say Unlock rather than
         Set up. The key is still absent, so nothing is decrypted. */
      await fetchVault();
      notify();
      return { ok: false, locked: true };
    }
    let payload = null;
    try { payload = JSON.parse(saved.token); } catch { payload = null; }
    const key = Buffer.from(String(payload && payload.key || ''), 'base64');
    if (!payload || payload.v !== 1 || !payload.vault || key.length !== 32) {
      sealed.clear();
      await fetchVault();
      notify();
      return { ok: false, locked: true };
    }
    const got = await fetchVault();
    if (!got.ok || !vault || fingerprint(vault) !== payload.vault) {
      clear();
      sealed.clear();
      await fetchVault();
      notify();
      return { ok: false, locked: true };
    }
    vaultKey = key;
    await refreshEntries();
    notify();
    return { ok: true };
  }

  async function unlock(password) {
    if (!signedIn) return { ok: false, message: 'Sign in to use saved passwords.' };
    if (!enabled) return { ok: false, message: 'Saved passwords are not available in incognito.' };
    const text = String(password || '');
    if (!text) return { ok: false, message: 'Enter your Yoph account password.' };

    const got = await fetchVault();
    if (!got.ok) return { ok: false, message: describe(got.json, 'Your saved passwords could not be read.') };

    let key = null;
    if (vault) {
      let kek;
      try {
        kek = await deriveKek(text, vault.salt, vault.iterations);
      } catch {
        return { ok: false, message: 'That vault cannot be unlocked.' };
      }
      key = unwrapVaultKey(kek, vault.iv, vault.wrappedKey);
      if (!key) return { ok: false, message: 'That password did not unlock your saved passwords.' };
    } else {
      key = newVaultKey();
      const salt = newSalt();
      let wrapped;
      try {
        const kek = await deriveKek(text, salt, VAULT_ITERATIONS);
        wrapped = wrapVaultKey(kek, key);
      } catch {
        return { ok: false, message: 'The vault key could not be made.' };
      }
      const made = await account.call('passwords.saveVault', {
        salt, iterations: VAULT_ITERATIONS, iv: wrapped.iv, wrappedKey: wrapped.data,
      });
      if (!made.ok) {
        /* Another device may have created the vault between the read and the
           write. Read it again and try the same password against it. */
        const again = await fetchVault();
        let retryKek = null;
        if (again.ok && vault) {
          try { retryKek = await deriveKek(text, vault.salt, vault.iterations); } catch { retryKek = null; }
        }
        const retryKey = retryKek ? unwrapVaultKey(retryKek, vault.iv, vault.wrappedKey) : null;
        if (!retryKey) return { ok: false, message: describe(made.json, 'The password vault could not be created.') };
        key = retryKey;
      } else {
        vault = { salt, iterations: VAULT_ITERATIONS, iv: wrapped.iv, wrappedKey: wrapped.data };
      }
    }

    vaultKey = key;
    /* Only the OS keyring may keep the key across a restart. The local
       fallback writes its own key beside the file, which is not good enough
       for every saved login. Without a keyring the password is asked again. */
    if (sealed.mode() === 'os') {
      sealed.save({
        username,
        token: JSON.stringify({ v: 1, key: key.toString('base64'), vault: fingerprint(vault) }),
      });
    } else {
      sealed.clear();
    }
    await refreshEntries();
    notify();
    return { ok: true, count: entries.size };
  }

  /** Signing in already knows the password, so the vault opens with it. If
      this machine sealed the key, that is tried first: a password changed on
      another device must not lock the copy that already works here. */
  async function signIn(password) {
    const restored = await restore();
    if (restored.ok) return restored;
    return unlock(password);
  }

  function lock() {
    clear();
    sealed.clear();
    notify();
    return { ok: true };
  }

  async function resetVault(password) {
    const result = await account.call('passwords.reset', { password });
    if (!result.ok) return { ok: false, message: describe(result.json, 'The vault could not be reset.') };
    sealed.clear();
    clear();
    return unlock(password);
  }

  function list() {
    return [...entries.values()]
      .map(({ id, origin, username: user, updatedAt }) => ({ id, origin, username: user, updatedAt }))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  function reveal(id) {
    const entry = entries.get(String(id || ''));
    if (!entry) return { ok: false, message: 'That saved password is gone.' };
    return { ok: true, password: entry.password };
  }

  function lookup(origin) {
    if (!enabled || !vaultKey) return null;
    const site = normaliseOrigin(origin);
    if (!site) return null;
    const entry = findByOrigin(site);
    return entry ? { username: entry.username, password: entry.password } : null;
  }

  async function save({ origin, username: user = '', password = '' } = {}) {
    if (!signedIn) return { ok: false, message: 'Sign in to save passwords.' };
    if (!enabled) return { ok: false, message: 'Saved passwords are not available in incognito.' };
    if (!vaultKey) return { ok: false, message: 'Unlock your saved passwords first.' };
    const site = originFromInput(origin);
    if (!site) return { ok: false, message: 'That website address is not valid.' };
    const problem = credentialProblem(user, password);
    if (problem) return { ok: false, message: problem };

    /* If the login was saved on the other host form, update that row rather
       than making a second entry for the same site. */
    const existing = findByOrigin(site);
    const target = existing ? existing.origin : site;
    const encrypted = encryptEntry(vaultKey, { origin: target, username: user, password });
    const result = await account.call('passwords.save', {
      origin: target, iv: encrypted.iv, cipher: encrypted.cipher,
    });
    if (!result.ok) return { ok: false, message: describe(result.json, 'That password could not be saved.') };
    const id = String(result.json && result.json.entry && result.json.entry.id || '');
    if (id) {
      entries.set(id, { id, origin: target, username: String(user), password: String(password), updatedAt: now() });
    }
    notify();
    return { ok: true, id };
  }

  async function remove(id) {
    if (!vaultKey) return { ok: false, message: 'Unlock your saved passwords first.' };
    const key = String(id || '');
    if (!entries.has(key)) return { ok: false, message: 'That saved password is gone.' };
    const result = await account.call('passwords.remove', { id: key });
    if (!result.ok) return { ok: false, message: describe(result.json, 'That password could not be removed.') };
    entries.delete(key);
    notify();
    return { ok: true };
  }

  /* --------------------------------------------------------------- capture */
  /** The first step of a two-step sign-in has a username but no password.
      Keep it for this tab so the password step can offer it with the save. */
  function rememberUsername({ tabId, origin, username: user = '' } = {}) {
    if (!enabled || !signedIn) return { ok: false };
    const tab = String(tabId || '');
    const site = normaliseOrigin(origin);
    const value = String(user || '').trim();
    if (!tab || !site || !value || value.length > USERNAME_MAX) return { ok: false };
    remembered.set(tab, { origin: site, username: value });
    return { ok: true };
  }

  /** A page has just submitted a login. Hold it until the page has moved on,
      then offer to save it. A login identical to the stored one says nothing.
      The vault may still be locked; the card asks for the account password
      and opens it in the same step. */
  function capture({ tabId, origin, username: user = '', password = '' } = {}) {
    if (!enabled || !signedIn) return { ok: false };
    const site = normaliseOrigin(origin);
    if (!site) return { ok: false };
    const tab = String(tabId || '');
    let name = String(user || '');
    if (!name && tab) {
      const memory = remembered.get(tab);
      if (memory && memory.origin === site) name = memory.username;
    }
    if (credentialProblem(name, password)) return { ok: false };
    const existing = vaultKey ? findByOrigin(site) : null;
    if (!name && existing) name = existing.username;
    if (existing && sameCredentials(existing, { username: name, password })) return { ok: false, unchanged: true };

    pending = {
      tabId: tab,
      origin: site,
      username: name,
      password: String(password),
      mode: existing ? 'update' : 'save',
      at: Date.now(),
    };
    stopTimer();
    timer = setTimeout(prompt, PROMPT_DELAY_MS);
    if (timer.unref) timer.unref();
    return { ok: true, mode: pending.mode };
  }

  function prompt() {
    if (!pending) return;
    stopTimer();
    if (Date.now() - pending.at > PENDING_MAX_MS) { pending = null; return; }
    if (onPrompt) {
      onPrompt({
        origin: pending.origin,
        username: pending.username,
        password: pending.password,
        mode: pending.mode,
        locked: !vaultKey,
        hasVault: Boolean(vault),
      });
    }
  }

  /** A navigation is the signal the design asks for: the person has left the
      login form, so the question belongs on the new page. */
  function navigate(tabId) {
    if (pending && pending.tabId === String(tabId || '')) prompt();
  }

  async function confirm(choice, changes = {}) {
    stopTimer();
    const held = pending;
    if (String(choice) !== 'save' || !held) {
      pending = null;
      notify();
      return { ok: true, saved: false };
    }
    if (!vaultKey) {
      const opened = await unlock(changes.unlock);
      if (!opened.ok) return { ok: false, message: opened.message, locked: true };
    }
    let name = changes.username == null ? held.username : String(changes.username);
    if (!name) {
      const existing = findByOrigin(held.origin);
      if (existing) name = existing.username;
    }
    const result = await save({
      ...held,
      username: name,
      password: changes.password == null || changes.password === '' ? held.password : String(changes.password),
    });
    if (result.ok) pending = null;
    notify();
    return result;
  }

  function cancel() {
    stopTimer();
    pending = null;
    notify();
    return { ok: true };
  }

  function forgetTab(tabId) {
    const tab = String(tabId || '');
    remembered.delete(tab);
    if (pending && pending.tabId === tab) {
      pending = null;
      stopTimer();
    }
  }

  async function setEnabled(next) {
    enabled = Boolean(next);
    if (!enabled) {
      clear();
      notify();
      return status();
    }
    if (signedIn) await restore();
    notify();
    return status();
  }

  return {
    status,
    setSession,
    restore,
    signIn,
    unlock,
    lock,
    resetVault,
    list,
    reveal,
    lookup,
    save,
    remove,
    capture,
    rememberUsername,
    navigate,
    confirm,
    cancel,
    forgetTab,
    setEnabled,
    get enabled() { return enabled; },
  };
}
