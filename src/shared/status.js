/* The status page's model, shared by the page and its tests. */

/* A row marked informational (the newest release, say) is reported but never
   makes the page say something is down: no release is a fact, not an outage. */
export function stateOf(checks) {
  const rows = (Array.isArray(checks) ? checks : []).filter(row => !row.informational);
  if (rows.length === 0) return 'unknown';
  const down = rows.filter(row => !row.ok).length;
  if (down === 0) return 'up';
  if (down === rows.length) return 'down';
  return 'partial';
}

export function summarise(checks) {
  const state = stateOf(checks);
  if (state === 'up') return 'All systems up';
  if (state === 'down') return 'Down';
  if (state === 'partial') return 'Partly up';
  return 'No checks yet';
}

export function ago(iso, now = Date.now()) {
  const at = Date.parse(String(iso || ''));
  if (!Number.isFinite(at)) return '';
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

export function slowest(checks) {
  const rows = (checks || []).filter(row => row.ok && Number.isFinite(row.ms));
  if (rows.length === 0) return 0;
  return rows.reduce((best, row) => Math.max(best, row.ms), 0);
}
