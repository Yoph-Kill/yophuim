/* Cover art for the new tab's now-playing widget. Windows and macOS usually
   hand over a thumbnail with the track, but a page's mediaSession often has
   none and Linux almost never does. When the track is known and the picture is
   not, the album is looked up once by artist and name and the answer is kept:
   the page asks every four seconds and must never wait on a search. */

const SEARCH = 'https://itunes.apple.com/search';
const HIT_MS = 6 * 60 * 60 * 1000;
const MISS_MS = 10 * 60 * 1000;
const LIMIT = 60;

const clean = value => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
const fold = value => clean(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** What to search for: the artist with the album, or with the title when the
    track does not say which album it came from. */
export function coverTerm({ artist, album, title } = {}) {
  const who = clean(artist);
  const what = clean(album) || clean(title);
  if (!who || !what) return '';
  return `${who} ${what}`.slice(0, 120);
}

/** The first result by the same artist (and on the same album, when one was
    named), at 300px. A wrong cover is worse than an empty square, so a near
    miss is refused rather than shown. */
export function pickArtwork(body, { artist, album } = {}) {
  const rows = body && Array.isArray(body.results) ? body.results : [];
  const who = fold(artist);
  const record = fold(album);
  for (const row of rows) {
    const url = clean(row && row.artworkUrl100);
    if (!/^https:\/\//i.test(url)) continue;
    const found = fold(row.artistName);
    if (who && found && !found.includes(who) && !who.includes(found)) continue;
    const named = fold(row.collectionName);
    if (record && named && !named.includes(record)) continue;
    return url.replace(/\/\d+x\d+bb\./, '/300x300bb.');
  }
  return '';
}

export function createCoverArt({ fetch: fetchImpl = globalThis.fetch, now = () => Date.now(), limit = LIMIT } = {}) {
  const kept = new Map();
  const asking = new Set();

  function get(term) {
    const row = kept.get(term);
    if (!row) return undefined;
    if (now() - row.at > (row.url ? HIT_MS : MISS_MS)) {
      kept.delete(term);
      return undefined;
    }
    return row.url;
  }

  function keep(term, url) {
    kept.set(term, { url, at: now() });
    while (kept.size > limit) kept.delete(kept.keys().next().value);
  }

  return {
    /** The cover already known for this track, or ''. */
    known(info) {
      const term = coverTerm(info || {});
      return term ? get(term) || '' : '';
    },

    /** Look it up in the background. Never throws; the next poll picks it up. */
    async fill(info) {
      const term = coverTerm(info || {});
      if (!term || asking.has(term) || get(term) !== undefined) return '';
      asking.add(term);
      try {
        const album = clean(info && info.album);
        const query = new URLSearchParams({ term, media: 'music', entity: album ? 'album' : 'song', limit: '3' });
        const answer = await fetchImpl(`${SEARCH}?${query}`, { signal: AbortSignal.timeout(4000) });
        if (!answer.ok) throw new Error(String(answer.status));
        const url = pickArtwork(await answer.json(), info);
        keep(term, url);
        return url;
      } catch {
        /* A miss is remembered too, or an offline machine would ask again on
           every poll. It expires long before a hit does. */
        keep(term, '');
        return '';
      } finally {
        asking.delete(term);
      }
    },
  };
}
