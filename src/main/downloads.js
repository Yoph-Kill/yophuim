/* Downloads, the way Chrome keeps them: one DownloadItem per file, a row that
   the chrome and the menu read, and a small file on disk so the list is still
   there after a restart. Nothing here decides what a row looks like - that is
   src/shared/downloads.js. */

import fs from 'node:fs';
import path from 'node:path';
import {
  addRow, clearFinished, fromDisk, markSeen, patchRow, removeRow, summary, toDisk,
} from '../shared/downloads.js';

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

const safeName = value => {
  const base = path.basename(String(value || '').replace(/\\/g, '/'));
  let cleaned = base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/^[. ]+|[. ]+$/g, '');
  if (WINDOWS_RESERVED.test(cleaned)) cleaned = '_' + cleaned;
  return (cleaned || 'Download').slice(0, 180);
};

/* Chromium asks for a path before the transfer starts; giving one here is
   what turns the save dialog off. A second file with the same name gets a
   numbered suffix instead of overwriting the first. */
function savePathFor(dir, name) {
  const folder = String(dir || '');
  if (!folder || !fs.existsSync(folder)) return '';
  const file = path.join(folder, safeName(name));
  if (!fs.existsSync(file)) return file;
  const ext = path.extname(file);
  const stem = file.slice(0, file.length - ext.length);
  for (let index = 2; index < 1000; index += 1) {
    const next = `${stem} (${index})${ext}`;
    if (!fs.existsSync(next)) return next;
  }
  return file;
}

const nameFromUrl = url => {
  try {
    const last = new URL(url).pathname.split('/').filter(Boolean).pop() || '';
    return decodeURIComponent(last);
  } catch {
    return '';
  }
};

