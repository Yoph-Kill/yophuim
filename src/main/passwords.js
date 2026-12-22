/* Saved passwords. The vault lives in the Yoph account as ciphertext; this
   module is the only place that holds the key, and only while the account is
   signed in and the vault is unlocked.

   A login is captured in the page preload and offered here after the page has
   moved on. Nothing is saved unless the person says so. */

import { createSecretStore } from './store.js';
import { describe } from '../shared/account.js';
import {
  VAULT_ITERATIONS, USERNAME_MAX, normaliseOrigin, originFromInput, sameCredentials, credentialProblem,
  isSecureOrigin,
  newSalt, newVaultKey, deriveKek, wrapVaultKey, unwrapVaultKey, encryptEntry, decryptEntry,
} from '../shared/passwords.js';

const PROMPT_DELAY_MS = 1200;
const PENDING_MAX_MS = 30000;

/* Sign-in often happens on a host other than the one people typed into the
   address bar. These groups are services that own every host below the
   suffix, so a login saved on one of them can fill the others. Matching
   never crosses to another registrable domain. */
const SITE_GROUPS = [
  ['google.com', 'google.co.uk', 'google.ca', 'google.com.au', 'google.co.nz',
    'google.de', 'google.fr', 'google.es', 'google.it', 'google.nl',
    'google.co.jp', 'google.com.br', 'google.com.mx', 'google.co.in'],
  ['x.com', 'twitter.com'],
  ['proton.me', 'protonmail.com', 'protonvpn.com'],
  ['microsoft.com', 'microsoftonline.com', 'live.com', 'outlook.com', 'office.com',
    'sharepoint.com', 'onedrive.com'],
  ['apple.com', 'icloud.com'],
  ['amazon.com', 'amazon.co.uk', 'amazon.ca', 'amazon.de', 'amazon.fr', 'amazon.it',
    'amazon.es', 'amazon.com.au', 'amazon.co.jp'],
  ['yahoo.com', 'yahoo.co.uk', 'yahoo.co.jp', 'yahoo.com.au'],
  ['adobe.com', 'adobelogin.com'],
  ['epicgames.com', 'unrealengine.com'],
  ['playstation.com', 'sonyentertainmentnetwork.com'],
  ['battle.net', 'blizzard.com'],
  ['ea.com', 'origin.com'],
  ['ubisoft.com', 'ubi.com'],
  ['zoom.us', 'zoom.com'],
  ['salesforce.com', 'force.com'],
  ['steampowered.com', 'steamcommunity.com'],
];

/* Hosts shared by unrelated customers. A saved login for the suffix itself
   must not be offered to every site below it. */
const PUBLIC_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.au', 'net.au', 'org.au', 'co.nz',
  'co.jp', 'ne.jp', 'or.jp', 'com.br', 'com.mx', 'com.ar', 'com.tr', 'com.cn',
  'com.hk', 'com.sg', 'com.tw', 'co.kr', 'co.in', 'co.za', 'com.ng', 'com.eg',
  'com.sa', 'com.ae', 'co.il', 'com.pl', 'com.ua', 'com.ru', 'co.id', 'com.my',
  'com.ph', 'com.vn', 'co.th', 'com.pk', 'com.bd', 'com.co', 'com.pe', 'com.cl',
  'github.io', 'gitlab.io', 'bitbucket.io', 'pages.dev', 'workers.dev',
  'vercel.app', 'netlify.app', 'herokuapp.com', 'appspot.com', 'blogspot.com',
  'cloudfront.net', 'azurewebsites.net', 'web.app', 'firebaseapp.com',
  's3.amazonaws.com', 'notion.site', 'wordpress.com', 'tumblr.com',
  'myshopify.com', 'wixsite.com', 'weebly.com', 'onrender.com', 'fly.dev',
  'glitch.me', 'repl.co', 'replit.app', 'ngrok.io', 'ngrok-free.app',
]);

/* A site commonly puts its sign-in on one child host. Only these labels are
   allowed to borrow a login from the bare site, and only one level deep. */
const AUTH_LABELS = new Set([
  'login', 'signin', 'sign-in', 'account', 'accounts', 'auth', 'sso', 'id',
  'myaccount', 'secure', 'app', 'mail', 'portal', 'members', 'dashboard',
  'console', 'web', 'admin', 'passport', 'identity', 'session', 'my', 'www',
]);

