/* Two machines, one account. Every document carries an updatedAt and every
   bookmark carries its own, so the merge is last-write-wins per row and a
   delete is a tombstone rather than a missing row. Merging is idempotent:
   merging the same pair twice changes nothing the second time. */

export const DOC_VERSION = 1;

export function envelope(data, { at = new Date().toISOString(), device = '' } = {}) {
  return { version: DOC_VERSION, updatedAt: at, device, data };
}

export function parse(raw, fallback) {
  if (!raw) return fallback;
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!value || typeof value !== 'object') return fallback;
    return value;
  } catch {
    return fallback;
  }
}

const timeOf = value => {
  const stamp = Date.parse(String(value || ''));
  return Number.isFinite(stamp) ? stamp : 0;
};

function mergeRows(localRows, remoteRows, key) {
  const rows = new Map();
  for (const row of localRows || []) {
    if (row && row[key]) rows.set(row[key], row);
  }
  for (const row of remoteRows || []) {
    if (!row || !row[key]) continue;
    const current = rows.get(row[key]);
    if (!current) {
      rows.set(row[key], row);
      continue;
    }
    const incoming = timeOf(row.updatedAt);
    const currentTime = timeOf(current.updatedAt);
    if (Boolean(row.deleted) !== Boolean(current.deleted)) {
      /* A delete beats a later title, icon or folder edit. Only a deliberate
         add-back, marked with restoredAt, may revive the row. */
      const deleted = row.deleted ? row : current;
      const liveRow = row.deleted ? current : row;
      const deleteTime = timeOf(deleted.deletedAt || deleted.updatedAt);
      const restoreTime = timeOf(liveRow.restoredAt);
      rows.set(row[key], restoreTime > deleteTime ? liveRow : deleted);
      continue;
    }
    /* A delete wins a tie: otherwise two machines that saw the same instant
       could put a removed bookmark back. */
    if (incoming > currentTime || (incoming === currentTime && row.deleted && !current.deleted)) {
      rows.set(row[key], row);
    }
  }
  return [...rows.values()];
}

/**
 * @returns {{store: {folders: object[], items: object[]}, changed: boolean}}
 */
export function mergeBookmarks(local, remote) {
  /* Tombstones travel: a row deleted on one machine has to reach the other,
     so deleted rows stay in the document and only the display filters them. */
  const folders = mergeRows(local.folders, remote.folders, 'id');
  const root = folders.findIndex(folder => folder.id === 'root');
  if (root === -1) {
    folders.unshift({ id: 'root', name: 'Bookmarks', parent: null });
  } else {
    const { deleted: _deleted, ...rest } = folders[root];
    folders[root] = { ...rest, name: 'Bookmarks', parent: null };
  }
  const items = mergeRows(local.items, remote.items, 'id');
  const store = { folders, items };
  return { store, changed: !same(store, local) };
}

/** History rows: one per URL, visits is the max so a repeated merge is a no-op. */
export function mergeHistory(local, remote, { limit = 5000 } = {}) {
  const rows = new Map();
  for (const row of local || []) {
    if (row && row.url) rows.set(row.url, row);
  }
  for (const row of remote || []) {
    if (!row || !row.url) continue;
    const current = rows.get(row.url);
    if (!current) {
      rows.set(row.url, row);
      continue;
    }
    rows.set(row.url, {
      url: row.url,
      title: timeOf(row.at) > timeOf(current.at) ? row.title : current.title,
      at: timeOf(row.at) > timeOf(current.at) ? row.at : current.at,
      visits: Math.max(Number(current.visits) || 1, Number(row.visits) || 1),
    });
  }
  const list = [...rows.values()]
    .sort((a, b) => timeOf(b.at) - timeOf(a.at))
    .slice(0, limit);
  return { list, changed: !same(list, local) };
}

/** Extensions: one row per id, carrying whether it is on. A removed row stays
    as a tombstone, so a machine that still has the extension takes it away
    instead of putting it back. */
export function mergeExtensions(local, remote) {
  const left = local && Array.isArray(local.items) ? local : { items: [] };
  const items = mergeRows(left.items, remote && remote.items, 'id');
  const store = { items };
  return { store, changed: !same(store, left) };
}

/** Settings: last-write-wins per key. A key carries its own timestamp when the
    writer is new enough to record one; older documents fall back to the
    document stamp. */
const WIDGET_KEYS = new Set(['widgetAudio', 'widgetWeather']);

const settingStamp = (doc, key) => timeOf(doc.keyTimes && doc.keyTimes[key]) || timeOf(doc.updatedAt);

export function mergeSettings(local, remote) {
  const left = local && local.values ? local : { values: {}, updatedAt: new Date(0).toISOString() };
  const right = remote && remote.values ? remote : { values: {}, updatedAt: new Date(0).toISOString() };
  const leftValues = left.values || {};
  const rightValues = right.values || {};
  const values = {};
  const keyTimes = {};
  for (const key of new Set([...Object.keys(leftValues), ...Object.keys(rightValues)])) {
    const hasLeft = Object.prototype.hasOwnProperty.call(leftValues, key);
    const hasRight = Object.prototype.hasOwnProperty.call(rightValues, key);
    const leftExplicit = Boolean(left.keyTimes && left.keyTimes[key]);
    const rightExplicit = Boolean(right.keyTimes && right.keyTimes[key]);
    let takeLeft;
    if (!hasLeft) takeLeft = false;
    else if (!hasRight) takeLeft = true;
    else if (WIDGET_KEYS.has(key) && leftExplicit && !rightExplicit) takeLeft = true;
    else takeLeft = settingStamp(right, key) <= settingStamp(left, key);
    const source = takeLeft ? left : right;
    values[key] = (takeLeft ? leftValues : rightValues)[key];
    keyTimes[key] = source.keyTimes && source.keyTimes[key] ? source.keyTimes[key] : source.updatedAt;
  }
  const rightWins = timeOf(right.updatedAt) > timeOf(left.updatedAt);
  const result = {
    values,
    updatedAt: rightWins ? right.updatedAt : left.updatedAt,
    keyTimes,
  };
  return {
    settings: result,
    changed: !same(result.values, leftValues) || !same(result.keyTimes, left.keyTimes || {}),
  };
}

export function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Which side is newer, for the "pull or push" decision on boot. */
export function newer(local, remote) {
  if (!remote) return 'local';
  if (!local) return 'remote';
  return timeOf(remote.updatedAt) >= timeOf(local.updatedAt) ? 'remote' : 'local';
}
