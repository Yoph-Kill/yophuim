/* Checks the published manifest, at most every few hours, and keeps the last
   answer on disk so a launch with no network still knows what it knew. */

import path from 'node:path';
import { readJson, writeJson } from './store.js';
import { MANIFEST_URL, decision, dueForCheck } from '../shared/update.js';

export function createUpdater({
  dir,
  current,
  fetchImpl = globalThis.fetch,
  shell,
  manifestUrl = MANIFEST_URL,
  now = () => new Date().toISOString(),
  platform = process.platform,
  arch = process.arch,
}) {
  const file = path.join(dir, 'update.json');
  const saved = readJson(file, null) || {};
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

  if (saved.manifest) Object.assign(state, decision({ current, manifest: saved.manifest, platform, arch }));

  async function check({ force = false } = {}) {
    if (!force && !dueForCheck(state.lastCheckedAt)) return { ok: true, cached: true, ...state };
    state.checking = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let outcome;
    try {
      const response = await fetchImpl(manifestUrl, { cache: 'no-store', signal: controller.signal });
      if (!response.ok) throw new Error('The update manifest answered ' + response.status + '.');
      const manifest = await response.json();
      if (!manifest || !manifest.version) throw new Error('The update manifest had no version.');
      Object.assign(state, decision({ current, manifest, platform, arch }), { error: '' });
      state.lastCheckedAt = now();
      writeJson(file, { checkedAt: state.lastCheckedAt, manifest });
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
