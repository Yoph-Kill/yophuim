/* Bookmarks, history, settings and the extension list live in the account, in
   the one folder the website already hides: /data. Yophuim keeps a copy on
   disk so it boots and works signed out, then merges both sides. Every write
   is a whole small JSON document; the merge is in src/shared/sync.js and is
   idempotent. */

import fs from 'node:fs';
import path from 'node:path';
import { envelope, mergeBookmarks, mergeExtensions, mergeHistory, mergeSettings, parse } from '../shared/sync.js';
import { empty as emptyBookmarks, sanitize as sanitizeBookmarks } from '../shared/bookmarks.js';

export const FOLDER = 'yophuim';
export const HIDDEN_PARENT = 'data';
export const DOCS = {
  bookmarks: 'bookmarks.json',
  history: 'history.json',
  settings: 'settings.json',
  /* Not `extensions.json`: that name is the pins and switches this shell keeps
     for itself, next to the synced copy rather than on top of it. */
  extensions: 'extensions-sync.json',
};

const DEFAULT_SETTINGS = {
  engine: 'yoph',
  bookmarksBar: true,
  sidebar: false,
  restoreSession: true,
  theme: 'system',
  widgetWeather: true,
  widgetAudio: true,
  translatePages: false,
};

export function createSync({ account, dir, now = () => new Date().toISOString(), debounceMs = 1500 } = {}) {
  const listeners = new Set();
  const state = {
    status: 'idle',
    lastSyncAt: '',
    message: '',
    dirty: false,
    revision: 0,
  };
  let timer = null;
  let retryTimer = null;
  let retryCount = 0;
  let remote = { folderId: null, docs: {} };
  let local = null;

  const fileFor = key => path.join(dir, DOCS[key]);

  function notify() {
    for (const listener of listeners) listener({ ...state });
  }

  function readLocal(key, fallback) {
    try {
      const raw = fs.readFileSync(fileFor(key), 'utf8');
      return parse(raw, fallback);
    } catch {
      return fallback;
    }
  }

  function writeLocal(key, doc) {
    fs.mkdirSync(dir, { recursive: true });
    const temp = `${fileFor(key)}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(doc), { mode: 0o600 });
    fs.renameSync(temp, fileFor(key));
  }

  function load() {
    const bookmarks = readLocal('bookmarks', null);
    const history = readLocal('history', null);
    const settings = readLocal('settings', null);
    const extensions = readLocal('extensions', null);
    local = {
      bookmarks: bookmarks && bookmarks.data ? bookmarks : envelope(sanitizeBookmarks(null), { at: now() }),
      history: history && history.data ? history : envelope([], { at: now() }),
      settings: settings && settings.data ? settings : envelope({ values: { ...DEFAULT_SETTINGS }, updatedAt: now() }, { at: now() }),
      extensions: extensions && extensions.data ? extensions : envelope({ items: [] }, { at: now() }),
    };
    if (!local.extensions.data || !Array.isArray(local.extensions.data.items)) {
      local.extensions.data = { items: [] };
    }
    local.bookmarks.data = sanitizeBookmarks(local.bookmarks.data);
    if (!Array.isArray(local.history.data)) local.history.data = [];
    if (!local.settings.data || typeof local.settings.data !== 'object') {
      local.settings.data = { values: { ...DEFAULT_SETTINGS }, updatedAt: now() };
    }
    if (!local.settings.data.values || typeof local.settings.data.values !== 'object') {
      local.settings.data.values = { ...DEFAULT_SETTINGS };
    }
    /* Older settings documents have one stamp for every key. Give each key a
       stamp now so a later change to one widget cannot be undone by an older
       document that still carries the defaults. */
    if (!local.settings.data.keyTimes || typeof local.settings.data.keyTimes !== 'object') {
      const stamp = local.settings.data.updatedAt || local.settings.updatedAt || now();
      local.settings.data.keyTimes = {};
      for (const key of Object.keys(local.settings.data.values)) {
        local.settings.data.keyTimes[key] = stamp;
      }
      writeLocal('settings', local.settings);
    }
    /* Write the copy on first run, so a boot with no network still has one. */
    for (const key of Object.keys(DOCS)) {
      if (!fs.existsSync(fileFor(key))) writeLocal(key, local[key]);
    }
    return {
      bookmarks: local.bookmarks.data,
      history: local.history.data,
      settings: { ...DEFAULT_SETTINGS, ...local.settings.data.values },
    };
  }

  function settings() {
    return { ...DEFAULT_SETTINGS, ...(local.settings.data.values || {}) };
  }

  function markDirty(key, data) {
    const stamp = now();
    local[key] = envelope(data, { at: stamp });
    writeLocal(key, local[key]);
    state.dirty = true;
    notify();
    /* A new change should not wait behind an old failed attempt. */
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    schedule();
  }

  function schedule() {
    if (!account.state().signedIn) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      sync().catch(() => {});
    }, debounceMs);
    if (timer.unref) timer.unref();
  }

  function resetRetry() {
    retryCount = 0;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  function retryLater() {
    if (!account.state().signedIn || !state.dirty || retryTimer) return;
    const wait = Math.min(60000, 2000 * (2 ** Math.min(retryCount, 5)));
    retryCount += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      sync().catch(() => {});
    }, wait);
    if (retryTimer.unref) retryTimer.unref();
  }

  async function findFolder() {
    const list = await account.call('files.list', {});
    if (!list.ok) throw new Error(list.json && list.json.error && list.json.error.message || 'Could not read your files.');
    const files = Array.isArray(list.json.files) ? list.json.files : [];
    let parentId = null;
    const data = files.find(file => file.path === '/' + HIDDEN_PARENT && file.type === 'folder');
    if (data) parentId = data.id;
    else {
      const made = await account.call('files.mkdir', { name: HIDDEN_PARENT });
      if (!made.ok) throw new Error('Could not create the hidden folder.');
      parentId = made.json.file.id;
    }
    let folderId = null;
    const hidden = files.find(file => file.path === `/${HIDDEN_PARENT}/${FOLDER}` && file.type === 'folder');
    if (hidden) folderId = hidden.id;
    else {
      const made = await account.call('files.mkdir', { parentId, name: FOLDER });
      if (!made.ok) throw new Error('Could not create the hidden folder.');
      folderId = made.json.file.id;
    }
    remote.folderId = folderId;
    remote.docs = {};
    for (const file of files) {
      const name = String(file.path || '').split('/').pop();
      if (file.path === `/${HIDDEN_PARENT}/${FOLDER}/${name}` && Object.values(DOCS).includes(name)) {
        remote.docs[name] = { id: file.id, rev: Number(file.rev || 1) };
      }
    }
    return folderId;
  }

  async function pull({ quiet = false } = {}) {
    if (!account.state().signedIn) return { ok: false, signedIn: false };
    if (!quiet) {
      state.status = 'syncing';
      notify();
    }
    try {
      await findFolder();
      const ids = Object.values(remote.docs).map(doc => doc.id);
      if (ids.length) {
        const got = await account.call('files.get', { ids });
        if (!got.ok) throw new Error('Could not read your saved data.');
        for (const file of got.json.files || []) {
          const name = Object.entries(remote.docs).find(([, doc]) => doc.id === file.id)?.[0];
          if (!name) continue;
          const key = Object.keys(DOCS).find(docKey => DOCS[docKey] === name);
          if (!key) continue;
          remote.docs[name].content = parse(file.content, null);
        }
      }

      let changed = false;
      const bookmarksDoc = remote.docs[DOCS.bookmarks] && remote.docs[DOCS.bookmarks].content;
      if (bookmarksDoc && bookmarksDoc.data) {
        const merged = mergeBookmarks(local.bookmarks.data, sanitizeBookmarks(bookmarksDoc.data));
        if (merged.changed) {
          local.bookmarks = envelope(merged.store, { at: now() });
          writeLocal('bookmarks', local.bookmarks);
          changed = true;
        }
      }
      const historyDoc = remote.docs[DOCS.history] && remote.docs[DOCS.history].content;
      if (historyDoc && Array.isArray(historyDoc.data)) {
        const merged = mergeHistory(local.history.data, historyDoc.data);
        if (merged.changed) {
          local.history = envelope(merged.list, { at: now() });
          writeLocal('history', local.history);
          changed = true;
        }
      }
      const settingsDoc = remote.docs[DOCS.settings] && remote.docs[DOCS.settings].content;
      if (settingsDoc && settingsDoc.data) {
        const merged = mergeSettings(local.settings.data, settingsDoc.data);
        if (merged.changed) {
          local.settings = envelope(merged.settings, { at: now() });
          writeLocal('settings', local.settings);
          changed = true;
        }
      }

      const extensionsDoc = remote.docs[DOCS.extensions] && remote.docs[DOCS.extensions].content;
      if (extensionsDoc && extensionsDoc.data) {
        const merged = mergeExtensions(local.extensions.data, extensionsDoc.data);
        if (merged.changed) {
          local.extensions = envelope(merged.store, { at: now() });
          writeLocal('extensions', local.extensions);
          changed = true;
        }
      }

      state.status = 'idle';
      state.lastSyncAt = now();
      state.message = '';
      if (changed) state.revision += 1;
      notify();
      return { ok: true, changed };
    } catch (error) {
      state.status = 'error';
      state.message = String(error && error.message || 'Sync failed.');
      notify();
      return { ok: false, message: state.message };
    }
  }

  /* The account's bookmark document keeps only the id and time of a deleted
     row. The address and title are gone from the account, while the id still
     tells every device that the delete happened. */
  function accountBookmarks(data) {
    const source = data && typeof data === 'object' ? data : {};
    const folders = (Array.isArray(source.folders) ? source.folders : []).map(folder => (folder.deleted
      ? {
        id: folder.id,
        parent: folder.parent,
        deleted: true,
        deletedAt: folder.deletedAt || folder.updatedAt || '',
        updatedAt: folder.updatedAt || '',
      }
      : folder));
    const items = (Array.isArray(source.items) ? source.items : []).map(item => (item.deleted
      ? {
        id: item.id,
        deleted: true,
        deletedAt: item.deletedAt || item.updatedAt || '',
        updatedAt: item.updatedAt || '',
      }
      : item));
    return { folders, items };
  }

  /* The account keeps which extensions are installed and whether they are on.
     The names, icons and pages are read from the extension itself wherever it
     lands, so they are not worth sending. */
  function accountExtensions(data) {
    const source = data && typeof data === 'object' ? data : {};
    const items = (Array.isArray(source.items) ? source.items : []).map(row => (row && row.deleted
      ? { id: row.id, deleted: true, deletedAt: row.deletedAt || row.updatedAt || '', updatedAt: row.updatedAt || '' }
      : { id: row.id, enabled: row.enabled !== false, updatedAt: row.updatedAt || '' }));
    return { items };
  }

  async function push() {
    if (!account.state().signedIn) return { ok: false, signedIn: false };
    /* A write can lose a revision race with another device. Pull the winner,
       merge it, and try again instead of leaving the local change unsent. */
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!remote.folderId) {
        const pulled = await pull({ quiet: true });
        if (!pulled.ok) return pulled;
      }
      state.status = 'syncing';
      notify();
      const items = [];
      for (const [key, name] of Object.entries(DOCS)) {
        const known = remote.docs[name];
        const data = key === 'bookmarks'
          ? accountBookmarks(local.bookmarks.data)
          : key === 'extensions' ? accountExtensions(local.extensions.data) : local[key].data;
        /* Nothing to say when the account already holds this exact document:
           a second sync of an unchanged account writes nothing at all. */
        if (known && known.content && JSON.stringify(known.content.data) === JSON.stringify(data)) continue;
        items.push({
          ...(known && known.id ? { id: known.id, baseRev: known.rev } : {}),
          parentId: remote.folderId,
          name,
          app: 'yophuim',
          content: JSON.stringify(envelope(data, {
            at: local[key].updatedAt,
            device: local[key].device,
          })),
        });
      }
      if (items.length === 0) {
        state.status = 'idle';
        state.lastSyncAt = now();
        state.message = '';
        state.dirty = false;
        resetRetry();
        notify();
        return { ok: true, wrote: 0 };
      }
      const result = await account.call('files.put', { files: items });
      if (!result.ok) {
        const message = result.json && result.json.error && result.json.error.message
          ? String(result.json.error.message)
          : 'Could not save to your account.';
        state.status = 'error';
        state.message = message;
        notify();
        return { ok: false, message };
      }
      const wrote = (result.json && result.json.files) || [];
      if (!wrote.length) {
        state.status = 'error';
        state.message = 'The account did not accept the save.';
        notify();
        return { ok: false, message: state.message };
      }
      const conflicts = wrote.filter(entry => entry && (entry.conflict || entry.error));
      if (conflicts.length) {
        const pulled = await pull({ quiet: true });
        if (!pulled.ok) return pulled;
        if (attempt < 2) continue;
        state.status = 'idle';
        state.message = 'Merged a change from another device.';
        notify();
        return { ok: false, message: state.message };
      }
      for (const entry of wrote) {
        if (!entry || !entry.path) continue;
        const name = String(entry.path).split('/').pop();
        /* Do not cache the body here: a later direct push must still send
           its baseRev so the server can tell us another device wrote first. */
        remote.docs[name] = { id: entry.id, rev: Number(entry.rev || 1) };
      }
      state.status = 'idle';
      state.lastSyncAt = now();
      state.message = '';
      state.dirty = false;
      resetRetry();
      notify();
      return { ok: true, wrote: wrote.length };
    }
    return { ok: false, message: 'Could not merge the account copy.' };
  }

  async function sync() {
    const pulled = await pull({ quiet: true });
    if (!pulled.ok) {
      retryLater();
      return pulled;
    }
    const pushed = await push();
    if (!pushed.ok) retryLater();
    else resetRetry();
    return pushed;
  }

  return {
    load,
    settings,
    state: () => ({ ...state }),
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setBookmarks(data) { markDirty('bookmarks', data); },
    setHistory(data) { markDirty('history', data); },
    /** The installed extensions and their switches, as this shell sees them. */
    setExtensions(items) {
      const next = { items: Array.isArray(items) ? items : [] };
      if (JSON.stringify(next) === JSON.stringify(local.extensions.data)) return;
      markDirty('extensions', next);
    },
    setSettings(values) {
      const stamp = now();
      const keyTimes = { ...(local.settings.data.keyTimes || {}) };
      for (const key of Object.keys(values || {})) keyTimes[key] = stamp;
      const merged = { values: { ...settings(), ...values }, updatedAt: stamp, keyTimes };
      markDirty('settings', merged);
    },
    pull,
    push,
    sync,
    flush: () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      return sync();
    },
    documents: () => local,
    snapshot: () => ({
      bookmarks: local.bookmarks.data,
      history: local.history.data,
      settings: settings(),
      extensions: (local.extensions.data && local.extensions.data.items) || [],
    }),
  };
}
