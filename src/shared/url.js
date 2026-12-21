/* What the omnibox is given and what it decides to do with it.
   Pure: no DOM, no Electron, so the tests can pin every rule. */

export const SEARCH_ENGINES = {
  yoph: { name: 'Yoph Search', url: 'https://yoph-kill.github.io/yoph-search/?q=' },
  ddg: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
  google: { name: 'Google', url: 'https://www.google.com/search?q=' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=' },
};

export const DEFAULT_ENGINE = 'yoph';

/** A bare http(s) origin, or '' when the value is anything else. Paths and
    query strings are refused rather than silently dropped: a credential is
    for the site, not for one page on it. */
export function normaliseOrigin(value) {
  const text = String(value || '').trim();
  if (!text || text.length > 300) return '';
  let url;
  try { url = new URL(text); } catch { return ''; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
  if (url.username || url.password) return '';
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash) return '';
  return url.origin;
}

/** The origin of any http(s) URL, including one with a path. */
export function originOf(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : '';
  } catch {
    return '';
  }
}

/** Accounts are made and signed in to on the site, not inside the browser:
    its page is the only place that can ask for a code or a passkey, and the
    session it leaves behind is the one this browser picks up. */
export const SIGNIN_URL = 'https://yoph-kill.github.io/yoph-tools/signin.html';

export const PAGES = {
  newtab: 'yoph://newtab',
  settings: 'yoph://settings',
  history: 'yoph://history',
  bookmarks: 'yoph://bookmarks',
  cookies: 'yoph://cookies',
  passwords: 'yoph://passwords',
  permissions: 'yoph://permissions',
};

const PAGE_NAMES = new Set(Object.values(PAGES).map(url => url.slice('yoph://'.length)));

const KNOWN_SCHEMES = new Set(['http', 'https', 'file', 'yoph', 'about']);

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/.*)?$/;
const HOSTNAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d+)?(\/.*)?$/i;
const LOCALHOST = /^localhost(:\d+)?(\/.*)?$/i;

export function searchUrl(query, engine = DEFAULT_ENGINE) {
  const base = (SEARCH_ENGINES[engine] || SEARCH_ENGINES[DEFAULT_ENGINE]).url;
  return base + encodeURIComponent(query);
}

export function looksLikeHost(text) {
  const value = String(text || '').trim();
  if (!value || /\s/.test(value)) return false;
  if (LOCALHOST.test(value) || IPV4.test(value)) return true;
  if (!HOSTNAME.test(value)) return false;
  /* "read.me" is a host, "hello.world" is a search: a bare word pair only
     counts when the last label is a real-looking top level domain. */
  const host = value.split('/')[0].split(':')[0].toLowerCase();
  const tld = host.slice(host.lastIndexOf('.') + 1);
  return tld.length >= 2 && !/^\d+$/.test(tld);
}

export function isLoopback(text) {
  const value = String(text || '').trim();
  return LOCALHOST.test(value) || IPV4.test(value);
}

/**
 * @param {string} input what the person typed or pasted
 * @param {{engine?: string, defaultScheme?: 'https'|'http'}} options
 * @returns {{kind: 'empty'|'url'|'search', url: string, query?: string}}
 */
export function toUrl(input, options = {}) {
  const text = String(input ?? '').trim();
  if (!text) return { kind: 'empty', url: PAGES.newtab };

  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(text);
  if (schemeMatch && KNOWN_SCHEMES.has(schemeMatch[1].toLowerCase())) {
    return { kind: 'url', url: text };
  }

  /* localhost:3000 reads as the scheme "localhost" to a naive parser, so the
     host test has to come before the unknown-scheme fallback. */
  if (looksLikeHost(text)) {
    const scheme = isLoopback(text) ? 'http' : (options.defaultScheme || 'https');
    return { kind: 'url', url: `${scheme}://${text}` };
  }

  return { kind: 'search', url: searchUrl(text, options.engine), query: text };
}

export function isInternal(url) {
  return String(url || '').startsWith('yoph://');
}

export function internalName(url) {
  if (!isInternal(url)) return '';
  const name = String(url).slice('yoph://'.length).split(/[/?#]/)[0].toLowerCase();
  return PAGE_NAMES.has(name) ? name : '';
}

/** Anything the browser itself may navigate a tab to. */
export function isNavigable(url) {
  try {
    const parsed = new URL(String(url));
    return KNOWN_SCHEMES.has(parsed.protocol.slice(0, -1));
  } catch {
    return false;
  }
}

export function hostOf(url) {
  try {
    const parsed = new URL(String(url));
    if (parsed.protocol === 'yoph:') return 'yoph';
    if (parsed.protocol === 'file:') return 'file';
    return parsed.host || parsed.protocol.slice(0, -1);
  } catch {
    return '';
  }
}

/** What the address bar shows once the page is loaded. */
export function displayUrl(url) {
  const text = String(url || '');
  if (isInternal(text)) return internalName(text) === 'newtab' ? '' : text;
  try {
    const parsed = new URL(text);
    if (parsed.protocol === 'file:') return decodeURIComponent(parsed.pathname).split('/').pop() || 'file';
    const host = parsed.host.replace(/^www\./i, '');
    const path = parsed.pathname === '/' ? '' : parsed.pathname;
    const query = parsed.search && parsed.search !== '?' ? parsed.search : '';
    return (host + path + query).replace(/\/$/, '');
  } catch {
    return text;
  }
}

/** The site shown in the tab tooltip and in the AI sidebar. */
export function siteName(url) {
  const host = hostOf(url);
  if (!host) return '';
  if (host === 'yoph') return 'Yophuim';
  return host.replace(/^www\./i, '');
}
