/* The application. Everything that needs Electron is here; everything that
   can be decided without it lives in src/shared, so the tests can hold it. */

import path from 'node:path';
import { RENDERER, PRELOAD_CHROME, PRELOAD_PAGE, localPaths } from './paths.js';
import { createSecretStore, readJson, writeJson } from './store.js';
import { createAccount } from './account.js';
import { createSync } from './sync.js';
import { createTabs } from './tabs.js';
import { createAI } from './ai.js';
import { createUpdater } from './update.js';
import { registerActions, STATE, EVENT } from './ipc.js';
import * as bookmarkModel from '../shared/bookmarks.js';
import * as historyModel from '../shared/history.js';
import { toUrl, PAGES as URL_PAGES } from '../shared/url.js';

export const CHROME_TOP = 80;
export const BOOKMARKS_BAR = 30;
export const SIDEBAR_WIDTH = 360;

const nowMs = () => (globalThis.performance && globalThis.performance.now
  ? globalThis.performance.now()
  : Date.now());

export async function start(electron, options = {}) {
  const startedAt = options.startedAt ?? nowMs();
  const { app, ipcMain, safeStorage, shell, Menu, session } = electron;
  const Window = electron.BaseWindow || electron.BrowserWindow;

  app.setName('Yophuim');
  if (process.platform === 'win32' && app.setAppUserModelId) app.setAppUserModelId('com.yoph.uim');

  const userData = options.userData || app.getPath('userData');
  const paths = localPaths(userData);

  const secret = createSecretStore({ file: paths.secret, safeStorage });
  const account = createAccount({
    store: secret,
    fetchImpl: options.fetch,
    endpoint: options.endpoint,
  });
  const sync = createSync({
    account,
    dir: path.join(paths.cache, 'data'),
    now: options.now,
    debounceMs: options.debounceMs ?? 1500,
  });

  const updater = createUpdater({
    dir: userData,
    current: app.getVersion(),
    fetchImpl: options.fetch,
    shell,
    manifestUrl: options.manifestUrl,
    platform: options.platform,
    arch: options.arch,
  });

  let snapshot = sync.load();
  let settings = snapshot.settings;
  let bookmarksStore = snapshot.bookmarks;
  let historyList = snapshot.history;
  let sidebarOpen = Boolean(settings.sidebar);
  let tabsState = { tabs: [], activeId: null };
  let chromeView = null;
  let bootMs = 0;
  let closing = false;
  const lastRecorded = new Map();
  const downloads = [];
  let downloadSeq = 0;

  const saved = readJson(paths.window, null) || {};
  const win = new Window({
    width: saved.width || 1280,
    height: saved.height || 840,
    ...(Number.isFinite(saved.x) && Number.isFinite(saved.y) ? { x: saved.x, y: saved.y } : {}),
    minWidth: 560,
    minHeight: 420,
    show: false,
    backgroundColor: '#f1f3f4',
    title: 'Yophuim',
    ...(process.platform === 'darwin'
      ? { frame: true, titleBarStyle: 'hiddenInset' }
      : { frame: false }),
    webPreferences: { sandbox: true, contextIsolation: true },
  });

  const chromeHeight = () => CHROME_TOP + (settings.bookmarksBar ? BOOKMARKS_BAR : 0);

  function layout() {
    if (!chromeView || win.isDestroyed()) return;
    const [width, height] = win.getContentSize();
    chromeView.setBounds({ x: 0, y: 0, width, height });
    const side = sidebarOpen ? SIDEBAR_WIDTH : 0;
    tabs.setBounds({
      x: 0,
      y: chromeHeight(),
      width: Math.max(0, width - side),
      height: Math.max(0, height - chromeHeight()),
    });
  }

  const send = (channel, payload) => {
    if (chromeView && !chromeView.webContents.isDestroyed()) chromeView.webContents.send(channel, payload);
  };

  function broadcast() {
    const activeTab = tabsState.tabs.find(tab => tab.id === tabsState.activeId) || null;
    send(STATE, {
      tabs: tabsState.tabs,
      activeId: tabsState.activeId,
      layout: {
        chromeTop: chromeHeight(),
        sidebar: sidebarOpen,
        sidebarWidth: SIDEBAR_WIDTH,
      },
      account: account.state(),
      sync: sync.state(),
      settings,
      bookmarks: bookmarkModel.itemsIn(bookmarksStore, bookmarkModel.ROOT).slice(0, 40),
      bookmarked: Boolean(activeTab && bookmarkModel.itemsIn(bookmarksStore).some(item => item.url === activeTab.url)),
      bootMs,
      version: app.getVersion(),
      update: updater.state(),
      downloads: downloads.slice(0, 4),
    });
  }

  const tabs = createTabs({
    electron,
    preloadPage: PRELOAD_PAGE,
    onState: next => {
      tabsState = next;
      recordHistory(next);
      broadcast();
    },
    onInput: (event, input) => shortcut(event, input),
    onOpenExternal: url => {
      if (/^https?:/i.test(url)) tabs.open(url);
    },
  });

  function recordHistory(state) {
    for (const tab of state.tabs) {
      if (!tab.url || tab.loading) continue;
      if (!/^https?:/i.test(tab.url)) continue;
      if (lastRecorded.get(tab.id) === tab.url) continue;
      lastRecorded.set(tab.id, tab.url);
      historyList = historyModel.record(historyList, { url: tab.url, title: tab.title });
      sync.setHistory(historyList);
    }
  }

  function shortcut(event, input) {
    if (!input || input.type !== 'keyDown') return;
    const key = String(input.key || '').toLowerCase();
    const mod = process.platform === 'darwin' ? input.meta : input.control;

    if (key === 'f5' || (mod && key === 'r')) {
      event.preventDefault();
      tabs.act(tabsState.activeId, input.shift ? 'hard' : 'reload');
      return;
    }
    if (!mod) {
      if (key === 'escape' && sidebarOpen) {
        setSidebar(false);
        event.preventDefault();
      }
      return;
    }
    const map = {
      t: () => tabs.open(URL_PAGES.newtab),
      w: () => tabs.close(tabsState.activeId),
      n: () => tabs.open(URL_PAGES.newtab),
      d: () => toggleBookmark(activeTab() && activeTab().url, activeTab() && activeTab().title),
      h: () => tabs.open(URL_PAGES.history),
      j: () => tabs.open('yoph://history'),
      l: () => send(EVENT, { type: 'focus-omnibox' }),
      r: () => tabs.act(tabsState.activeId, 'reload'),
      tab: () => tabs.step(input.shift ? -1 : 1),
      pageup: () => tabs.step(-1),
      pagedown: () => tabs.step(1),
    };
    if (input.shift && key === 'a') {
      event.preventDefault();
      setSidebar(!sidebarOpen, true);
      return;
    }
    if (input.shift && key === 'i' && !app.isPackaged) {
      event.preventDefault();
      const view = tabs.activeView();
      if (view) view.webContents.openDevTools({ mode: 'detach' });
      return;
    }
    if (/^[1-9]$/.test(key) && !input.shift) {
      event.preventDefault();
      tabs.byNumber(Number(key));
      return;
    }
    const run = map[key];
    if (run) {
      event.preventDefault();
      run();
    }
  }

  const activeTab = () => tabsState.tabs.find(tab => tab.id === tabsState.activeId) || null;

  function setSidebar(open, focus) {
    sidebarOpen = Boolean(open);
    settings = { ...settings, sidebar: sidebarOpen };
    sync.setSettings({ sidebar: sidebarOpen });
    layout();
    broadcast();
    if (focus) send(EVENT, { type: 'focus-ai' });
  }

  function toggleBookmark(url, title) {
    const clean = String(url || '');
    if (!clean || !/^https?:/i.test(clean)) return { ok: false, message: 'This page cannot be bookmarked.' };
    const existing = bookmarksStore.items.find(item => item.url === clean);
    if (existing) {
      bookmarksStore = bookmarkModel.remove(bookmarksStore, existing.id);
      sync.setBookmarks(bookmarksStore);
      broadcast();
      return { ok: true, added: false };
    }
    const result = bookmarkModel.add(bookmarksStore, { url: clean, title });
    bookmarksStore = result.store;
    sync.setBookmarks(bookmarksStore);
    broadcast();
    return { ok: true, added: true };
  }

  function addBookmark(payload) {
    const result = bookmarkModel.add(bookmarksStore, {
      url: payload.url,
      title: payload.title,
      folder: payload.folder || bookmarkModel.ROOT,
    });
    bookmarksStore = result.store;
    sync.setBookmarks(bookmarksStore);
    broadcast();
    return { ok: true, added: result.added, item: result.item };
  }

  function removeBookmark(id) {
    bookmarksStore = bookmarkModel.remove(bookmarksStore, id);
    sync.setBookmarks(bookmarksStore);
    broadcast();
    return { ok: true };
  }

  function setSettings(patch) {
    settings = { ...settings, ...patch };
    sync.setSettings(patch);
    layout();
    broadcast();
    return { ok: true, settings };
  }

  const ai = createAI({
    account,
    tabs: { describe: () => tabs.describe() },
    userName: () => {
      const user = account.state().user;
      return user ? user.displayName || user.username : '';
    },
  });

  async function signIn(username, password) {
    const result = await account.signIn(username, password);
    if (!result.ok) return result;
    await sync.pull({ quiet: true });
    refreshFromSync();
    broadcast();
    return { ok: true, user: result.user };
  }

  async function signUp(username, password, displayName) {
    const result = await account.register(username, password, displayName);
    if (!result.ok) return result;
    await sync.push();
    refreshFromSync();
    broadcast();
    return { ok: true, user: result.user };
  }

  async function signOut() {
    await account.signOut();
    ai.reset();
    broadcast();
    return { ok: true };
  }

  function refreshFromSync() {
    const next = sync.snapshot();
    bookmarksStore = next.bookmarks;
    historyList = next.history;
    settings = next.settings;
  }

  function showDownload(id) {
    const row = downloads.find(item => item.id === id);
    if (!row || !row.path) return { ok: false, message: 'That download is not ready.' };
    shell.showItemInFolder(row.path);
    return { ok: true };
  }

  const actions = {
    info: () => ({
      version: app.getVersion(),
      electron: process.versions.electron || '',
      chrome: process.versions.chrome || '',
      node: process.versions.node,
      platform: process.platform,
      bootMs,
      secretMode: secret.mode(),
    }),
    resolve: text => toUrl(text, { engine: settings.engine }),
    suggest: text => historyModel.suggest(historyList, bookmarksStore.items, text),
    setSidebar,
    toggleBookmark,
    addBookmark,
    removeBookmark,
    history: query => {
      const needle = String(query || '').trim().toLowerCase();
      if (!needle) return historyList.slice(0, 300);
      return historyList.filter(row =>
        row.url.toLowerCase().includes(needle) || String(row.title || '').toLowerCase().includes(needle)).slice(0, 300);
    },
    removeHistory: url => {
      historyList = historyModel.remove(historyList, url);
      sync.setHistory(historyList);
      broadcast();
      return { ok: true };
    },
    clearHistory: () => {
      historyList = historyModel.clear();
      sync.setHistory(historyList);
      broadcast();
      return { ok: true };
    },
    signIn,
    signUp,
    signOut,
    setSettings,
    pageData: () => ({
      topSites: historyModel.topSites(historyList, 8),
      bookmarks: bookmarksStore,
      recent: historyList.slice(0, 12),
      settings,
      account: account.state(),
      tabs: tabs.describe(),
      update: updater.state(),
      version: app.getVersion(),
    }),
    showDownload,
    checkForUpdate: force => updater.check({ force }),
    openUpdate: () => updater.open(),
  };

  /* ------------------------------------------------------------- chrome view */
  chromeView = new electron.WebContentsView({
    webPreferences: {
      preload: PRELOAD_CHROME,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  win.contentView.addChildView(chromeView);
  chromeView.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  chromeView.webContents.on('before-input-event', shortcut);
  chromeView.webContents.loadFile(path.join(RENDERER, 'index.html'));

  const firstPaint = new Promise(resolve => {
    chromeView.webContents.once('did-finish-load', resolve);
  });

  tabs.attachTo(win);

  registerActions({ electron, ipcMain, context: { tabs, account, sync, ai, window: win, shell, actions } });

  /* -------------------------------------------------------------- restore */
  const last = readJson(paths.session, null) || {};
  const restore = Boolean(settings.restoreSession) && Array.isArray(last.tabs) && last.tabs.length > 0;
  const urls = restore ? last.tabs.filter(url => typeof url === 'string' && url) : [URL_PAGES.newtab];
  const activeIndex = restore ? Math.min(Math.max(0, Number(last.activeIndex) || 0), urls.length - 1) : 0;
  urls.forEach((url, index) => tabs.open(url, { index, background: index !== activeIndex }));

  layout();
  win.on('resize', layout);
  win.on('maximize', layout);
  win.on('unmaximize', layout);
  win.on('enter-full-screen', layout);
  win.on('leave-full-screen', layout);

  win.on('close', () => {
    closing = true;
    try {
      writeJson(paths.session, {
        tabs: tabs.list().map(tab => tab.url).filter(url => url && !url.startsWith('yoph://newtab')),
        activeIndex: Math.max(0, tabs.list().findIndex(tab => tab.id === tabsState.activeId)),
      });
      writeJson(paths.window, win.getBounds());
    } catch { /* a failed save must not stop a close */ }
  });

  win.on('closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  /* ------------------------------------------------------------ downloads */
  if (session && session.defaultSession) {
    session.defaultSession.on('will-download', (_event, item) => {
      const row = {
        id: 'd' + (++downloadSeq),
        name: item.getFilename(),
        state: 'progress',
        received: 0,
        total: item.getTotalBytes(),
        path: '',
      };
      downloads.unshift(row);
      item.on('updated', (_e, state) => {
        row.received = item.getReceivedBytes();
        row.total = item.getTotalBytes();
        row.state = state === 'interrupted' ? 'failed' : 'progress';
        broadcast();
      });
      item.once('done', (_e, state) => {
        row.state = state;
        row.path = item.getSavePath();
        send(EVENT, { type: 'download', name: row.name, state });
        broadcast();
      });
    });
    session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
      const url = String((details && details.requestingUrl) || '');
      const trusted = url.startsWith('file://')
        || /^https:\/\/yoph-kill\.github\.io\/yoph-tools\//.test(url)
        || /^https:\/\/yoph\.yoph-tools\.workers\.dev\//.test(url);
      const allowed = ['clipboard-sanitized-write', 'clipboard-read', 'fullscreen', 'media', 'notifications'];
      callback(Boolean(trusted) && allowed.includes(permission));
    });
  }

  /* ---------------------------------------------------------------- menus */
  if (Menu && Menu.setApplicationMenu) {
    if (process.platform === 'darwin') {
      Menu.setApplicationMenu(Menu.buildFromTemplate([
        { role: 'appMenu' },
        { role: 'editMenu' },
        { role: 'windowMenu' },
      ]));
    } else {
      Menu.setApplicationMenu(null);
    }
  }

  let lastSyncRevision = sync.state().revision || 0;
  sync.onChange(next => {
    if (next.revision && next.revision !== lastSyncRevision) {
      lastSyncRevision = next.revision;
      refreshFromSync();
    }
    broadcast();
  });
  account.onChange(() => broadcast());

  /* ------------------------------------------------------------- boot up */
  /* A renderer that never reports in must not hold the window hostage. */
  await Promise.race([firstPaint, new Promise(resolve => setTimeout(resolve, 4000))]);
  bootMs = Math.round(nowMs() - startedAt);
  if (win.isDestroyed()) return { win, bootMs };
  win.show();
  broadcast();
  updater.check().then(result => {
    if (result.api) account.setEndpoint(result.api);
    if (result.available) send(EVENT, { type: 'update', version: result.version, notes: result.notes });
    broadcast();
  }).catch(() => {});

  if (account.state().signedIn) {
    account.refresh().then(result => {
      if (!result.ok) broadcast();
      else sync.pull({ quiet: true }).then(pulled => {
        if (pulled.changed) refreshFromSync();
        broadcast();
      });
    }).catch(() => {});
  }

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  if (options.smoke) {
    setTimeout(() => {
      console.log(`boot ${bootMs} ms · ${tabs.list().length} tab(s) · ${account.state().signedIn ? 'signed in' : 'signed out'}`);
      closing = true;
      /* quit() waits for windows and pending work; a smoke run wants out. */
      app.exit(0);
    }, options.smokeDelay ?? 1200);
  }

  return { win, tabs, bootMs, closing: () => closing };
}