function originParts(origin) {
  try {
    const url = new URL(origin);
    return { protocol: url.protocol, port: url.port, hostname: url.hostname.toLowerCase() };
  } catch {
    return null;
  }
}

function groupForHost(host) {
  return SITE_GROUPS.find(group =>
    group.some(suffix => host === suffix || host.endsWith('.' + suffix))) || null;
}

function sameSiteHost(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const group = groupForHost(a);
  if (group && group === groupForHost(b)) return true;

  /* A bare site and its one sign-in child: example.com and
     login.example.com. Sibling subdomains and deeper names do not match. */
  if (!a.includes('.') || !b.includes('.')) return false;
  const parent = a.length < b.length ? a : b;
  const child = parent === a ? b : a;
  if (child.endsWith('.' + parent)) {
    if (PUBLIC_SUFFIXES.has(parent)) return false;
    const label = child.slice(0, child.length - parent.length - 1);
    if (!label.includes('.') && AUTH_LABELS.has(label)) return true;
  }

  /* Two sign-in hosts under the same site: login.example.com and
     app.example.com. A shared hosting suffix is never one site. */
  const parentA = a.slice(a.indexOf('.') + 1);
  const parentB = b.slice(b.indexOf('.') + 1);
  return parentA === parentB
    && !PUBLIC_SUFFIXES.has(parentA)
    && AUTH_LABELS.has(a.slice(0, a.indexOf('.')))
    && AUTH_LABELS.has(b.slice(0, b.indexOf('.')));
}

function hostScore(a, b) {
  const left = a.split('.');
  const right = b.split('.');
  let same = 0;
  while (same < left.length && same < right.length
    && left[left.length - 1 - same] === right[right.length - 1 - same]) same++;
  return same;
}

