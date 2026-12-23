/* Chrome extensions: the folder the store unpacks into, the session that runs
   them, and the list the toolbar draws.

   Two libraries do the work that Electron leaves out. electron-chrome-web-store
   turns the store's "Add to Chrome" button into a download and an unpack under
   <userData>/extensions; electron-chrome-extensions gives the session the
   chrome.* APIs, the tab list those extensions ask for, and the action popups.
   Neither is required for the app to start: a shell without the session APIs
   (the test fake, an Electron too old to have them) gets an empty list.

   What is ours: which extensions are pinned, in what order, which are switched
   off, and what the panel says about them. All three live in extensions.json
   beside the account's other documents so that a cache clear does not lose
   them, and the list travels to the account as installed/off/removed rows. */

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
  let state = readState();
  let chrome = null;
  let started = false;
  let failed = '';
  /* True while the account's list is being applied here: the list is about to
     be sent back, so there is nothing new to tell the account about. */
  let applying = false;

  const nowIso = () => new Date().toISOString();

  /* The same small file keeps three things that belong to this shell rather
     than to an extension: which rows are pinned, which ones are switched off,
     and when each one last changed. `removed` is the tombstone that has to
     reach the other machines, so a delete is a record and not a silence. */
  function readState() {
    try {
      const raw = JSON.parse(fs.readFileSync(pinFile, 'utf8')) || {};
      return {
        pinned: Array.isArray(raw.pinned) ? raw.pinned.map(String) : [],
        disabled: Array.isArray(raw.disabled) ? raw.disabled.map(String) : [],
        removed: raw.removed && typeof raw.removed === 'object' ? { ...raw.removed } : {},
        times: raw.times && typeof raw.times === 'object' ? { ...raw.times } : {},
      };
    } catch {
      return { pinned: [], disabled: [], removed: {}, times: {} };
    }
  }

  function writeState() {
    if (!pinFile) return;
    try {
      fs.mkdirSync(path.dirname(pinFile), { recursive: true });
      fs.writeFileSync(pinFile, JSON.stringify(state, null, 2));
    } catch { /* a switch that cannot be saved still holds for this run */ }
  }

  const stamp = id => {
    if (id) state.times[id] = nowIso();
  };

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
      pinned: state.pinned.includes(id),
      /* An extension with no action is listed but has nothing to press. */
      action: Boolean(manifest.action || manifest.browser_action || action.default_popup || action.default_icon),
      homepage: String(manifest.homepage_url || ''),
      store: storePage(id),
    };
  }

  /* An extension that is switched off is not loaded, so the session does not
     know it; its folder does. The row is read from the manifest it keeps there
     so the list can offer to switch it back on. */
  function versionDirs(id) {
    if (!folder) return [];
    const root = path.join(folder, String(id || ''));
    try {
      return fs.readdirSync(root, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => path.join(root, entry.name))
        .sort((a, b) => path.basename(b).localeCompare(path.basename(a), undefined, { numeric: true }));
    } catch {
      return [];
    }
  }

  function installedIds() {
    if (!folder) return [];
    try {
      return fs.readdirSync(folder, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name);
    } catch {
      return [];
    }
  }

  function folderSummary(id) {
    for (const dir of versionDirs(id)) {
      try {
        const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
        return summary({ id, name: manifest.name, version: manifest.version, manifest, path: dir });
      } catch { /* a half-written folder is not an extension */ }
    }
    return null;
  }

  function list() {
    const loaded = allExtensions();
    const rows = loaded.map(summary);
    /* Which folders the session already holds is answered by the path it
       reports, not by the folder's name: the two agree for anything the store
       installed, and the path is right either way. */
    const held = loaded.map(extension => path.resolve(String(extension.path || '')));
    const inside = root => held.some(dir => dir === root || dir.startsWith(root + path.sep));
    for (const id of installedIds()) {
      if (state.removed[id]) continue;
      if (inside(path.join(folder, id))) continue;
      const row = folderSummary(id);
      if (row) rows.push(row);
    }
    const here = new Set(loaded.map(extension => String(extension.id)));
    for (const row of rows) row.enabled = here.has(row.id);
    const order = id => {
      const at = state.pinned.indexOf(id);
      return at === -1 ? Number.MAX_SAFE_INTEGER : at;
    };
    rows.sort((a, b) => (order(a.id) - order(b.id)) || a.name.localeCompare(b.name));
    return rows;
  }

  const emit = () => {
    if (typeof onState !== 'function') return;
    try { onState({ applying }); } catch { /* a repaint must not break a load */ }
  };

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
      /* The store library loads every folder it finds, including the ones that
         were switched off; they come back only when they are switched on. */
      if (ext && typeof ext.removeExtension === 'function') {
        for (const id of state.disabled) {
          if (!byId(id)) continue;
          try { await ext.removeExtension(id); } catch { /* already off */ }
        }
      }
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
    const at = state.pinned.indexOf(key);
    if (pinned && at === -1) state.pinned = [...state.pinned, key];
    if (!pinned && at !== -1) state.pinned = state.pinned.filter(entry => entry !== key);
    writeState();
    emit();
    return { ok: true, pinned: state.pinned.includes(key) };
  }

  /* -------------------------------------------------------- install/remove */

  async function install(input) {
    if (!available()) return notAvailable();
    const id = extensionIdOf(input);
    if (!id) return { ok: false, message: 'That is not a Chrome Web Store link or extension id.' };
    const storeApi = store || await import('electron-chrome-web-store');
    try {
      const extension = await storeApi.installExtension(id, { session, extensionsPath: folder });
      delete state.removed[id];
      state.disabled = state.disabled.filter(entry => entry !== id);
      stamp(id);
      writeState();
      emit();
      return { ok: true, extension: extension ? summary(extension) : { id, name: id }, id };
    } catch (error) {
      return { ok: false, message: String((error && error.message) || 'That extension could not be installed.') };
    }
  }

  /* The folder an extension lives in. The store names it after the id, so the
     two agree for anything it installed; the path the session reports wins
     when they do not, so a remove never leaves an orphan behind. */
  function folderOf(id) {
    const extension = byId(id);
    const fromPath = extension && extension.path ? path.basename(path.dirname(String(extension.path))) : '';
    return fromPath || String(id || '');
  }

  const dropFolder = key => {
    try { fs.rmSync(path.join(folder, folderOf(key)), { recursive: true, force: true }); } catch { /* already gone */ }
  };

  /* Take one extension off this machine: unload it if it is loaded, then the
     folder. No tombstone here — the caller decides whether it is a delete the
     account should hear about or one that arrived from the account. */
  async function dropLocal(key) {
    if (!byId(key)) {
      dropFolder(key);
      return;
    }
    try {
      const storeApi = store || await import('electron-chrome-web-store');
      if (storeApi && typeof storeApi.uninstallExtension === 'function') {
        await storeApi.uninstallExtension(key, { session, extensionsPath: folder });
      } else if (bag() && typeof bag().removeExtension === 'function') {
        await bag().removeExtension(key);
      } else if (typeof session.removeExtension === 'function') {
        session.removeExtension(key);
      }
    } catch { /* the folder and the unload below still have to happen */ }
    dropFolder(key);
  }

  async function remove(id) {
    if (!available()) return notAvailable();
    const key = String(id || '');
    if (!byId(key) && !versionDirs(key).length) return { ok: false, message: 'That extension is not installed.' };
    try {
      await dropLocal(key);
    } catch (error) {
      return { ok: false, message: String((error && error.message) || 'That extension could not be removed.') };
    }
    state.pinned = state.pinned.filter(entry => entry !== key);
    state.disabled = state.disabled.filter(entry => entry !== key);
    /* A delete is a record, not a silence: the row travels as a tombstone and
       the other machines take the extension away when they read it. */
    state.removed[key] = nowIso();
    state.times[key] = state.removed[key];
    writeState();
    emit();
    return { ok: true };
  }

  /* ------------------------------------------------------------- the switch */

  /* Electron has one switch, not two: an extension is either loaded into the
     session or it is not, and its folder stays either way. Switched off means
     not loaded, so it holds no background page, no listener and no toolbar
     button until it is switched back on. */
  async function switchEnabled(id, enabled) {
    const key = String(id || '');
    const loaded = Boolean(byId(key));
    const off = state.disabled.includes(key);
    /* Already where the caller wants it: a no-op must not stamp the row, or
       the account would be told about a change that never happened. */
    if (enabled === loaded && enabled !== off) return { ok: true, enabled: Boolean(enabled) };
    const ext = bag();
    if (enabled && !loaded) {
      const dir = versionDirs(key)[0];
      if (!dir) return { ok: false, message: 'That extension is not installed.' };
      if (!ext || typeof ext.loadExtension !== 'function') return notAvailable();
      try {
        await ext.loadExtension(dir);
      } catch (error) {
        return { ok: false, message: String((error && error.message) || 'That extension could not be turned on.') };
      }
    }
    if (!enabled && loaded) {
      try {
        if (ext && typeof ext.removeExtension === 'function') await ext.removeExtension(key);
      } catch (error) {
        return { ok: false, message: String((error && error.message) || 'That extension could not be turned off.') };
      }
    }
    const rest = state.disabled.filter(entry => entry !== key);
    state.disabled = enabled ? rest : [...rest, key];
    stamp(key);
    writeState();
    return { ok: true, enabled: Boolean(enabled) };
  }

  async function setEnabled(id, enabled = true) {
    if (!available()) return notAvailable();
    const key = String(id || '');
    if (!byId(key) && !versionDirs(key).length) return { ok: false, message: 'That extension is not installed.' };
    const answer = await switchEnabled(key, Boolean(enabled));
    if (answer.ok) emit();
    return answer;
  }

  /* ------------------------------------------------------------ the account */

  /* What the account holds: one row per extension this machine has, and a
     tombstone for every one removed here, so the removal reaches the others. */
  function syncDoc() {
    const items = list().map(row => ({
      id: row.id,
      enabled: Boolean(row.enabled),
      updatedAt: state.times[row.id] || '',
    }));
    for (const [id, at] of Object.entries(state.removed)) {
      if (items.some(item => item.id === id)) continue;
      items.push({ id, deleted: true, deletedAt: at, updatedAt: at });
    }
    return { items };
  }

  /* The account's list, applied here: what it has arrives, what it dropped
     goes, and each switch follows it. A download can fail on a machine with no
     network, so the rest of the list is applied either way. */
  async function applyRemote(items) {
    if (!available()) return { ok: false, changed: false };
    const before = JSON.stringify(syncDoc());
    applying = true;
    try {
      for (const row of Array.isArray(items) ? items : []) {
        const id = String((row && row.id) || '');
        if (!id) continue;
        if (row.deleted) {
          if (byId(id) || versionDirs(id).length) await dropLocal(id);
          state.pinned = state.pinned.filter(entry => entry !== id);
          state.disabled = state.disabled.filter(entry => entry !== id);
          state.removed[id] = String(row.deletedAt || row.updatedAt || nowIso());
          state.times[id] = String(row.updatedAt || state.removed[id]);
          continue;
        }
        delete state.removed[id];
        if (!byId(id) && !versionDirs(id).length) {
          const answer = await install(id);
          if (!answer.ok) {
            /* A download that failed is not a change, so the row keeps the
               stamp it had and the account is not told anything new. */
            if (row.updatedAt) state.times[id] = String(row.updatedAt);
            continue;
          }
        }
        await switchEnabled(id, row.enabled !== false);
        if (row.updatedAt) state.times[id] = String(row.updatedAt);
      }
      writeState();
      return { ok: true, changed: before !== JSON.stringify(syncDoc()) };
    } finally {
      applying = false;
      emit();
    }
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
    setEnabled,
    syncDoc,
    applyRemote,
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
