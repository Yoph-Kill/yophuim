/* History, top sites and the omnibox suggestion list. */

export const MAX_ENTRIES = 5000;

function key(url) {
  return String(url || '').replace(/#.*$/, '');
}

export function entry({ url, title, at = new Date().toISOString() } = {}) {
  return {
    url: key(url),
    title: String(title || url || '').slice(0, 200),
    at,
    visits: 1,
  };
}

/**
 * One row per URL: a second visit bumps the count and the time instead of
 * adding a line, which keeps a long-lived document small.
 */
export function record(history, incoming, { limit = MAX_ENTRIES } = {}) {
  const url = key(incoming && incoming.url);
  if (!url || url.startsWith('yoph://')) return history;
  const index = history.findIndex(row => row.url === url);
  const next = history.slice();
  if (index === -1) {
    next.unshift({ ...entry(incoming), url, visits: 1 });
  } else {
    next[index] = {
      ...next[index],
      title: String(incoming.title || next[index].title).slice(0, 200),
      at: incoming.at || next[index].at,
      visits: (next[index].visits || 1) + 1,
    };
    next.unshift(next.splice(index, 1)[0]);
  }
  return next.slice(0, limit);
}

export function remove(history, url) {
  const target = key(url);
  return history.filter(row => row.url !== target);
}

export function clear() {
  return [];
}

/** The new tab page: one row per site, most visited first. */
export function topSites(history, count = 8) {
  const sites = new Map();
  for (const row of history) {
    let host = '';
    try {
      host = new URL(row.url).host.replace(/^www\./i, '');
    } catch {
      continue;
    }
    if (!host) continue;
    const seen = sites.get(host);
    const score = (row.visits || 1);
    if (!seen || score > seen.score) {
      sites.set(host, { host, url: row.url, title: row.title, score, at: row.at });
    } else {
      seen.score += score;
    }
  }
  return [...sites.values()]
    .sort((a, b) => b.score - a.score || String(b.at).localeCompare(String(a.at)))
    .slice(0, count)
    .map(({ host, url, title }) => ({ host, url, title }));
}

/**
 * Omnibox suggestions: what you typed, then history and bookmarks that start
 * with it, then ones that merely contain it. Bookmarks win ties.
 */
export function suggest(history, bookmarks, query, count = 6) {
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return [];
  const scored = [];
  const seen = new Set();

  const score = (text, bonus) => {
    const value = text.toLowerCase();
    if (value.startsWith(needle)) return 100 + bonus;
    const at = value.indexOf(needle);
    if (at > 0) return 50 - Math.min(40, at) + bonus;
    return 0;
  };

  for (const item of bookmarks || []) {
    const value = Math.max(score(item.title || '', 20), score(item.url, 15));
    if (!value || seen.has(item.url)) continue;
    seen.add(item.url);
    scored.push({ url: item.url, title: item.title || item.url, kind: 'bookmark', score: value });
  }

  for (const row of history || []) {
    const value = Math.max(score(row.title || '', 0), score(row.url, 0));
    if (!value || seen.has(row.url)) continue;
    seen.add(row.url);
    scored.push({ url: row.url, title: row.title || row.url, kind: 'history', score: value + Math.min(10, row.visits || 1) });
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, count)
    .map(({ url, title, kind }) => ({ url, title, kind }));
}

/** "3 visits · last Tuesday" for the history page. */
export function describe(row) {
  const visits = Number(row.visits || 1);
  return visits === 1 ? '1 visit' : `${visits} visits`;
}
