/* Bookmarks as one flat list of items plus a tree of folders. Small enough to
   live in one JSON document in the account, strict enough to survive a bad
   document coming back from the server.

   A deleted row is a tombstone: it stays in the document with deleted: true
   and the time it went, so the other machine learns about the delete instead
   of quietly putting the bookmark back. Nothing that shows bookmarks ever
   sees a tombstone. */

export const ROOT = 'root';
export const TOMBSTONE_DAYS = 90;

export function empty() {
  return {
    folders: [{ id: ROOT, name: 'Bookmarks', parent: null }],
    items: [],
  };
}

let counter = 0;
export function nextId(prefix = 'b') {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}`;
}

export function resetIds() {
  counter = 0;
}

const live = row => !row.deleted;

function cleanUrl(url) {
  const text = String(url || '').trim();
  return /^(https?|file|yoph):/i.test(text) ? text : '';
}

/* Inline favicons are often a few kilobytes of base64, so a data:image gets
   more room than a URL. The cap still keeps a hostile page from turning a
   bookmark document into a payload. */
export const ICON_MAX = 4096;
export const DATA_ICON_MAX = 64 * 1024;

/** Only a picture a browser can load from a page it already trusts. */
export function cleanIcon(value) {
  const text = String(value || '').trim();
  if (/^data:image\//i.test(text)) return text.length <= DATA_ICON_MAX ? text : '';
  if (text.length > ICON_MAX) return '';
  return /^https?:\/\//i.test(text) ? text : '';
}

/** Two addresses that a person would call the same page. A trailing slash and
    a fragment are the usual differences between the tab and the saved row. */
export function sameUrl(a, b) {
  const one = String(a || '').trim();
  const two = String(b || '').trim();
  if (one === two) return true;
  try {
    const left = new URL(one);
    const right = new URL(two);
    left.hash = '';
    right.hash = '';
    return left.href === right.href;
  } catch {
    return false;
  }
}

export function titleFor(url, title) {
  const text = String(title || '').trim();
  if (text) return text.slice(0, 200);
  try {
    const parsed = new URL(url);
    return (parsed.host + (parsed.pathname === '/' ? '' : parsed.pathname)).slice(0, 200);
  } catch {
    return String(url || '').slice(0, 200);
  }
}

/** Adding the same URL to the same folder twice keeps one bookmark; adding
    back something deleted revives it under its old id. */
export function add(store, { url, title, folder = ROOT, favicon = '', at = new Date().toISOString() } = {}) {
  const clean = cleanUrl(url);
  if (!clean) return { store, item: null, added: false };
  const parent = exists(store, folder) ? folder : ROOT;
  const icon = cleanIcon(favicon);
  const twin = store.items.find(item => sameUrl(item.url, clean) && item.folder === parent && live(item));
  if (twin) return { store, item: twin, added: false };
  const revived = store.items.find(item => sameUrl(item.url, clean) && item.folder === parent && item.deleted);
  if (revived) {
    const item = {
      ...revived,
      title: titleFor(clean, title || revived.title),
      favicon: icon || revived.favicon || '',
      deleted: false,
      restoredAt: at,
      updatedAt: at,
    };
    return {
      store: { ...store, items: store.items.map(row => (row.id === item.id ? item : row)) },
      item,
      added: true,
    };
  }
  const item = {
    id: nextId(), url: clean, title: titleFor(clean, title), folder: parent, favicon: icon, at, updatedAt: at,
  };
  return { store: { ...store, items: store.items.concat(item) }, item, added: true };
}

/** Deleting a folder tombstones the folder and everything under it; deleting
    a bookmark tombstones just that row. */
export function remove(store, id, at = new Date().toISOString()) {
  if (id === ROOT) return store;
  if (!store.folders.some(folder => folder.id === id)) {
    return {
      ...store,
      items: store.items.map(item => (item.id === id && live(item)
        ? { ...item, deleted: true, deletedAt: at, updatedAt: at }
        : item)),
    };
  }
  const gone = descendants(store, id);
  gone.add(id);
  return {
    folders: store.folders.map(folder => (gone.has(folder.id) && folder.id !== ROOT
      ? { ...folder, deleted: true, deletedAt: at, updatedAt: at }
      : folder)),
    items: store.items.map(item => (gone.has(item.folder) && live(item)
      ? { ...item, deleted: true, deletedAt: at, updatedAt: at }
      : item)),
  };
}

/** Fill empty icons for one site once its page reports an icon. A bookmark
    that already has an icon keeps it, so two tabs on the same site cannot
    fight over the bar. */
export function fillIcons(store, origin, icon, at = new Date().toISOString()) {
  const clean = cleanIcon(icon);
  const site = String(origin || '');
  if (!clean || !site) return store;
  let changed = false;
  const items = store.items.map(item => {
    if (item.deleted || item.favicon || !item.url) return item;
    try {
      if (new URL(item.url).origin !== site) return item;
    } catch {
      return item;
    }
    changed = true;
    return { ...item, favicon: clean, updatedAt: at };
  });
  return changed ? { ...store, items } : store;
}

export function update(store, id, patch = {}, at = new Date().toISOString()) {
  return {
    ...store,
    items: store.items.map(item => (item.id === id
      ? {
        ...item,
        title: titleFor(item.url, patch.title ?? item.title),
        url: cleanUrl(patch.url) || item.url,
        favicon: patch.favicon !== undefined ? cleanIcon(patch.favicon) : (item.favicon || ''),
        updatedAt: at,
      }
      : item)),
  };
}

export function exists(store, folderId) {
  return store.folders.some(folder => folder.id === folderId && live(folder));
}

export function children(store, folderId = ROOT) {
  return store.folders.filter(folder => folder.parent === folderId && live(folder));
}

export function itemsIn(store, folderId = ROOT) {
  return store.items.filter(item => item.folder === folderId && live(item));
}

/** The folder and everything under it, so a delete takes the subtree. */
export function descendants(store, folderId) {
  const found = new Set();
  const walk = id => {
    for (const folder of store.folders) {
      if (folder.parent === id && live(folder) && !found.has(folder.id)) {
        found.add(folder.id);
        walk(folder.id);
      }
    }
  };
  walk(folderId);
  return found;
}

export function addFolder(store, { name, parent = ROOT } = {}) {
  const label = String(name || '').trim().slice(0, 80) || 'New folder';
  const folder = {
    id: nextId('f'),
    name: label,
    parent: exists(store, parent) ? parent : ROOT,
    updatedAt: new Date().toISOString(),
  };
  return { store: { ...store, folders: store.folders.concat(folder) }, folder };
}

export function renameFolder(store, id, name, at = new Date().toISOString()) {
  return {
    ...store,
    folders: store.folders.map(folder => (folder.id === id && id !== ROOT
      ? { ...folder, name: String(name || '').trim().slice(0, 80) || folder.name, updatedAt: at }
      : folder)),
  };
}

export function moveTo(store, id, folder, at = new Date().toISOString()) {
  const target = exists(store, folder) ? folder : ROOT;
  return {
    ...store,
    items: store.items.map(item => (item.id === id ? { ...item, folder: target, updatedAt: at } : item)),
  };
}

/** Put a bookmark at a new position among its own folder's live rows. The
    flat item array is the order the bar draws, so moving the row moves it. */
export function move(store, id, index, at = new Date().toISOString()) {
  const item = store.items.find(row => row.id === id && live(row));
  if (!item) return store;
  const siblings = store.items.filter(row => row.folder === item.folder && live(row));
  const from = siblings.indexOf(item);
  const to = Number(index);
  if (!Number.isFinite(to) || siblings.length < 2) return store;
  const target = Math.max(0, Math.min(siblings.length - 1, Math.trunc(to)));
  if (from === target) return store;
  const order = siblings.slice();
  order.splice(from, 1);
  order.splice(target, 0, item);
  let cursor = 0;
  const items = store.items.map(row => {
    if (row.folder !== item.folder || !live(row)) return row;
    const next = order[cursor++];
    return next.id === item.id ? { ...next, updatedAt: at } : next;
  });
  return { ...store, items };
}

/** Depth-first walk in folder order, for the bar and the manager. */
export function tree(store, folderId = ROOT, depth = 0) {
  const folders = children(store, folderId).map(folder => ({
    folder,
    depth,
    items: itemsIn(store, folder.id),
    children: tree(store, folder.id, depth + 1),
  }));
  return {
    folder: store.folders.find(item => item.id === folderId && live(item)) || null,
    items: itemsIn(store, folderId),
    children: folders,
  };
}

export function search(store, query) {
  const needle = String(query || '').trim().toLowerCase();
  const rows = store.items.filter(live);
  if (!needle) return rows;
  return rows.filter(item =>
    item.title.toLowerCase().includes(needle) || item.url.toLowerCase().includes(needle));
}

/**
 * Keep only what looks like a bookmark; a corrupt document must not crash a
 * boot. Old tombstones are dropped, or the document would grow forever.
 */
export function sanitize(value, { now = Date.now() } = {}) {
  const source = value && typeof value === 'object' ? value : {};
  const folders = [{ id: ROOT, name: 'Bookmarks', parent: null }];
  const seen = new Set([ROOT]);
  const cutoff = now - TOMBSTONE_DAYS * 24 * 60 * 60 * 1000;
  const recent = row => !row.deleted || Date.parse(String(row.updatedAt || '')) > cutoff;

  for (const folder of Array.isArray(source.folders) ? source.folders : []) {
    const id = String(folder && folder.id || '').slice(0, 40);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const parent = String(folder && folder.parent || ROOT);
    folders.push({
      id,
      name: String(folder && folder.name || 'Folder').slice(0, 80),
      parent: seen.has(parent) ? parent : ROOT,
      ...(folder.deleted ? {
        deleted: true,
        deletedAt: String(folder.deletedAt || folder.updatedAt || ''),
        updatedAt: String(folder.updatedAt || ''),
      } : {}),
    });
  }

  /* One row per folder and address. A live copy beats an older tombstone;
     a newer tombstone still wins, so a delete cannot be undone by a stale
     duplicate that happened to be written first. */
  const chosen = new Map();
  for (const item of Array.isArray(source.items) ? source.items : []) {
    const url = cleanUrl(item && item.url);
    const folder = String(item && item.folder || ROOT);
    const deleted = Boolean(item && item.deleted);
    /* A tombstone may arrive from the account with no address at all: the
       server copy only needs its id to keep the delete in force. */
    if (!url && !deleted) continue;
    if (deleted && !recent(item)) continue;
    const row = {
      id: String(item && item.id || nextId()).slice(0, 40),
      url,
      title: deleted ? '' : titleFor(url, item && item.title),
      folder: seen.has(folder) ? folder : ROOT,
      at: String(item && item.at || new Date(0).toISOString()).slice(0, 40),
      ...(deleted ? { deleted: true } : { favicon: cleanIcon(item && item.favicon) }),
      ...(item.deletedAt ? { deletedAt: String(item.deletedAt).slice(0, 40) } : {}),
      ...(item.restoredAt ? { restoredAt: String(item.restoredAt).slice(0, 40) } : {}),
      ...(item.updatedAt ? { updatedAt: String(item.updatedAt).slice(0, 40) } : {}),
    };
    const key = deleted ? 'deleted:' + row.id : row.folder + '\n' + url;
    const previous = chosen.get(key);
    if (!previous) {
      chosen.set(key, row);
      continue;
    }
    const rowTime = Date.parse(row.updatedAt || '') || 0;
    const previousTime = Date.parse(previous.updatedAt || '') || 0;
    if (Boolean(row.deleted) !== Boolean(previous.deleted)) {
      const deleted = row.deleted ? row : previous;
      const liveRow = row.deleted ? previous : row;
      const deleteTime = Date.parse(deleted.deletedAt || deleted.updatedAt || '') || 0;
      const restoreTime = Date.parse(liveRow.restoredAt || '') || 0;
      chosen.set(key, restoreTime > deleteTime ? liveRow : deleted);
    } else if (rowTime > previousTime || (rowTime === previousTime && row.deleted && !previous.deleted)) {
      chosen.set(key, row);
    }
  }
  const items = [...chosen.values()];

  /* A tombstoned folder must not orphan a live item. */
  const liveFolders = new Set(folders.filter(live).map(folder => folder.id));
  return {
    folders,
    items: items.map(item => (liveFolders.has(item.folder) ? item : { ...item, folder: ROOT })),
  };
}
