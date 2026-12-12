/* Checks the published releases, at most every few hours, and keeps the last
   answer on disk so a launch with no network still knows what it knew. */

import path from 'node:path';
import { readJson, writeJson } from './store.js';
import { MANIFEST_URL, RELEASES_URL, decision, decisionFromRelease, dueForCheck, newestRelease } from '../shared/update.js';

export function createUpdater({
  dir,
  current,
  fetchImpl = globalThis.fetch,
  shell,
  manifestUrl = MANIFEST_URL,
  releasesUrl = RELEASES_URL,
  now = () => new Date().toISOString(),
  platform = process.platform,
  arch = process.arch,
}) {
  const file = path.join(dir, 'update.json');
  const saved = readJson(file, null) || {};
  let lastManifest = saved.manifest || null;
  const state = {
    checking: false,
    available: false,
    version: '',
    notes: '',
    url: '',
    api: '',
    lastCheckedAt: String(saved.checkedAt || ''),
    error: '',
  };

  /** What the two sources say, in one answer. The release carries the
      version, the notes and the installers; the manifest carries the API
      address, and stands in for the release when the list cannot be read. */
  function settle({ entry, manifest }) {
    const fromManifest = manifest ? decision({ current, manifest, platform, arch }) : null;
    const fromRelease = entry ? decisionFromRelease({ current, entry, platform, arch }) : null;
    /* A release whose installers are still being built has no download for
       this computer yet; offering it would be a button that cannot work. */
    const next = fromRelease && (fromRelease.url || !fromManifest) ? fromRelease : fromManifest;
    if (!next) return null;
    if (fromManifest && fromManifest.api) next.api = fromManifest.api;
    return next;
  }

  const remembered = settle({ entry: saved.release || null, manifest: saved.manifest || null });
  if (remembered) Object.assign(state, remembered);

  async function check({ force = false } = {}) {
    if (!force && !dueForCheck(state.lastCheckedAt)) return { ok: true, cached: true, ...state };
    state.checking = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const read = async (url, label) => {
      try {
        const response = await fetchImpl(url, { cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error(`${label} answered ${response.status}.`);
        return await response.json();
      } catch (error) {
        return { error: String((error && error.message) || `Could not read the ${label.toLowerCase()}.`) };
      }
    };
    let outcome;
    try {
      /* Both at once: either one alone is enough to answer, and a GitHub
         outage should not stop the app learning about a new version. */
      const [releases, manifest] = await Promise.all([
        read(releasesUrl, 'The release list'),
        read(manifestUrl, 'The update manifest'),
      ]);
      const entry = Array.isArray(releases) ? newestRelease(releases) : null;
      const doc = manifest && !manifest.error ? manifest : null;
      if (doc) lastManifest = doc;
      const next = settle({ entry, manifest: doc || lastManifest });
      if (!next) {
        const reason = (releases && releases.error) || (manifest && manifest.error) || 'Could not check for updates.';
        throw new Error(reason);
      }
      Object.assign(state, next, { error: '' });
      state.lastCheckedAt = now();
      writeJson(file, { checkedAt: state.lastCheckedAt, manifest: lastManifest, release: entry });
      outcome = { ok: true, cached: false };
    } catch (error) {
      state.error = String(error && error.message || 'Could not check for updates.');
      outcome = { ok: false, message: state.error };
    } finally {
      clearTimeout(timer);
      state.checking = false;
    }
    return { ...outcome, ...state };
  }

  async function open() {
    if (!state.url) return { ok: false, message: 'There is no download for this computer yet.' };
    await shell.openExternal(state.url);
    return { ok: true, url: state.url };
  }

  return { check, open, state: () => ({ ...state }) };
}
