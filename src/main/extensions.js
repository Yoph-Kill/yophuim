/* Chrome extensions: the folder the store unpacks into, the session that runs
   them, and the list the toolbar draws.

   Two libraries do the work that Electron leaves out. electron-chrome-web-store
   turns the store's "Add to Chrome" button into a download and an unpack under
   <userData>/extensions; electron-chrome-extensions gives the session the
   chrome.* APIs, the tab list those extensions ask for, and the action popups.
   Neither is required for the app to start: a shell without the session APIs
   (the test fake, an Electron too old to have them) gets an empty list.

   What is ours: which extensions are pinned, in what order, and what the panel
   says about them. Pins live in extensions.json beside the account's other
   documents so that a cache clear does not lose them. */

import fs from 'node:fs';
import path from 'node:path';

export const EXTENSIONS_FOLDER = 'extensions';
export const PIN_FILE = 'extensions.json';
export const STORE_HOME = 'https://chromewebstore.google.com/';

/** A Chrome Web Store link, for an extension we know the id of. */
export const storePage = id => (id ? `https://chromewebstore.google.com/detail/${id}` : STORE_HOME);

/** The 32-character id out of a store link, or out of a bare id. Chrome's ids
    are 32 letters from a to p, which is what makes this check enough. */
export function extensionIdOf(input) {
  const text = String(input || '').trim();
  const bare = text.match(/(?:^|[/=])([a-p]{32})(?:$|[/?#&])/);
  if (bare) return bare[1];
  return /^[a-p]{32}$/.test(text) ? text : '';
}

/** The largest icon a manifest offers, as a path inside the extension. A
    manifest may give a map of sizes or one path, and an action icon stands in
    when there is no icon list. */
export function iconFile(manifest = {}) {
  const action = manifest.action || manifest.browser_action || {};
  const maps = [manifest.icons, action.default_icon];
  let best = '';
  let bestSize = 0;
  for (const map of maps) {
    if (!map) continue;
    if (typeof map === 'string') {
      if (!best) best = map;
      continue;
    }
    for (const [size, file] of Object.entries(map)) {
      const value = Number(size) || 0;
      if (!file || value <= bestSize) continue;
      best = String(file);
      bestSize = value;
    }
  }
  return best;
}

/** The library's icon route. It answers for an action, and only for an action:
    an extension with no button of its own is refused by it. */
export const crxIconOf = (id, size = 32) => (id ? `crx://extension-icon/${String(id)}/${size}/2` : '');

const ICON_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

/** The page an extension's Options button opens, if it has one. */
export function optionsOf(manifest = {}) {
  const page = manifest.options_page || (manifest.options_ui && manifest.options_ui.page);
  return page ? String(page) : '';
}

export function createExtensions({
  session,
  userData,
  onState,
  hooks = {},
  engine = null,
  store = null,
} = {}) {
  const folder = userData ? path.join(String(userData), EXTENSIONS_FOLDER) : '';
  const pinFile = userData ? path.join(String(userData), PIN_FILE) : '';
  let pins = readPins();
  let chrome = null;
  let started = false;
  let failed = '';

  function readPins() {
    try {
      const raw = JSON.parse(fs.readFileSync(pinFile, 'utf8'));
      return Array.isArray(raw && raw.pinned) ? raw.pinned.map(String) : [];
    } catch {
      return [];
    }
  }

  function writePins() {
    if (!pinFile) return;
    try {
      fs.mkdirSync(path.dirname(pinFile), { recursive: true });
      fs.writeFileSync(pinFile, JSON.stringify({ pinned: pins }, null, 2));
    } catch { /* a pin that cannot be saved still holds for this run */ }
  }

  /* Electron 34 moved the extension surfaces under session.extensions and kept
     the old names as aliases. Both are read, because the app supports both. */
  const bag = () => (session && session.extensions ? session.extensions : session) || null;

  const alive = contents => Boolean(contents) && (typeof contents.isDestroyed !== 'function' || !contents.isDestroyed());

  /* The engine is built on one session, and an incognito tab runs on another:
     an extension that could read the address of a private tab would defeat the
     mode, so those pages are never handed over. A shell that does not say
     which session a page belongs to is taken at its word. */
  const wanted = contents => alive(contents) && (!contents.session || contents.session === session);

  function allExtensions() {
    const from = bag();
    const read = from && (from.getAllExtensions || from.all);
    if (typeof read !== 'function') return [];
    try {
      const list = read.call(from);
      return Array.isArray(list) ? list.filter(Boolean) : [];
    } catch {
      return [];
    }
  }

  const byId = id => allExtensions().find(extension => String(extension.id || '') === String(id || '')) || null;

  /* A page of ours is not the extension, so the browser refuses to load
     chrome-extension:// from it; the icon travels inside the answer instead.
     The file is read again only when it changes, and a manifest that points
     outside its own folder is not a file this will open. */
  const iconCache = new Map();
  function iconData(extension, manifest) {
    const relative = iconFile(manifest);
    const root = path.resolve(String((extension && extension.path) || ''));
    if (!relative || !extension || !extension.path) return '';
    const file = path.resolve(root, String(relative).replace(/^\//, ''));
    if (file !== root && !file.startsWith(root + path.sep)) return '';
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size > 512 * 1024) return '';
      const seen = iconCache.get(file);
      if (seen && seen.at === stat.mtimeMs && seen.bytes === stat.size) return seen.url;
      const type = ICON_TYPES[path.extname(file).toLowerCase()] || 'image/png';
      const url = `data:${type};base64,${fs.readFileSync(file).toString('base64')}`;
      iconCache.set(file, { at: stat.mtimeMs, bytes: stat.size, url });
      return url;
    } catch {
      return '';
    }
  }

  function summary(extension) {
    const manifest = (extension && extension.manifest) || {};
    const id = String((extension && extension.id) || '');
    const action = manifest.action || manifest.browser_action || {};
    return {
      id,
      name: String((extension && extension.name) || manifest.name || id),
      description: String((extension && extension.description) || manifest.description || ''),
      version: String((extension && extension.version) || manifest.version || ''),
      icon: iconData(extension, manifest)
        || (manifest.action || manifest.browser_action || action.default_icon ? crxIconOf(id) : ''),
      options: optionsOf(manifest),
      pinned: pins.includes(id),
      /* An extension with no action is listed but has nothing to press. */
      action: Boolean(manifest.action || manifest.browser_action || action.default_popup || action.default_icon),
      homepage: String(manifest.homepage_url || ''),
      store: storePage(id),
    };
  }

  function list() {
    const rows = allExtensions().map(summary);
    const order = id => {
      const at = pins.indexOf(id);
      return at === -1 ? Number.MAX_SAFE_INTEGER : at;
    };
    rows.sort((a, b) => (order(a.id) - order(b.id)) || a.name.localeCompare(b.name));
    return rows;
  }

  const emit = () => { if (typeof onState === 'function') { try { onState(); } catch { /* a repaint must not break a load */ } } };

  function available() {
    return Boolean(session && (typeof session.loadExtension === 'function' || (session.extensions && typeof session.extensions.loadExtension === 'function')));
  }

  const notAvailable = () => ({ ok: false, message: 'This build of Yophuim cannot run extensions.' });

  /* ------------------------------------------------------------- the engine */

  async function start() {
    if (started) return Boolean(chrome);
    started = true;
    if (!available()) return false;
    try {
      const engineApi = engine || await import('electron-chrome-extensions');
      const storeApi = store || await import('electron-chrome-web-store');
      if (engineApi && typeof engineApi.ElectronChromeExtensions.handleCRXProtocol === 'function') {
        engineApi.ElectronChromeExtensions.handleCRXProtocol(session);
      }
      chrome = new engineApi.ElectronChromeExtensions({
        session,
        /* chrome.tabs.create, chrome.tabs.update and chrome.tabs.remove come
           through here; each one lands on the same tab code the toolbar uses. */
        createTab: async details => {
          const url = String((details && details.url) || 'yoph://newtab');
          const opened = typeof hooks.openTab === 'function' ? hooks.openTab(url) : null;
          if (!opened || !opened.contents) return null;
          return [opened.contents, opened.window || null];
        },
        /* Both of these also fire when a page is already going away: the engine
           drops a tab from its own list the moment the page's webContents is
           destroyed, which is the same click that closes the tab and the same
           teardown that quits the app. Closing a tab that is already closed
           drives the tab code from inside that teardown and the quit never
           finishes, so the shell hears only about pages still there. */
        selectTab: contents => {
          if (alive(contents) && typeof hooks.selectTab === 'function') hooks.selectTab(contents);
        },
        removeTab: contents => {
          if (alive(contents) && typeof hooks.closeTab === 'function') hooks.closeTab(contents);
        },
        /* A window of its own is a tab here: Yophuim is one window, and an
           extension that asks for a second gets its page in this one. */
        createWindow: async () => (typeof hooks.window === 'function' ? hooks.window() : null),
        requestPermissions: async () => true,
      });
      chrome.on('browser-action-popup-created', () => { /* the library owns the popup */ });
      /* The store's preload turns its Add to Chrome button into an install;
         loadExtensions brings back everything installed on a previous run.
         autoUpdate checks the store at start, on focus and every five hours,
         then swaps the unpacked folder and reloads the extension in place. */
      if (storeApi && typeof storeApi.installChromeWebStore === 'function') {
        await storeApi.installChromeWebStore({
          session,
          extensionsPath: folder,
          autoUpdate: true,
          beforeInstall: async () => ({ action: 'allow' }),
        });
      }
      const ext = bag();
      if (ext && typeof ext.on === 'function') {
        ext.on('extension-loaded', emit);
        ext.on('extension-unloaded', emit);
      }
      return true;
    } catch (error) {
      failed = String((error && error.message) || error || '');
      chrome = null;
      return false;
    }
  }

  const problem = () => failed;

  /* ------------------------------------------------------------- the tabs */

  /* The library keeps its own list of tabs, because chrome.tabs has to answer
     with the same ids the toolbar shows. Each of these is one call, and a
     shell without the library hears none of them. */
  const tabOpened = contents => {
    if (!chrome || !wanted(contents)) return;
    try { chrome.addTab(contents, typeof hooks.window === 'function' ? hooks.window() : null); } catch { /* a tab the library cannot see */ }
  };
  const tabSelected = contents => {
    if (!chrome || !wanted(contents)) return;
    try { chrome.selectTab(contents); } catch { /* ditto */ }
  };
  const tabRemoved = contents => {
    if (!chrome || !contents) return;
    try { chrome.removeTab(contents); } catch { /* ditto */ }
  };

  /* ------------------------------------------------------------ the pins */

  function pin(id, pinned = true) {
    const key = String(id || '');
    if (!key || !byId(key)) return { ok: false, message: 'That extension is not installed.' };
    const at = pins.indexOf(key);
    if (pinned && at === -1) pins = [...pins, key];
    if (!pinned && at !== -1) pins = pins.filter(entry => entry !== key);
    writePins();
    emit();
    return { ok: true, pinned: pins.includes(key) };
  }

  /* -------------------------------------------------------- install/remove */

  async function install(input) {
    if (!available()) return notAvailable();
    const id = extensionIdOf(input);
    if (!id) return { ok: false, message: 'That is not a Chrome Web Store link or extension id.' };
    const storeApi = store || await import('electron-chrome-web-store');
    try {
      const extension = await storeApi.installExtension(id, { session, extensionsPath: folder });
      emit();
      return { ok: true, extension: extension ? summary(extension) : { id, name: id }, id };
    } catch (error) {
      return { ok: false, message: String((error && error.message) || 'That extension could not be installed.') };
    }
  }

  async function remove(id) {
    if (!available()) return notAvailable();
    const key = String(id || '');
    const extension = byId(key);
    if (!extension) return { ok: false, message: 'That extension is not installed.' };
    try {
      const storeApi = store || await import('electron-chrome-web-store');
      if (storeApi && typeof storeApi.uninstallExtension === 'function') {
        await storeApi.uninstallExtension(key, { session, extensionsPath: folder });
      } else if (typeof session.removeExtension === 'function') {
        session.removeExtension(key);
      } else if (bag() && typeof bag().removeExtension === 'function') {
        bag().removeExtension(key);
      }
    } catch (error) {
      return { ok: false, message: String((error && error.message) || 'That extension could not be removed.') };
    }
    try { fs.rmSync(path.join(folder, key), { recursive: true, force: true }); } catch { /* already gone */ }
    pins = pins.filter(entry => entry !== key);
    writePins();
    emit();
    return { ok: true };
  }

  /** The Options button: the extension's own page, in a tab. */
  function options(id) {
    const extension = byId(id);
    if (!extension) return { ok: false, message: 'That extension is not installed.' };
    const page = optionsOf(extension.manifest || {});
    if (!page) return { ok: false, message: 'That extension has no settings page.' };
    const url = `chrome-extension://${extension.id}/${String(page).replace(/^\//, '')}`;
    if (typeof hooks.openTab === 'function') hooks.openTab(url);
    return { ok: true, url };
  }

  return {
    available,
    start,
    problem,
    list,
    pin,
    install,
    remove,
    options,
    tabOpened,
    tabSelected,
    tabRemoved,
    folder,
    storeHome: STORE_HOME,
  };
}