export function createPasswords({ account, file, safeStorage, onPrompt, onChange, now = () => new Date().toISOString() } = {}) {
  const sealed = createSecretStore({ file, safeStorage });
  /* Logins captured while the vault is locked wait here: saving must never ask
     for the account password, only reading does. Same sealing as the session
     token, and only the OS keyring keeps them across a restart. */
  const waiting = createSecretStore({ file: `${file}.pending`, safeStorage });
  let enabled = true;
  let signedIn = false;
  let username = '';
  let vaultKey = null;
  let vault = null;
  let entries = new Map();
  let remembered = new Map();
  let pending = null;
  let timer = null;
  let staged = [];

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
      staged: staged.length,
      mode: sealed.mode(),
    };
  }

  /* --------------------------------------------------------------- staging */
  function usableStaged(entry) {
    if (!entry || typeof entry !== 'object') return false;
    const site = normaliseOrigin(entry.origin);
    return Boolean(site) && isSecureOrigin(site) && !credentialProblem(entry.username, entry.password);
  }

  /** Held logins belong to the account they were typed into, so a different
      account never picks them up. */
  function loadStaged() {
    staged = [];
    if (!signedIn) return;
    const saved = waiting.load();
    if (!saved || saved.username !== username) return;
    try {
      const list = JSON.parse(saved.token);
      staged = Array.isArray(list) ? list.filter(usableStaged) : [];
    } catch {
      staged = [];
    }
  }

  function persistStaged() {
    /* No keyring, no passwords on disk. The logins stay in memory for this
       run and are written to the account when the vault opens. */
    if (!staged.length || waiting.mode() !== 'os') {
      waiting.clear();
      return;
    }
    waiting.save({ username, token: JSON.stringify(staged) });
  }

  /** The same site and username replaces its held copy: the newer password is
      the one the person just used. */
  function stage(entry) {
    const site = originFromInput(entry.origin);
    if (!site) return { ok: false, message: 'That website address is not valid.' };
    if (!isSecureOrigin(site)) return { ok: false, message: 'Passwords are only saved on an https website.' };
    const problem = credentialProblem(entry.username, entry.password);
    if (problem) return { ok: false, message: problem };
    const name = String(entry.username || '');
    staged = staged.filter(item => !(item.origin === site && item.username === name));
    staged.push({ origin: site, username: name, password: String(entry.password), at: now() });
    persistStaged();
    notify();
    return { ok: true, staged: true, count: staged.length };
  }

  /** Called whenever the vault opens: what was held becomes real entries. */
  async function flushStaged() {
    if (!vaultKey || !staged.length) return { ok: true, saved: 0 };
    const left = [];
    let saved = 0;
    for (const entry of staged) {
      const result = await save(entry);
      if (result.ok) saved++;
      else left.push(entry);
    }
    staged = left;
    persistStaged();
    notify();
    return { ok: true, saved };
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
    /* No exact host. Try a related sign-in host, preferring the entry whose
       host shares the longest suffix (accounts.google.com over google.com). */
    const target = originParts(origin);
    if (!target) return null;
    let best = null;
    let bestScore = -1;
    for (const entry of entries.values()) {
      const saved = originParts(entry.origin);
      if (!saved || saved.protocol !== target.protocol || saved.port !== target.port) continue;
      if (!sameSiteHost(target.hostname, saved.hostname)) continue;
      const score = hostScore(target.hostname, saved.hostname);
      if (score > bestScore) { best = entry; bestScore = score; }
    }
    return best;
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
      staged = [];
      notify();
      return status();
    }
    if (changed) {
      clear();
      const saved = sealed.load();
      if (saved && saved.username !== username) sealed.clear();
      loadStaged();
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
    await flushStaged();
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
    await flushStaged();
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
    if (!site || !isSecureOrigin(site)) return null;
    const entry = findByOrigin(site);
    return entry ? { username: entry.username, password: entry.password } : null;
  }

  async function save({ origin, username: user = '', password = '' } = {}) {
    if (!signedIn) return { ok: false, message: 'Sign in to save passwords.' };
    if (!enabled) return { ok: false, message: 'Saved passwords are not available in incognito.' };
    if (!vaultKey) return { ok: false, message: 'Unlock your saved passwords first.' };
    const site = originFromInput(origin);
    if (!site) return { ok: false, message: 'That website address is not valid.' };
    if (!isSecureOrigin(site)) return { ok: false, message: 'Passwords are only saved on an https website.' };
    const problem = credentialProblem(user, password);
    if (problem) return { ok: false, message: problem };

    /* If the login was saved on the other host form, update that row rather
       than making a second entry for the same site. */
    const existing = findByOrigin(site);
    const target = existing ? existing.origin : site;
    /* A password-only form carries no username. Keep the one already saved
       rather than replacing it with nothing. */
    const name = String(user || '') || (existing ? existing.username : '');
    const encrypted = encryptEntry(vaultKey, { origin: target, username: name, password });
    const result = await account.call('passwords.save', {
      origin: target, iv: encrypted.iv, cipher: encrypted.cipher,
    });
    if (!result.ok) return { ok: false, message: describe(result.json, 'That password could not be saved.') };
    const id = String(result.json && result.json.entry && result.json.entry.id || '');
    if (id) {
      entries.set(id, { id, origin: target, username: name, password: String(password), updatedAt: now() });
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
    if (!tab || !site || !isSecureOrigin(site) || !value || value.length > USERNAME_MAX) return { ok: false };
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
    if (!site || !isSecureOrigin(site)) return { ok: false };
    const tab = String(tabId || '');
    let name = String(user || '');
    if (!name && tab) {
      const memory = remembered.get(tab);
      if (memory && memory.origin === site) name = memory.username;
    }
    if (credentialProblem(name, password)) return { ok: false };
    /* Locked, the vault cannot be read; a login already held for this site is
       the one thing that can still be compared against. */
    const existing = vaultKey
      ? findByOrigin(site)
      : staged.find(item => item.origin === site && (!name || item.username === name)) || null;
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
        held: !vaultKey,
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
    let name = changes.username == null ? held.username : String(changes.username);
    if (!name) {
      const existing = findByOrigin(held.origin);
      if (existing) name = existing.username;
    }
    const entry = {
      ...held,
      username: name,
      password: changes.password == null || changes.password === '' ? held.password : String(changes.password),
    };
    /* Locked, so the vault key is not in hand: hold the login and write it the
       next time the vault opens. Asking for the account password here would
       put a password prompt in front of every sign-in. */
    const result = vaultKey ? await save(entry) : stage(entry);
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
    get staged() { return staged.length; },
  };
}
