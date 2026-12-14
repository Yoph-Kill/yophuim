import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..', '..');
export const RENDERER = path.join(ROOT, 'src', 'renderer');
export const PRELOAD_CHROME = path.join(ROOT, 'src', 'preload', 'chrome.cjs');
export const PRELOAD_PAGE = path.join(ROOT, 'src', 'preload', 'page.cjs');

export const PAGES = {
  newtab: path.join(RENDERER, 'pages', 'newtab.html'),
  settings: path.join(RENDERER, 'pages', 'settings.html'),
  history: path.join(RENDERER, 'pages', 'history.html'),
  bookmarks: path.join(RENDERER, 'pages', 'bookmarks.html'),
  cookies: path.join(RENDERER, 'pages', 'cookies.html'),
  passwords: path.join(RENDERER, 'pages', 'passwords.html'),
  permissions: path.join(RENDERER, 'pages', 'permissions.html'),
};

export function fileUrl(file) {
  const normalised = file.split(path.sep).join('/');
  return 'file://' + (normalised.startsWith('/') ? '' : '/') + normalised;
}

export function localPaths(userData) {
  return {
    window: path.join(userData, 'window.json'),
    session: path.join(userData, 'session.json'),
    secret: path.join(userData, 'account.json'),
    vault: path.join(userData, 'vault.json'),
    permissions: path.join(userData, 'permissions.json'),
    downloads: path.join(userData, 'downloads.json'),
    cache: path.join(userData, 'cache'),
  };
}
