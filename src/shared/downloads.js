/* The download list as data. The main process owns the DownloadItems and the
   files; everything here is a pure function of the rows, so the toolbar badge,
   the menu and the tests all read the same answer. */

export const MAX_ROWS = 100;

const STATES = new Set(['progress', 'paused', 'completed', 'cancelled', 'failed', 'interrupted']);

export const isActive = row => Boolean(row) && (row.state === 'progress' || row.state === 'paused');

/** 0-100, or -1 when the server never said how large the file is. */
export function percentOf(row) {
  const total = Number(row && row.total) || 0;
  const received = Number(row && row.received) || 0;
  if (total <= 0) return -1;
  return Math.max(0, Math.min(100, Math.round((received / total) * 100)));
}

export function sizeText(bytes) {
  const value = Number(bytes) || 0;
  if (value <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || size >= 100 ? 0 : size >= 10 ? 1 : 2;
  return `${size.toFixed(digits)} ${units[unit]}`;
}

export const speedText = rate => (Number(rate) > 0 ? `${sizeText(rate)}/s` : '');

/** The one line under a name: what happened, or how far along it is. */
export function detailText(row) {
  const state = String((row && row.state) || '');
  const received = Number(row && row.received) || 0;
  const total = Number(row && row.total) || 0;
  const speed = speedText(row && row.rate);
  if (state === 'progress') {
    const tail = speed ? ` · ${speed}` : '';
    return total > 0
      ? `${sizeText(received)} of ${sizeText(total)}${tail}`
      : `${sizeText(received) || 'Starting'}${tail}`;
  }
  if (state === 'paused') {
    return total > 0 ? `Paused · ${sizeText(received)} of ${sizeText(total)}` : 'Paused';
  }
  if (state === 'completed') return sizeText(total || received) || 'Done';
  if (state === 'failed') return 'Failed · check your connection';
  if (state === 'interrupted') return 'Interrupted · retry to continue';
  if (state === 'cancelled') return 'Cancelled';
  return '';
}

/* --------------------------------------------------------------- the list */

export function addRow(rows, row) {
  const next = [row, ...(Array.isArray(rows) ? rows : [])];
  if (next.length <= MAX_ROWS) return next;
  /* The cap is about old history, so a file still moving is never the row
     that goes. */
  const budget = Math.max(0, MAX_ROWS - next.filter(isActive).length);
  let used = 0;
  return next.filter(item => {
    if (isActive(item)) return true;
    if (used >= budget) return false;
    used += 1;
    return true;
  });
}

export function patchRow(rows, id, fields) {
  return (Array.isArray(rows) ? rows : []).map(row => (row.id === id ? { ...row, ...fields } : row));
}

export const removeRow = (rows, id) => (Array.isArray(rows) ? rows : []).filter(row => row.id !== id);

/** Clear all leaves the files that are still moving alone. */
export const clearFinished = rows => (Array.isArray(rows) ? rows : []).filter(isActive);

export const unseenCount = rows => (Array.isArray(rows) ? rows : [])
  .filter(row => !row.seen && (row.state === 'completed' || row.state === 'failed')).length;

export const markSeen = rows => (Array.isArray(rows) ? rows : []).map(row => ({ ...row, seen: true }));

/* ------------------------------------------------------------ what a view sees */

/** One row per file, with the flags a button needs already decided. */
export function viewRows(rows) {
  return (Array.isArray(rows) ? rows : []).map(row => {
    const state = String(row.state || '');
    const path = String(row.path || '');
    const done = state === 'completed';
    return {
      id: String(row.id || ''),
      name: String(row.name || 'Download'),
      state,
      kind: row.kind === 'update' ? 'update' : 'file',
      percent: percentOf(row),
      detail: detailText(row),
      open: done && Boolean(path),
      install: done && row.kind === 'update' && Boolean(path),
      pause: state === 'progress',
      resume: state === 'paused',
      cancel: isActive(row),
      retry: ['failed', 'interrupted', 'cancelled'].includes(state) && Boolean(row.url),
      remove: !isActive(row),
    };
  });
}

/** The toolbar badge and the menu, in one object. */
export function summary(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const active = list.filter(isActive);
  const first = active[0] || null;
  return {
    items: viewRows(list),
    active: active.length,
    unseen: unseenCount(list),
    progress: first ? percentOf(first) : 0,
    paused: Boolean(first) && first.state === 'paused',
    update: list.some(row => row.kind === 'update' && isActive(row)),
  };
}

/* ------------------------------------------------------------- on disk */

/** Only what survives a restart: a file that was moving is interrupted now. */
export function toDisk(rows) {
  return (Array.isArray(rows) ? rows : []).slice(0, MAX_ROWS).map(row => ({
    id: String(row.id || ''),
    name: String(row.name || 'Download'),
    url: String(row.url || ''),
    path: String(row.path || ''),
    state: isActive(row) ? 'interrupted' : String(row.state || 'failed'),
    received: Number(row.received) || 0,
    total: Number(row.total) || 0,
    kind: row.kind === 'update' ? 'update' : 'file',
    endedAt: Number(row.endedAt) || 0,
    seen: Boolean(row.seen),
  })).filter(row => row.id);
}

export function fromDisk(raw) {
  const list = Array.isArray(raw) ? raw : [];
  return list.filter(row => row && row.id).map(row => {
    const state = STATES.has(row.state) ? row.state : 'failed';
    return {
      id: String(row.id),
      name: String(row.name || 'Download'),
      url: String(row.url || ''),
      path: String(row.path || ''),
      state: isActive(row) ? 'interrupted' : state,
      received: Number(row.received) || 0,
      total: Number(row.total) || 0,
      rate: 0,
      kind: row.kind === 'update' ? 'update' : 'file',
      startedAt: 0,
      endedAt: Number(row.endedAt) || 0,
      seen: Boolean(row.seen),
    };
  }).slice(0, MAX_ROWS);
}