export function createDownloads({
  session = null,
  shell = null,
  load = () => [],
  save = () => {},
  onChange = () => {},
  onEvent = () => {},
  kindOf = () => 'file',
  folder = () => '',
  now = () => Date.now(),
}) {
  let rows = fromDisk(load());
  let seq = rows.length;
  let savedAt = 0;
  let pending = null;
  const items = new Map();
  const privateSessions = new WeakSet();

  function nextId() {
    let id = '';
    do { id = 'd' + (++seq); } while (rows.some(row => row.id === id));
    return id;
  }

  /* A progress tick arrives many times a second; the disk does not need every
     one. A finished file or a click is written at once. */
  function persist(force = false) {
    const write = () => {
      if (pending) clearTimeout(pending);
      pending = null;
      savedAt = now();
      /* An incognito file is listed while the mode lasts, but its name never
         reaches the normal profile's file. */
      save(toDisk(rows.filter(row => !row.private)));
    };
    if (force) { write(); return; }
    if (pending) return;
    const wait = Math.max(0, 800 - (now() - savedAt));
    pending = setTimeout(write, wait);
    if (pending && pending.unref) pending.unref();
  }

  function changed(force = false) {
    persist(force);
    onChange();
  }

  /* An object session can be watched at once; a function is a profile that
     changes (incognito), so the app calls track() on each one it opens. */
  if (session && typeof session !== 'function') track(session);

  const find = id => rows.find(row => row.id === id) || null;
  const state = () => summary(rows);

  function track(ses, { private: isPrivate = false } = {}) {
    if (!ses || typeof ses.on !== 'function' || ses.yophDownloads) return;
    ses.yophDownloads = true;
    if (isPrivate) privateSessions.add(ses);
    ses.on('will-download', (_event, item) => {
      const url = String(item.getURL() || '');
      const name = String(item.getFilename() || nameFromUrl(url) || 'Download');
      const target = savePathFor(folder(), name);
      if (target && typeof item.setSavePath === 'function') item.setSavePath(target);
      const row = {
        id: nextId(),
        name,
        url,
        path: '',
        state: 'progress',
        received: Number(item.getReceivedBytes()) || 0,
        total: Number(item.getTotalBytes()) || 0,
        rate: 0,
        kind: kindOf(url),
        startedAt: now(),
        endedAt: 0,
        seen: false,
        private: privateSessions.has(ses),
      };
      rows = addRow(rows, row);
      items.set(row.id, item);
      onEvent({ type: 'download-start', name: row.name, kind: row.kind });

      item.on('updated', (_e, itemState) => {
        rows = patchRow(rows, row.id, {
          received: Number(item.getReceivedBytes()) || 0,
          total: Number(item.getTotalBytes()) || 0,
          rate: Number(item.getCurrentBytesPerSecond && item.getCurrentBytesPerSecond()) || 0,
          state: itemState === 'interrupted'
            ? 'interrupted'
            : item.isPaused && item.isPaused() ? 'paused' : 'progress',
        });
        changed();
      });

      item.once('done', (_e, itemState) => {
        items.delete(row.id);
        const final = ['completed', 'cancelled', 'interrupted'].includes(itemState) ? itemState : 'failed';
        rows = patchRow(rows, row.id, {
          state: final,
          path: final === 'completed' ? String(item.getSavePath() || target || '') : '',
          received: Number(item.getReceivedBytes()) || 0,
          total: Number(item.getTotalBytes()) || row.total,
          rate: 0,
          endedAt: now(),
          /* A file the person removed themselves is not news. */
          seen: final === 'cancelled',
        });
        /* Cancelling is the person's own doing: no toast for it. */
        if (final !== 'cancelled') onEvent({ type: 'download', name: row.name, state: final, kind: row.kind });
        changed(true);
      });

      changed(true);
    });
  }

  function pause(id) {
    const item = items.get(id);
    if (!item) return { ok: false, message: 'That download is not running.' };
    item.pause();
    rows = patchRow(rows, id, { state: 'paused', rate: 0 });
    changed(true);
    return { ok: true, ...state() };
  }

  function resume(id) {
    const item = items.get(id);
    if (!item) return { ok: false, message: 'That download is not running.' };
    item.resume();
    rows = patchRow(rows, id, { state: 'progress' });
    changed(true);
    return { ok: true, ...state() };
  }

  function cancel(id) {
    const item = items.get(id);
    if (item) {
      items.delete(id);
      item.cancel();
    }
    rows = patchRow(rows, id, { state: 'cancelled', rate: 0, endedAt: now(), seen: true });
    changed(true);
    return { ok: true, ...state() };
  }

  async function open(id) {
    const row = find(id);
    if (!row || row.state !== 'completed' || !row.path) {
      return { ok: false, message: 'That file is not ready.' };
    }
    if (!shell || !shell.openPath) return { ok: false, message: 'This build cannot open files.' };
    const problem = await shell.openPath(row.path);
    if (problem) return { ok: false, message: problem };
    return { ok: true, ...state() };
  }

  function show(id) {
    const row = find(id);
    if (!row || !row.path) return { ok: false, message: 'That file is not ready.' };
    if (shell && shell.showItemInFolder) shell.showItemInFolder(row.path);
    return { ok: true };
  }

  async function openFolder() {
    const target = String(folder() || '');
    if (!target || !shell || !shell.openPath) return { ok: false, message: 'This build cannot open folders.' };
    const problem = await shell.openPath(target);
    return problem ? { ok: false, message: problem } : { ok: true };
  }

  function start(url, { kind = 'file' } = {}) {
    const target = String(url || '');
    if (!/^https:\/\//i.test(target)) return { ok: false, message: 'That address cannot be downloaded.' };
    const ses = typeof session === 'function' ? session() : session;
    if (!ses || !ses.downloadURL) return { ok: false, message: 'This build cannot download files.' };
    try {
      ses.downloadURL(target);
    } catch (error) {
      return { ok: false, message: String((error && error.message) || 'The download did not start.') };
    }
    return { ok: true, started: true, url: target, kind };
  }

  function retry(id) {
    const row = find(id);
    if (!row || !row.url) return { ok: false, message: 'There is nothing to retry.' };
    const started = start(row.url, { kind: row.kind });
    if (!started.ok) return started;
    rows = removeRow(rows, id);
    changed(true);
    return { ok: true, ...state() };
  }

  function remove(id) {
    const item = items.get(id);
    if (item) {
      items.delete(id);
      item.cancel();
    }
    rows = removeRow(rows, id);
    changed(true);
    return { ok: true, ...state() };
  }

  function clear() {
    rows = clearFinished(rows);
    changed(true);
    return { ok: true, ...state() };
  }

  function seen() {
    rows = markSeen(rows);
    changed(true);
    return { ok: true, ...state() };
  }

  /* Leaving incognito ends its downloads: the rows go and a file still moving
     is stopped, the way closing an incognito window stops its downloads. */
  function forgetPrivate() {
    let dropped = false;
    for (const [id, item] of items) {
      const row = find(id);
      if (!row || !row.private) continue;
      items.delete(id);
      try { item.cancel(); } catch (_) { /* already finished */ }
      dropped = true;
    }
    const before = rows.length;
    rows = rows.filter(row => !row.private);
    if (dropped || rows.length !== before) changed(true);
    return { ok: true, ...state() };
  }

  return {
    track,
    state,
    list: () => rows,
    start,
    pause,
    resume,
    cancel,
    retry,
    open,
    show,
    openFolder,
    remove,
    clear,
    seen,
    forgetPrivate,
    flush: () => persist(true),
  };
}
