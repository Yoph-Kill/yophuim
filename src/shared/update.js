/* The update manifest, read from the published site exactly the way the main
   Yoph app reads desktop/latest.json: version, notes, one download per
   platform, and the API address so a move does not need a new release. */

export const MANIFEST_URL = 'https://yoph-kill.github.io/yophuim/desktop/latest.json';
export const CHECK_HOURS = 6;

export function parseVersion(text) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(text || '').trim());
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre: match[4] || '' };
}

/** -1, 0 or 1; a plain release beats a pre-release of the same number. */
export function compare(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return 0;
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
  }
  if (left.pre === right.pre) return 0;
  if (!left.pre) return 1;
  if (!right.pre) return -1;
  return left.pre < right.pre ? -1 : 1;
}

export function platformKey(platform, arch) {
  if (platform === 'darwin') return arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64';
  if (platform === 'win32') return 'win32';
  return '';
}

export function downloadFor(manifest, platform, arch) {
  const key = platformKey(platform, arch);
  const downloads = manifest && manifest.downloads && typeof manifest.downloads === 'object'
    ? manifest.downloads
    : {};
  const url = key ? downloads[key] : '';
  return typeof url === 'string' && /^https:\/\//i.test(url) ? url : '';
}

/**
 * @returns {{available: boolean, version: string, notes: string, url: string, api: string}}
 */
export function decision({ current, manifest, platform, arch }) {
  const version = String((manifest && manifest.version) || '').trim();
  const url = downloadFor(manifest, platform, arch);
  return {
    available: Boolean(version) && compare(version, current) > 0,
    version,
    notes: String((manifest && manifest.notes) || '').slice(0, 2000),
    url,
    api: /^https:\/\//i.test(String((manifest && manifest.api) || '')) ? String(manifest.api) : '',
  };
}

export function dueForCheck(lastCheckedAt, now = Date.now(), hours = CHECK_HOURS) {
  const at = Date.parse(String(lastCheckedAt || ''));
  if (!Number.isFinite(at)) return true;
  return now - at > hours * 3600 * 1000;
}
