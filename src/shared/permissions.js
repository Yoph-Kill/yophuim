/* Site permissions. The browser asks once per site and remembers the answer;
   this module is the rules, the defaults and the Electron permission names,
   with no Electron or DOM so both the main process and the pages can share
   them. */

import { originOf, normaliseOrigin } from './url.js';

export const PERMISSIONS = [
  { key: 'camera', label: 'Camera' },
  { key: 'microphone', label: 'Microphone' },
  { key: 'geolocation', label: 'Location' },
  { key: 'notifications', label: 'Notifications' },
  { key: 'clipboard', label: 'Clipboard' },
  { key: 'fullscreen', label: 'Full screen' },
];

export const PERMISSION_KEYS = PERMISSIONS.map(item => item.key);
export const PERMISSION_LABELS = Object.fromEntries(PERMISSIONS.map(item => [item.key, item.label]));
export const PERMISSION_VALUES = ['block', 'ask', 'allow'];

/* Reasonable first answers for the sites a new install already knows. A site
   that is not here asks for the sensitive permissions and may go full screen. */
export const DEFAULT_SITE_PERMISSIONS = {
  'https://suite.yoph-platform.com': {
    camera: 'ask', microphone: 'ask', geolocation: 'block',
    notifications: 'allow', clipboard: 'allow', fullscreen: 'allow',
  },
  'https://login.yoph-platform.com': {
    camera: 'ask', microphone: 'ask', geolocation: 'block',
    notifications: 'allow', clipboard: 'allow', fullscreen: 'allow',
  },
  'https://ai.yoph-platform.com': {
    camera: 'ask', microphone: 'ask', geolocation: 'block',
    notifications: 'allow', clipboard: 'allow', fullscreen: 'allow',
  },
  'https://downloads.yoph-platform.com': {
    camera: 'ask', microphone: 'ask', geolocation: 'block',
    notifications: 'allow', clipboard: 'allow', fullscreen: 'allow',
  },
  'https://search.yoph-platform.com': {
    camera: 'ask', microphone: 'ask', geolocation: 'block',
    notifications: 'allow', clipboard: 'allow', fullscreen: 'allow',
  },
  'https://github.com': {
    camera: 'block', microphone: 'block', geolocation: 'block',
    notifications: 'ask', clipboard: 'ask', fullscreen: 'allow',
  },
  'https://www.google.com': {
    camera: 'ask', microphone: 'ask', geolocation: 'ask',
    notifications: 'ask', clipboard: 'ask', fullscreen: 'allow',
  },
  'https://www.youtube.com': {
    camera: 'ask', microphone: 'ask', geolocation: 'block',
    notifications: 'ask', clipboard: 'ask', fullscreen: 'allow',
  },
  'https://en.wikipedia.org': {
    camera: 'block', microphone: 'block', geolocation: 'block',
    notifications: 'block', clipboard: 'ask', fullscreen: 'allow',
  },
};

export function permissionValue(value, fallback = 'ask') {
  const text = String(value || '');
  return PERMISSION_VALUES.includes(text) ? text : fallback;
}

export function defaultPermission(origin, key) {
  const site = DEFAULT_SITE_PERMISSIONS[normaliseOrigin(origin)];
  if (site && PERMISSION_KEYS.includes(key)) return permissionValue(site[key]);
  return key === 'fullscreen' ? 'allow' : 'ask';
}

export function siteLabel(origin) {
  try {
    return new URL(String(origin || '')).host.replace(/^www\./i, '');
  } catch {
    return String(origin || '');
  }
}

/** Every permission for one site, saved values first and defaults after. */
export function sitePermissions(origin, saved = {}) {
  const site = normaliseOrigin(origin);
  if (!site) return null;
  const rows = saved && typeof saved === 'object' ? saved : {};
  const values = {};
  for (const key of PERMISSION_KEYS) {
    values[key] = permissionValue(rows[key], defaultPermission(site, key));
  }
  return { origin: site, label: siteLabel(site), permissions: values };
}

/** The websites a person can manage: everything saved, every default site,
    and every site the history remembers. */
export function permissionSites(saved = {}, extraUrls = []) {
  const seen = new Set();
  const byOrigin = new Map();
  for (const [key, value] of Object.entries(saved || {})) {
    const site = normaliseOrigin(key);
    if (!site) continue;
    seen.add(site);
    byOrigin.set(site, { ...(byOrigin.get(site) || {}), ...(value && typeof value === 'object' ? value : {}) });
  }
  for (const origin of Object.keys(DEFAULT_SITE_PERMISSIONS)) seen.add(origin);
  for (const value of extraUrls || []) {
    const site = originOf(value);
    if (site) seen.add(site);
  }
  return [...seen]
    .map(origin => sitePermissions(origin, byOrigin.get(origin) || {}))
    .filter(Boolean)
    .sort((a, b) => a.label.localeCompare(b.label) || a.origin.localeCompare(b.origin));
}

/** Electron's permission name to the rows this browser manages. A media
    request can ask for the camera, the microphone, or both. */
export function permissionKeysFor(permission, details = {}) {
  const name = String(permission || '');
  if (name === 'geolocation') return ['geolocation'];
  if (name === 'notifications') return ['notifications'];
  if (name === 'clipboard-read') return ['clipboard'];
  if (name === 'fullscreen') return ['fullscreen'];
  if (name === 'media') {
    const types = Array.isArray(details.mediaTypes) ? details.mediaTypes.map(String) : [];
    const keys = [];
    if (types.includes('video')) keys.push('camera');
    if (types.includes('audio')) keys.push('microphone');
    return keys.length ? keys : ['camera', 'microphone'];
  }
  return [];
}

/** What a prompt should say when more than one permission is requested. */
export function permissionSummary(keys) {
  const labels = (keys || []).map(key => PERMISSION_LABELS[key]).filter(Boolean);
  if (labels.length === 0) return '';
  if (labels.length === 1) return labels[0];
  if (labels.length === 2) return labels[0] + ' and ' + labels[1];
  return labels.slice(0, -1).join(', ') + ' and ' + labels[labels.length - 1];
}
