/* One session for the browser and the suite.

   The website keeps its token in localStorage and mirrors it into a cookie on
   its own origin, so any page there can read it. Yophuim reads the same
   cookie: a sign-in made on the site is the sign-in this browser uses, and a
   sign-out there is a sign-out here. The rules live without Electron so the
   tests can hold them. */

export const SESSION_COOKIE = 'yoph.token';
export const SITE_HOST = 'yoph-kill.github.io';

/** A cookie belongs to the site when its domain is the site or a subdomain of
    it. `notyoph-kill.github.io` is not a subdomain, so the dot is required. */
export function onSite(domain) {
  const host = String(domain || '').trim().replace(/^\./, '').toLowerCase();
  return host === SITE_HOST || host.endsWith('.' + SITE_HOST);
}

/** The token the site is holding, from Electron's cookie records. Empty when
    there is none, or when every match belongs to someone else's host. */
export function tokenFromCookies(cookies) {
  for (const cookie of Array.isArray(cookies) ? cookies : []) {
    if (String((cookie && cookie.name) || '') !== SESSION_COOKIE) continue;
    if (!onSite(cookie.domain)) continue;
    const raw = String(cookie.value || '');
    let value = raw;
    try { value = decodeURIComponent(raw); } catch { /* a raw token is fine */ }
    return value.trim();
  }
  return '';
}

/** What the browser should do when the site's cookie has moved: adopt a token
    it does not have, leave when the cookie is gone, or nothing at all. */
export function sessionChange({ cookieToken = '', currentToken = '', signedIn = false } = {}) {
  const next = String(cookieToken || '').trim();
  const current = String(currentToken || '').trim();
  if (!next) return { action: signedIn ? 'leave' : 'none' };
  if (next === current) return { action: 'none' };
  return { action: 'adopt', token: next };
}
