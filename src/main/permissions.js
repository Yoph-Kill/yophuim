/* Per-site permission answers. The file holds only the sites a person has
   changed; every other site follows the defaults in shared/permissions.js. */

import { readJson, writeJson } from './store.js';
import {
  PERMISSION_KEYS, permissionValue, defaultPermission, sitePermissions, permissionSites,
} from '../shared/permissions.js';
import { normaliseOrigin } from '../shared/url.js';

export function createPermissions({ file, load, save, onChange } = {}) {
  let rows = load ? load() : readJson(file, {});
  if (!rows || typeof rows !== 'object' || Array.isArray(rows)) rows = {};

  const notify = () => { if (onChange) onChange(); };
  const persist = next => {
    rows = next;
    if (save) save(rows);
    else writeJson(file, rows);
    notify();
  };

  function get(origin, key) {
    const site = normaliseOrigin(origin);
    if (!site || !PERMISSION_KEYS.includes(key)) return 'ask';
    const saved = rows[site] && rows[site][key];
    return permissionValue(saved, defaultPermission(site, key));
  }

  function set(origin, key, value) {
    const site = normaliseOrigin(origin);
    if (!site) return { ok: false, message: 'That website address is not valid.' };
    if (!PERMISSION_KEYS.includes(key)) return { ok: false, message: 'That permission is not known.' };
    const answer = permissionValue(value, '');
    if (!answer) return { ok: false, message: 'Choose block, ask or allow.' };
    const next = { ...rows, [site]: { ...(rows[site] || {}), [key]: answer } };
    persist(next);
    return { ok: true, origin: site, key, value: answer };
  }

  function site(origin) {
    const normalized = normaliseOrigin(origin);
    if (!normalized) return { ok: false, message: 'That website address is not valid.' };
    return { ok: true, ...sitePermissions(normalized, rows[normalized] || {}) };
  }

  function list(extraUrls = []) {
    return { ok: true, sites: permissionSites(rows, extraUrls) };
  }

  return {
    get,
    set,
    site,
    list,
    rows: () => ({ ...rows }),
  };
}
