/* The application. Everything that needs Electron is here; everything that
   can be decided without it lives in src/shared, so the tests can hold it. */

import fs from 'node:fs';
import path from 'node:path';
import { ROOT, RENDERER, PRELOAD_CHROME, PRELOAD_PAGE, localPaths } from './paths.js';
import { createSecretStore, readJson, writeJson } from './store.js';
import { createAccount } from './account.js';
import { createSync } from './sync.js';
import { createTabs } from './tabs.js';
import { createAI } from './ai.js';
import { createChats } from './chats.js';
import { createPopover } from './popover.js';
import { createUpdater } from './update.js';
import { createDownloads } from './downloads.js';
import { createDefaultBrowser } from './defaultbrowser.js';
import { createSystemMedia } from './systemmedia.js';
import { createCoverArt } from './coverart.js';
import { createPasswords } from './passwords.js';
import { createPermissions } from './permissions.js';
import { createTranslator } from './translate.js';
import { createExtensions } from './extensions.js';
import { registerActions, STATE, EVENT } from './ipc.js';
import * as bookmarkModel from '../shared/bookmarks.js';
import * as historyModel from '../shared/history.js';
import { toUrl, SIGNIN_URL, PAGES as URL_PAGES, originOf } from '../shared/url.js';
import { SESSION_COOKIE, sessionChange, tokenFromCookies } from '../shared/session.js';
import { normaliseOrigin } from '../shared/passwords.js';
import { permissionKeysFor } from '../shared/permissions.js';
import { stepZoom, zoomPercent } from '../shared/zoom.js';
import { placeWindow, DEFAULT_SIZE } from '../shared/window.js';
import { motionOf, MOTION_COOKIE } from '../shared/motion.js';
import { isFullscreenKey, chromeHiddenFor } from '../shared/fullscreen.js';

export const CHROME_TOP = 80;
export const BOOKMARKS_BAR = 30;
export const FIND_BAR = 40;
export const SIDEBAR_WIDTH = 360;

const nowMs = () => (globalThis.performance && globalThis.performance.now
  ? globalThis.performance.now()
  : Date.now());

export async function start(electron, options = {}) {
  const startedAt = options.startedAt ?? nowMs();
  const { app, ipcMain, safeStorage, shell, Menu, session, nativeTheme } = electron;
  const Window = electron.BaseWindow || electron.BrowserWindow;
  /* The displays this window may open on. A shell without the screen module
     still gets a window: it opens at the default size in the middle. */
  const screens = () => {
    try {
      return electron.screen && typeof electron.screen.getAllDisplays === 'function'
        ? electron.screen.getAllDisplays()
        : [];
    } catch { return []; }
  };

  app.setName('Yophuim');
  if (process.platform === 'win32' && app.setAppUserModelId) app.setAppUserModelId('com.yoph.uim');

  const userData = options.userData || app.getPath('userData');
  const paths = localPaths(userData);

  const secret = createSecretStore({ file: paths.secret, safeStorage });
  const systemMedia = options.systemMedia || createSystemMedia();
  const coverArt = options.coverArt || createCoverArt({ fetch: options.fetch });
  const account = createAccount({
    store: secret,
    fetchImpl: options.fetch,
    endpoint: options.endpoint,
  });
  /* Settings and bookmarks do not belong in the folder Chromium uses for its
     cache. On Windows that folder is the same path with different casing, and
     a cache clear would take the account's local copy with it. Move the old
     copy once, then keep the documents beside the rest of the app data. */
  const syncDir = path.join(userData, 'data');
  const legacySyncDir = path.join(paths.cache, 'data');
  if (!fs.existsSync(syncDir) && fs.existsSync(legacySyncDir)) {
    try { fs.renameSync(legacySyncDir, syncDir); }
    catch { try { fs.cpSync(legacySyncDir, syncDir, { recursive: true }); } catch { /* start clean */ } }
  }
  const translator = createTranslator({ fetchImpl: options.translateFetch || options.fetch });
  const sync = createSync({
    account,
    dir: syncDir,
    now: options.now,
    debounceMs: options.debounceMs ?? 1500,
  });

  let permissionsRevision = 0;
  let permissionPrompt = null;
  const permissionQueue = [];
  const permissions = createPermissions({
    file: paths.permissions,
    onChange: () => { permissionsRevision += 1; broadcast(); },
  });

  /* Saved passwords are encrypted here before they reach the account. The
     vault key is sealed with the OS keyring, so a restart is quiet on this
     machine and a new machine asks for the account password. */
  const passwords = createPasswords({
    account,
    file: paths.vault,
    safeStorage,
    onPrompt: pending => {
      if (!popover || incognito) return;
      /* A permission question must not be left waiting behind a password
         card; a dismissed question is the safe answer. */
      if (permissionPrompt) settlePermission('', { close: false });
      const [width] = win.getContentSize();
      popover.show({
        kind: 'password-save',
        theme: settings.theme,
        focus: true,
        origin: pending.origin,
        username: pending.username,
        password: pending.password,
        mode: pending.mode,
        locked: pending.locked,
        hasVault: pending.hasVault,
      }, {
        x: Math.max(8, width - 376),
        y: chromeHeight() + 12,
        width: 360,
        height: 0,
      });
    },
    onChange: () => broadcast(),
  });

  const defaultBrowser = createDefaultBrowser({ app, shell, platform: process.platform });

  /* The engine starts later, once the window and the tab strip exist; a list
     that arrives from the account waits for it before it installs anything. */
  let extensionsReady = null;

  /* Chrome extensions, in the default session only: the incognito session is a
     partition of its own, and an extension installed into it would leave what
     it saw behind in the folder on disk. */
  const extensions = createExtensions({
    session: session && session.defaultSession,
    userData,
    onState: info => {
      /* The account hears about installs, switches and deletes, but not about
         the list that just arrived from it. */
      if (!(info && info.applying) && !incognito) sync.setExtensions(extensions.syncDoc().items);
      broadcast();
    },
    hooks: {
      openTab: url => {
        const id = tabs.open(url || 'yoph://newtab');
        const view = tabs.view(id);
        return { contents: view ? view.webContents : null, window: win };
      },
      selectTab: contents => {
        const id = tabs.idForWebContents(contents);
        if (id) tabs.activate(id);
      },
      closeTab: contents => {
        const id = tabs.idForWebContents(contents);
        if (id) tabs.close(id);
      },
      window: () => win,
    },
  });

  /* The suite, the sign-in page, the assistant and Yoph Search run on these
     origins; the page preload asks for the account token before those pages
     boot, so they open signed in. */
  const SITE_ORIGINS = [
    'https://suite.yoph-platform.com/',
    'https://login.yoph-platform.com/',
    'https://ai.yoph-platform.com/',
    'https://downloads.yoph-platform.com/',
    'https://search.yoph-platform.com/',
  ];
  /* The origin the cookie jar is read through. The suite's cookie is scoped to
     the registrable domain, so any of the hosts can read it; this one is the
     page that owns Settings, where Reduce motion is chosen. */
  const SITE_ORIGIN = SITE_ORIGINS[0];
  const PLATFORM_COOKIE_DOMAIN = 'yoph-platform.com';
  const authForSite = url => {
    const target = String(url || '');
    if (incognito || !SITE_ORIGINS.some(origin => target.startsWith(origin))) return null;
    const state = account.state();
    return state.signedIn && account.token ? { token: account.token } : null;
  };
  ipcMain.on('yoph:auth-for', (event, url) => {
    event.returnValue = authForSite(url);
  });

  /* A page that is already open does not ask again, so a sign-in or sign-out
     is written into the suite and Yoph Search tabs that are already there. */
  const pushSiteSession = () => {
    if (incognito) return;
    const token = account.state().signedIn ? account.token : '';
    const quoted = JSON.stringify(token);
    const code = token
      ? `try { localStorage.setItem('yoph.token', ${quoted}); document.cookie = 'yoph.token=' + encodeURIComponent(${quoted}) + '; Path=/; Domain=.' + PLATFORM_COOKIE_DOMAIN + '; Max-Age=31536000; SameSite=Lax; Secure'; window.dispatchEvent(new CustomEvent('yoph:session', { detail: { token: ${quoted} } })); } catch (e) {}`
      : `try { localStorage.removeItem('yoph.token'); document.cookie = 'yoph.token=; Path=/; Max-Age=0; SameSite=Lax; Secure'; window.dispatchEvent(new CustomEvent('yoph:session', { detail: { token: '' } })); } catch (e) {}`;
    for (const origin of SITE_ORIGINS) tabs.runOnSite(origin, code);
  };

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
  let bookmarksRevision = 0;
  /* The page preload asks here, never a website directly. Translation is
     refused when the person has not turned the setting on. */
  ipcMain.handle('yoph:translate-text', async (_event, payload) => {
    if (!settings.translatePages) return { ok: false, message: 'Page translation is off.' };
    const texts = Array.isArray(payload && payload.texts) ? payload.texts : [];
    if (!texts.length) return { ok: true, translations: [] };
    return translator.translate(texts, { from: (payload && payload.from) || 'Autodetect', to: 'en' });
  });
  /* Incognito leaves the account's bookmarks and settings alone. The revision
     tells an open bookmarks page that the live store changed, including in
     incognito where nothing is written to the account. */
  const syncBookmarks = () => {
    bookmarksRevision += 1;
    if (!incognito) sync.setBookmarks(bookmarksStore);
  };
  const syncSettings = patch => { if (!incognito) sync.setSettings(patch); };
  let historyList = snapshot.history;
  let sidebarOpen = Boolean(settings.sidebar);
  /* Find belongs to the window, not to one tab: the query follows the active
     tab, and the bar takes its own row so the page is never covered. */
  let findOpen = false;
  let findText = '';
  let findTabId = null;
  let findRanFor = '';
  /* Chromium numbers each search. A slow answer from an old query must not
     overwrite the count of the query that replaced it. */
  let findRequestId = 0;
  let tabsState = { tabs: [], activeId: null };
  let incognito = false;
  let incognitoSession = null;
  /* What the normal profile looked like before incognito: the mode may read
     the account's bookmarks and settings, but changes made inside it must not
     leak back out when the mode ends. */
  let normalBookmarks = null;
  let normalSettings = null;
  let chromeView = null;
  /* Full screen hides the chrome so the page gets the whole screen. Two things
     bring it on: the key, and a page that asks for full screen itself, which
     `pageFullscreen` remembers by tab. */
  let windowFullscreen = false;
  let pageFullscreen = null;
  let chromeHidden = false;
  let popover = null;
  let bootMs = 0;
  let closing = false;
  const lastRecorded = new Map();
  /* Every file the browser fetches, plus the update installer, in one list:
     the toolbar badge and the downloads menu both read this. */
  const downloads = createDownloads({
    /* A file a page fetches belongs to the profile it was fetched in: an
       incognito download is listed while the mode lasts, but its name is not
       written to the normal profile's list. */
    session: () => (incognito && incognitoSession ? incognitoSession : session && session.defaultSession),
    shell,
    load: () => readJson(paths.downloads, []),
    save: rows => { if (!incognito) writeJson(paths.downloads, rows); },
    onChange: () => broadcast(),
    onEvent: event => send(EVENT, event),
    kindOf: url => (updater.state().url && url === updater.state().url ? 'update' : 'file'),
    folder: () => app.getPath('downloads'),
  });

  const BG = { light: '#f7f8f9', dark: '#131314' };
  const darkNow = () => (settings.theme === 'dark'
    || (settings.theme !== 'light' && Boolean(nativeTheme && nativeTheme.shouldUseDarkColors)));
  /* Pages are painted this colour until they draw, so a new tab does not
     flash white in a dark window. */
  const pageBackground = () => (darkNow() ? BG.dark : BG.light);
  /* The window's own icon. A missing picture is not an error: the shell falls
     back to its default. */
  const logo = path.join(ROOT, 'Yophuim.png');
  const icon = fs.existsSync(logo) ? logo : undefined;

  /* The place the last window was left, pulled back onto a display that
     exists now: a monitor unplugged since then must not hide the app. */
  const place = placeWindow(readJson(paths.window, null), screens(), DEFAULT_SIZE);

  const win = new Window({
    width: place.width,
    height: place.height,
    x: place.x,
    y: place.y,
    minWidth: 560,
    minHeight: 420,
    show: false,
    backgroundColor: darkNow() ? BG.dark : BG.light,
    title: 'Yophuim',
    ...(icon ? { icon } : {}),
    ...(process.platform === 'darwin'
      ? { frame: true, titleBarStyle: 'hiddenInset' }
      : { frame: false }),
    webPreferences: { sandbox: true, contextIsolation: true },
  });

  /* A window closed maximised comes back maximised, at the size it would
     return to if it were unmaximised. */
  if (place.maximised) {
    try { win.maximize(); } catch { /* older shells */ }
  }

  /* The rectangle is written while the window is being moved, not only when it
     closes, so a crash or a kill leaves the place it was last seen. A
     maximised window writes the size it would go back to. */
  let boundsTimer = null;
  const savePlace = () => {
    boundsTimer = null;
    if (win.isDestroyed()) return;
    try {
      const maximised = typeof win.isMaximized === 'function' && win.isMaximized();
      /* A full screen window covers the screen; saving that as the size it
         returns to would make every later window screen-sized. */
      const bounds = (maximised || windowFullscreen) && typeof win.getNormalBounds === 'function'
        ? win.getNormalBounds()
        : win.getBounds();
      writeJson(paths.window, { ...bounds, maximised });
    } catch { /* a failed save must not stop anything */ }
  };
  const placeSoon = () => {
    if (boundsTimer) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(savePlace, 400);
    if (boundsTimer.unref) boundsTimer.unref();
  };

  /* The whole window, every page it shows and the site pages in the tabs all
     take their light or dark mode from the one setting. */
  function applyTheme() {
    if (nativeTheme) {
      const want = settings.theme === 'light' || settings.theme === 'dark' ? settings.theme : 'system';
      /* Only when it differs: assigning the same source can emit 'updated'
         again, and this function is one of that event's listeners. */
      try { if (nativeTheme.themeSource !== want) nativeTheme.themeSource = want; } catch { /* older shells */ }
    }
    const colour = darkNow() ? BG.dark : BG.light;
    try { if (!win.isDestroyed()) win.setBackgroundColor(colour); } catch { /* older shells */ }
    tabs.setBackground(colour);
    try { if (chromeView && !chromeView.webContents.isDestroyed()) chromeView.setBackgroundColor(colour); } catch { /* older shells */ }
  }

  const chromeHeight = () => (chromeHidden
    ? 0
    : CHROME_TOP + (settings.bookmarksBar ? BOOKMARKS_BAR : 0) + (findOpen ? FIND_BAR : 0));

  function layout() {
    if (!chromeView || win.isDestroyed()) return;
    const [width, height] = win.getContentSize();
    chromeView.setBounds({ x: 0, y: 0, width, height });
    const side = sidebarOpen && !chromeHidden ? SIDEBAR_WIDTH : 0;
    tabs.setBounds({
      x: 0,
      y: chromeHeight(),
      width: Math.max(0, width - side),
      height: Math.max(0, height - chromeHeight()),
    });
    /* A menu is placed against an edge that has just moved. */
    if (popover) popover.close();
  }

  /* -------------------------------------------------------- full screen */
  function setChromeHidden(hidden) {
    const next = Boolean(hidden);
    if (next === chromeHidden) return;
    chromeHidden = next;
    if (next && popover) popover.close();
    try {
      if (chromeView && !chromeView.webContents.isDestroyed()) chromeView.setVisible(!next);
    } catch { /* older shells */ }
  }

  /* The chrome is on screen only when nothing is filling the screen: the
     window's own full screen, or a page holding it. */
  function syncFullScreen() {
    setChromeHidden(chromeHiddenFor({ windowFullscreen, pageFullscreen: Boolean(pageFullscreen) }));
    layout();
  }

  function setFullScreen(on) {
    const want = Boolean(on);
    try { win.setFullScreen(want); } catch { /* older shells */ }
    /* Electron reports the change as an event a frame later; the chrome should
       not wait for it, and a shell that never sends it still works. */
    windowFullscreen = want;
    syncFullScreen();
  }

  /* A page that holds the screen gives it back with Esc, which Chromium
     handles itself. The key does nothing meanwhile: the screen is not ours to
     take. */
  function toggleFullScreen() {
    if (pageFullscreen) return;
    setFullScreen(!windowFullscreen);
  }

  /* The find bar and the sidebar are drawn in the chrome. Opening one brings
     the chrome back, because a panel painted where nothing is shown would be a
     key that did nothing. */
  function revealChrome() {
    if (!chromeHidden || pageFullscreen) return;
    setFullScreen(false);
  }

  const send = (channel, payload) => {
    if (chromeView && !chromeView.webContents.isDestroyed()) chromeView.webContents.send(channel, payload);
  };

  /* ------------------------------------------------------------- motion */
  /* The website's Settings page is where Reduce motion is chosen, and the site
     leaves the answer in a cookie on its own origin; the desktop's own setting
     counts as well. See src/shared/motion.js. */
  const siteCookies = session && session.defaultSession ? session.defaultSession.cookies : null;
  let motion = motionOf({ os: Boolean(nativeTheme && nativeTheme.shouldUseReducedMotion) });
  const refreshMotion = async () => {
    let site = '';
    try {
      const list = siteCookies ? await siteCookies.get({ url: SITE_ORIGIN, name: MOTION_COOKIE }) : [];
      if (list && list[0]) site = decodeURIComponent(String(list[0].value || ''));
    } catch { /* a jar that cannot answer leaves the desktop's setting */ }
    const next = motionOf({ site, os: Boolean(nativeTheme && nativeTheme.shouldUseReducedMotion) });
    if (next === motion) return;
    motion = next;
    broadcast();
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
        find: findOpen,
      },
      account: account.state(),
      sync: sync.state(),
      settings,
      bookmarks: bookmarkModel.itemsIn(bookmarksStore, bookmarkModel.ROOT).slice(0, 40),
      bookmarksRevision,
      bookmarked: Boolean(activeTab && bookmarkModel.itemsIn(bookmarksStore).some(item => bookmarkModel.sameUrl(item.url, activeTab.url))),
      chats: chats.state(),
      incognito,
      motion,
      bootMs,
      version: app.getVersion(),
      update: updater.state(),
      downloads: downloads.state(),
      passwords: passwords.status(),
      permissions: { revision: permissionsRevision },
      extensions: extensions.list(),
    });
  }

  const tabs = createTabs({
    electron,
    preloadPage: PRELOAD_PAGE,
    background: pageBackground,
    /* Incognito tabs get their own in-memory session, so cookies, cache and
       storage go when the mode ends. Normal tabs keep the default session. */
    sessionFor: () => incognitoSession,
    onState: next => {
      tabsState = next;
      rememberFavicons(next);
      recordHistory(next);
      followFind();
      broadcast();
    },
    onFind: (tabId, result) => {
      if (!findOpen || tabId !== tabsState.activeId) return;
      if (result.requestId != null && findRequestId && result.requestId !== findRequestId) return;
      send(EVENT, {
        type: 'find-result',
        active: Number(result.activeMatchOrdinal) || 0,
        matches: Number(result.matches) || 0,
        final: Boolean(result.finalUpdate),
      });
    },
    onInput: (event, input) => shortcut(event, input),
    onEmpty: () => { if (win && !win.isDestroyed()) win.close(); },
    onNavigate: tabId => passwords.navigate(tabId),
    /* Extensions see tabs the way chrome.tabs does: a tab appears, becomes the
       one in front, and goes away. Every call is a no-op until the engine has
       started, which is why the tabs already open are handed over below. */
    onTabOpened: contents => extensions.tabOpened(contents),
    onTabSelected: contents => extensions.tabSelected(contents),
    onTabRemoved: contents => extensions.tabRemoved(contents),
    onTabClosed: tabId => {
      passwords.forgetTab(tabId);
      if (pageFullscreen === tabId) {
        pageFullscreen = null;
        syncFullScreen();
      }
    },
    /* A video, a game or a slide deck can ask for the whole screen. The window
       follows on its own; the chrome has to go with it. */
    onPageFullScreen: (tabId, on) => {
      pageFullscreen = on ? tabId : (pageFullscreen === tabId ? null : pageFullscreen);
      syncFullScreen();
    },
    onOpenExternal: url => {
      if (/^https?:/i.test(url)) tabs.open(url);
    },
    onLoaded: (id, url) => {
      if (!settings.translatePages || !/^https?:/i.test(String(url || ''))) return;
      tabs.send(id, 'yoph:translate', { enabled: true });
    },
    /* "Ask Yoph about this" from the page menu: open the sidebar and send the
       selection as the question, without waiting for Enter. */
    onAsk: text => {
      if (!text) return;
      setSidebar(true);
      send(EVENT, { type: 'focus-ai', text, submit: true });
    },
  });

  /* A bookmark can be added before the page reports its icon. When the icon
     arrives, fill empty icons for the same site; never replace one that is
     already there, so two tabs on one site cannot fight over it. */
  function rememberFavicons(state) {
    if (incognito) return;
    let changed = false;
    for (const tab of state.tabs) {
      if (!tab.favicon || !/^https?:/i.test(tab.url)) continue;
      const icon = bookmarkModel.cleanIcon(tab.favicon);
      if (!icon) continue;
      let site = '';
      try { site = new URL(tab.url).origin; } catch { continue; }
      const next = bookmarkModel.fillIcons(bookmarksStore, site, icon);
      if (next !== bookmarksStore) {
        bookmarksStore = next;
        changed = true;
      }
    }
    if (changed) syncBookmarks();
  }

  function recordHistory(state) {
    if (incognito) return;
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
    /* F11 belongs to the page's keyboard even when a site takes every other
       key, because this runs before the page sees it. */
    if (isFullscreenKey(input, process.platform)) {
      event.preventDefault();
      toggleFullScreen();
      return;
    }
    if (!mod) {
      /* Escape closes the find bar before the sidebar: the bar is the nearer
         thing, and a person pressing it twice gets both. */
      if (key === 'escape' && findOpen) {
        closeFind();
        event.preventDefault();
      } else if (key === 'escape' && sidebarOpen) {
        setSidebar(false);
        event.preventDefault();
      }
      return;
    }
    const map = {
      t: () => tabs.open(URL_PAGES.newtab),
      w: () => tabs.close(tabsState.activeId),
      n: () => tabs.open(URL_PAGES.newtab),
      d: () => toggleBookmark(
        activeTab() && activeTab().url,
        activeTab() && activeTab().title,
        activeTab() && activeTab().favicon,
      ),
      h: () => tabs.open(URL_PAGES.history),
      /* Both of these open something drawn in the chrome, so the chrome has to
         be on screen for them to be worth pressing. */
      j: () => { revealChrome(); send(EVENT, { type: 'open-downloads' }); },
      l: () => { revealChrome(); send(EVENT, { type: 'focus-omnibox' }); },
      f: () => openFind(),
      r: () => tabs.act(tabsState.activeId, 'reload'),
      tab: () => tabs.step(input.shift ? -1 : 1),
      pageup: () => tabs.step(-1),
      pagedown: () => tabs.step(1),
      /* Ctrl+= and Ctrl+- are how a browser zooms without the wheel; Ctrl+0
         puts the page back to 100%. */
      '=': () => zoomBy('in'),
      '+': () => zoomBy('in'),
      '-': () => zoomBy('out'),
      '_': () => zoomBy('out'),
      '0': () => zoomBy('reset'),
    };
    if (input.shift && key === 'a') {
      event.preventDefault();
      setSidebar(!sidebarOpen, true);
      return;
    }
    if (input.shift && key === 'n') {
      event.preventDefault();
      setSidebar(true);
      chats.start();
      broadcast();
      send(EVENT, { type: 'focus-ai' });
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

  /* The bar stays open across tabs and navigations. A tab switch resets the
     count at once; the query runs again once the page has stopped loading, so
     a search is never run against the page being left. */
  function followFind() {
    if (!findOpen) return;
    const active = activeTab();
    if (!active) return;
    if (active.id !== findTabId) {
      findTabId = active.id;
      findRanFor = '';
      send(EVENT, { type: 'find-result', active: 0, matches: 0, final: false });
    }
    if (active.loading || !findText) return;
    const marker = active.id + '|' + active.url;
    if (findRanFor === marker) return;
    findRanFor = marker;
    findRequestId = tabs.findInPage(active.id, findText) || findRequestId;
  }

  function openFind() {
    revealChrome();
    if (!findOpen) {
      findOpen = true;
      findTabId = tabsState.activeId;
      findRanFor = '';
      layout();
      broadcast();
    }
    /* The find box lives in the chrome view, so the chrome has to hold the
       keyboard before the box can take the caret. */
    if (chromeView && !chromeView.webContents.isDestroyed()) chromeView.webContents.focus();
    send(EVENT, { type: 'find-focus' });
    if (findText) followFind();
    return { ok: true, open: true };
  }

  function setFindText(text) {
    findText = String(text || '');
    findRanFor = '';
    if (!findOpen) return { ok: true };
    const active = activeTab();
    if (!findText) {
      findRequestId = 0;
      tabs.stopFind(active && active.id);
      send(EVENT, { type: 'find-result', active: 0, matches: 0, final: true });
      return { ok: true };
    }
    if (active && !active.loading) {
      findRanFor = active.id + '|' + active.url;
      findRequestId = tabs.findInPage(active.id, findText) || findRequestId;
    }
    return { ok: true };
  }

  function findStep(forward) {
    if (!findOpen || !findText) return { ok: false, message: 'There is nothing to find yet.' };
    const active = activeTab();
    if (!active) return { ok: false, message: 'There is no page to search.' };
    if (active.loading) return { ok: false, message: 'The page is still loading.' };
    findRanFor = active.id + '|' + active.url;
    findRequestId = tabs.findInPage(active.id, findText, { forward: Boolean(forward), findNext: true }) || findRequestId;
    return { ok: true };
  }

  function closeFind() {
    if (!findOpen) return { ok: true };
    findOpen = false;
    findTabId = null;
    findRanFor = '';
    findRequestId = 0;
    tabs.stopFind(tabsState.activeId);
    layout();
    broadcast();
    send(EVENT, { type: 'find-closed' });
    const active = tabs.activeView();
    if (active) active.webContents.focus();
    return { ok: true };
  }

  function zoomBy(direction) {
    const tab = activeTab();
    if (!tab) return { ok: false, message: 'No page to zoom.' };
    const level = tabs.setZoom(tab.id, stepZoom(tab.zoom, direction));
    return { ok: true, zoom: level, percent: zoomPercent(level) };
  }

  function setSidebar(open, focus) {
    if (open) revealChrome();
    sidebarOpen = Boolean(open);
    settings = { ...settings, sidebar: sidebarOpen };
    syncSettings({ sidebar: sidebarOpen });
    layout();
    broadcast();
    if (focus) send(EVENT, { type: 'focus-ai' });
  }

  function toggleBookmark(url, title, favicon) {
    const clean = String(url || '');
    if (!clean || !/^https?:/i.test(clean)) return { ok: false, message: 'This page cannot be bookmarked.' };
    /* A tombstone is not a bookmark: clicking the star after a removal must
       add the page again, not remove the invisible row a second time. */
    const existing = bookmarksStore.items.find(item => !item.deleted && bookmarkModel.sameUrl(item.url, clean));
    if (existing) {
      removeBookmark(existing.id);
      return { ok: true, added: false };
    }
    const result = bookmarkModel.add(bookmarksStore, { url: clean, title, favicon });
    bookmarksStore = result.store;
    syncBookmarks();
    broadcast();
    return { ok: true, added: true };
  }

  function moveBookmark(id, index) {
    const item = bookmarksStore.items.find(row => row.id === id && !row.deleted);
    if (!item) return { ok: false, message: 'That bookmark is gone.' };
    const next = bookmarkModel.move(bookmarksStore, id, index);
    if (next === bookmarksStore) return { ok: true };
    bookmarksStore = next;
    syncBookmarks();
    broadcast();
    return { ok: true };
  }

  function addBookmark(payload) {
    const result = bookmarkModel.add(bookmarksStore, {
      url: payload.url,
      title: payload.title,
      favicon: payload.favicon,
      folder: payload.folder || bookmarkModel.ROOT,
    });
    bookmarksStore = result.store;
    syncBookmarks();
    broadcast();
    return { ok: true, added: result.added, item: result.item };
  }

  function updateBookmark(payload) {
    const item = bookmarksStore.items.find(row => row.id === payload.id && !row.deleted);
    if (!item) return { ok: false, message: 'That bookmark is gone.' };
    const url = String(payload.url == null ? item.url : payload.url).trim();
    if (!/^(https?|file|yoph):/i.test(url)) return { ok: false, message: 'That is not a web address.' };
    bookmarksStore = bookmarkModel.update(bookmarksStore, item.id, { title: payload.title, url });
    syncBookmarks();
    broadcast();
    return { ok: true };
  }

  /** Chrome's bookmark menu: open, edit, remove. */
  function bookmarkMenu(payload, sender, event) {
    if (!Menu || !Menu.buildFromTemplate) return { ok: false };
    const item = bookmarksStore.items.find(row => row.id === payload.id && !row.deleted);
    if (!item) return { ok: false, message: 'That bookmark is gone.' };
    const template = [
      { label: 'Open', click: () => tabs.open(item.url) },
      { label: 'Open in a new tab', click: () => tabs.open(item.url, { background: true }) },
      { type: 'separator' },
      {
        label: 'Edit…',
        click: () => {
          /* The menu can be opened from the chrome or from one of our own
             pages; the edit form belongs to whichever one asked. */
          if (sender === 'page' && event && event.sender) {
            try { event.sender.send(EVENT, { type: 'edit-bookmark', id: item.id }); } catch { /* gone */ }
            return;
          }
          send(EVENT, { type: 'edit-bookmark', id: item.id });
        },
      },
      { type: 'separator' },
      { label: 'Remove', click: () => removeBookmark(item.id) },
    ];
    Menu.buildFromTemplate(template).popup({ window: win });
    return { ok: true };
  }

  function removeBookmark(id) {
    /* Removing a bookmark removes every copy of that address, not just the
       one in the folder the menu was opened from. */
    const item = bookmarksStore.items.find(row => row.id === id && !row.deleted);
    const ids = item
      ? bookmarksStore.items.filter(row => bookmarkModel.sameUrl(row.url, item.url) && !row.deleted).map(row => row.id)
      : [id];
    for (const rowId of ids) bookmarksStore = bookmarkModel.remove(bookmarksStore, rowId);
    syncBookmarks();
    broadcast();
    return { ok: true };
  }

  /* The row's three dots. The answer is the same card, drawn as that row's
     menu, so the list underneath stays where it is; the native menu this used
     to open took the focus with it and the card closed. */
  function extensionMenu(payload) {
    if (!popover) return { ok: false };
    const row = extensions.list().find(item => item.id === String((payload && payload.id) || ''));
    if (!row) return { ok: false, message: 'That extension is not installed.' };
    return popover.update({
      kind: 'extension-actions',
      row: {
        id: row.id,
        name: row.name,
        version: row.version,
        icon: row.icon,
        options: row.options,
        pinned: row.pinned,
        enabled: row.enabled,
        store: row.store,
        action: row.action,
      },
    });
  }

  /* The list again, from the shell: the way back from a row's menu, and what
     every action in that menu comes back to. */
  function extensionPanel() {
    if (!popover) return { ok: false };
    return popover.update({
      kind: 'extensions',
      available: extensions.available(),
      installed: extensions.list(),
      incognito,
    });
  }

  /* Taking an extension away is not undoable: its storage goes with it. Ask
     first, unless this shell has no way to ask. */
  async function confirmRemove(name) {
    const dialog = electron.dialog;
    if (!dialog || typeof dialog.showMessageBox !== 'function') return true;
    try {
      const answer = await dialog.showMessageBox(win, {
        type: 'warning',
        buttons: ['Remove', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        message: `Remove "${name}"?`,
        detail: 'The extension and the data it stored here will be deleted. Its page can be installed again from the Chrome Web Store.',
      });
      return answer && answer.response === 0;
    } catch {
      return false;
    }
  }

  function setSettings(patch) {
    settings = { ...settings, ...patch };
    syncSettings(patch);
    applyTheme();
    layout();
    if (Object.prototype.hasOwnProperty.call(patch, 'translatePages')) {
      tabs.sendAll('yoph:translate', { enabled: Boolean(settings.translatePages) });
    }
    broadcast();
    return { ok: true, settings };
  }

  const currentUserName = () => {
    const user = account.state().user;
    return user ? user.displayName || user.username : '';
  };

  const ai = createAI({
    account,
    tabs: { describe: () => tabs.describe(), readText: id => tabs.readText(id) },
    userName: currentUserName,
  });

  const chats = createChats({
    account,
    ai,
    userName: currentUserName,
    onEvent: () => broadcast(),
  });

  /* Everything a new session needs: pull the account copy, then push anything
     made while signed out. A session adopted from the site arrives without a
     password, so the vault stays locked until it is asked for one. */
  async function afterSignIn() {
    await sync.sync();
    refreshFromSync();
    chats.refresh().then(() => broadcast()).catch(() => {});
    broadcast();
  }

  /* The website keeps its session in a cookie on its own origin, so the tab
     that signs in is signing this browser in too, and signing out there signs
     it out here. Reading the jar, rather than the event's payload, is what
     makes a removal and an emptied value the same answer. */
  async function siteToken() {
    const jar = session && session.defaultSession ? session.defaultSession.cookies : null;
    if (!jar) return '';
    const rows = await jar.get({ name: SESSION_COOKIE }).catch(() => []);
    return tokenFromCookies(rows);
  }

  let sessionCheck = Promise.resolve();
  /* On boot this only adopts. A browser signed in from its own store whose
     site cookie was never written must not sign itself out; once the cookie
     moves, the site has answered and both directions are followed. */
  function followSiteSession({ leaveWhenGone = false } = {}) {
    sessionCheck = sessionCheck.then(async () => {
      if (incognito) return;
      const change = sessionChange({
        cookieToken: await siteToken(),
        currentToken: account.token,
        signedIn: account.state().signedIn,
      });
      if (change.action === 'leave' && leaveWhenGone) {
        await signOut();
        return;
      }
      if (change.action !== 'adopt') return;
      const result = await account.adopt(change.token);
      if (result.ok) await afterSignIn();
    }).catch(() => {});
    return sessionCheck;
  }

  async function signOut() {
    await account.signOut();
    /* The site's cookie has to go too. Left behind, it would sign the browser
       straight back in on the next start. */
    const jar = session && session.defaultSession ? session.defaultSession.cookies : null;
    if (jar) {
      for (const origin of SITE_ORIGINS) await jar.remove(origin, SESSION_COOKIE).catch(() => {});
      await jar.remove(`https://${PLATFORM_COOKIE_DOMAIN}/`, SESSION_COOKIE).catch(() => {});
    }
    passwords.lock();
    ai.reset();
    chats.reset();
    broadcast();
    return { ok: true };
  }

  /* The account's extensions, applied in the background: an install is a
     download and must not hold up a repaint. */
  function applySyncedExtensions() {
    if (incognito) return;
    const rows = sync.snapshot().extensions || [];
    if (!rows.length) return;
    Promise.resolve(extensionsReady)
      .then(() => extensions.applyRemote(rows))
      .catch(() => {});
  }

  function refreshFromSync() {
    const next = sync.snapshot();
    applySyncedExtensions();
    /* Incognito may read the account's history, but its bookmarks and settings
       belong to this mode until the person leaves it. */
    if (incognito) {
      historyList = next.history;
      return;
    }
    const translateBefore = Boolean(settings.translatePages);
    bookmarksStore = next.bookmarks;
    bookmarksRevision += 1;
    historyList = next.history;
    settings = next.settings;
    if (translateBefore !== Boolean(settings.translatePages)) {
      tabs.sendAll('yoph:translate', { enabled: Boolean(settings.translatePages) });
    }
  }

  /* ------------------------------------------------------------ menus */
  const syncLine = () => {
    const state = sync.state();
    if (state.status === 'syncing') return 'Saving…';
    if (state.message) return state.message;
    return state.lastSyncAt ? 'Saved to your account' : 'Signed in';
  };

  async function openPopover(payload) {
    if (!popover) return { ok: false };
    const kind = String(payload.kind || '');
    const anchor = {
      x: Number(payload.x) || 0,
      y: Number(payload.y) || 0,
      width: Math.max(160, Number(payload.width) || 268),
      height: 0,
    };
    if (kind === 'account') {
      return popover.show({
        kind,
        theme: settings.theme,
        focus: true,
        signedIn: Boolean(account.state().signedIn),
        user: {
          name: currentUserName() || account.state().username || '',
          avatarImage: account.state().user ? account.state().user.avatarImage : '',
          avatarPicture: account.state().user ? account.state().user.avatarPicture : '',
          avatarEmoji: account.state().user ? account.state().user.avatarEmoji : '',
        },
        sync: syncLine(),
        update: updater.state(),
        version: app.getVersion(),
        incognito,
        passwords: passwords.status(),
      }, anchor);
    }
    if (kind === 'suggest') {
      return popover.show({
        kind,
        theme: settings.theme,
        focus: false,
        items: Array.isArray(payload.items) ? payload.items : [],
        picked: Number.isFinite(payload.picked) ? payload.picked : -1,
      }, anchor);
    }
    if (kind === 'chats') {
      await chats.refresh();
      const state = chats.state();
      return popover.show({
        kind,
        theme: settings.theme,
        focus: true,
        current: state.current,
        chats: state.chats.map(chat => ({ fileId: chat.fileId, name: chat.name, sub: chat.sub })),
      }, anchor);
    }
    if (kind === 'downloads') {
      return popover.show({
        kind,
        theme: settings.theme,
        focus: false,
        ...downloads.state(),
      }, anchor);
    }
    if (kind === 'bookmarks') {
      return popover.show({
        kind,
        theme: settings.theme,
        focus: false,
        items: (Array.isArray(payload.items) ? payload.items : []).slice(0, 60).map(item => ({
          id: String(item.id || ''),
          title: String(item.title || item.url || ''),
          url: String(item.url || ''),
        })),
      }, anchor);
    }
    if (kind === 'extensions') {
      return popover.show({
        kind,
        theme: settings.theme,
        focus: false,
        available: extensions.available(),
        installed: extensions.list(),
        incognito,
      }, { ...anchor, width: Math.max(340, Number(payload.width) || 340) });
    }
    if (kind === 'bookmark') {
      const item = actions.bookmarkItem(payload.id);
      if (!item) return { ok: false, message: 'That bookmark is gone.' };
      return popover.show({
        kind,
        theme: settings.theme,
        focus: true,
        item: { id: item.id, title: item.title, url: item.url },
      }, anchor);
    }
    return { ok: false, message: `Unknown menu: ${kind}` };
  }

  /* ----------------------------------------------------------- cookies */
  /* The page's own view of what sites stored. Reading is free; removing is
     one cookie at a time or all of them, and never touches anything else. */
  const cookieJar = () => (incognitoSession
    ? incognitoSession.cookies
    : (session && session.defaultSession ? session.defaultSession.cookies : null));

  const cookieRows = list => list.map(cookie => ({
    name: String(cookie.name || ''),
    value: String(cookie.value || ''),
    domain: String(cookie.domain || ''),
    path: String(cookie.path || '/'),
    secure: Boolean(cookie.secure),
    httpOnly: Boolean(cookie.httpOnly),
    session: Boolean(cookie.session),
    sameSite: cookie.sameSite || '',
    expirationDate: Number(cookie.expirationDate) || 0,
  }));

  async function listCookies() {
    const jar = cookieJar();
    if (!jar) return { ok: false, message: 'This build cannot read cookies.' };
    const list = await jar.get({});
    const cookies = cookieRows(list).sort((a, b) =>
      a.domain.localeCompare(b.domain) || a.name.localeCompare(b.name));
    return { ok: true, cookies };
  }

  async function removeCookie(payload) {
    const jar = cookieJar();
    if (!jar) return { ok: false, message: 'This build cannot remove cookies.' };
    const url = String(payload.url || '');
    const name = String(payload.name || '');
    if (!/^https?:\/\//i.test(url) || !name) return { ok: false, message: 'That cookie cannot be removed.' };
    await jar.remove(url, name);
    return { ok: true };
  }

  async function clearCookies() {
    const jar = cookieJar();
    if (!jar) return { ok: false, message: 'This build cannot remove cookies.' };
    const list = await jar.get({});
    let removed = 0;
    for (const cookie of list) {
      const host = String(cookie.domain || '').replace(/^\./, '');
      if (!host) continue;
      const url = `${cookie.secure ? 'https' : 'http'}://${host}${cookie.path || '/'}`;
      try {
        await jar.remove(url, cookie.name);
        removed += 1;
      } catch { /* one stubborn cookie must not stop the rest */ }
    }
    return { ok: true, removed };
  }

  /* A page asks for a permission; the answer is kept per site and can be
     block, ask or allow. An ask opens the small card under the lock, the same
     way a saved password asks after a login. */
  function showPermissionPrompt() {
    if (permissionPrompt || permissionQueue.length === 0 || !popover) return;
    if (popover.isOpen()) return;
    const next = permissionQueue[0];
    permissionPrompt = next;
    popover.show({
      kind: 'permission',
      theme: settings.theme,
      focus: true,
      origin: next.origin,
      keys: next.keys,
    }, {
      x: 8,
      y: chromeHeight() + 12,
      width: 360,
      height: 0,
    });
  }

  function settlePermission(choice, { close = true } = {}) {
    const active = permissionPrompt;
    if (!active) return { ok: false };
    permissionPrompt = null;
    const at = permissionQueue.indexOf(active);
    if (at >= 0) permissionQueue.splice(at, 1);
    const answer = choice === 'allow' ? 'allow' : choice === 'block' ? 'block' : '';
    if (answer) {
      for (const key of active.keys) permissions.set(active.origin, key, answer);
    }
    active.callback(answer === 'allow');
    if (close && popover && popover.isOpen()) popover.close();
    showPermissionPrompt();
    return { ok: true, choice: answer || 'dismiss' };
  }

  function requestPermission({ origin, keys, callback }) {
    const site = normaliseOrigin(origin) || originOf(origin);
    if (!site || !Array.isArray(keys) || keys.length === 0 || !popover) {
      callback(false);
      return;
    }
    permissionQueue.push({ origin: site, keys: [...new Set(keys)], callback });
    showPermissionPrompt();
  }

  /* Electron approves every permission when no handler is set, so each
     session — including the in-memory incognito one — gets the same policy. */
  function guardPermissions(ses) {
    if (!ses || !ses.setPermissionRequestHandler) return;

    ses.setPermissionRequestHandler((contents, permission, callback, details) => {
      if (permission === 'clipboard-sanitized-write') return callback(true);
      const url = String((details && details.requestingUrl)
        || (contents && contents.getURL && contents.getURL()) || '');
      const origin = normaliseOrigin(url) || originOf(url);
      const keys = permissionKeysFor(permission, details || {});
      if (!origin || keys.length === 0) return callback(false);

      const states = keys.map(key => permissions.get(origin, key));
      if (states.includes('block')) return callback(false);
      if (states.every(state => state === 'allow')) return callback(true);

      const asked = keys.filter(key => permissions.get(origin, key) === 'ask');
      requestPermission({ origin, keys: asked, callback });
    });

    if (ses.setPermissionCheckHandler) {
      ses.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) => {
        if (permission === 'clipboard-sanitized-write') return true;
        const origin = normaliseOrigin(requestingOrigin) || originOf(requestingOrigin);
        const keys = permissionKeysFor(permission, details || {});
        if (!origin || keys.length === 0) return false;
        const states = keys.map(key => permissions.get(origin, key));
        /* Only an explicit allow passes a synchronous check. An ask still
           reaches the request handler, which is where the card appears. */
        return states.every(state => state === 'allow');
      });
    }
  }

  /* Incognito is a mode of this window: a fresh in-memory session for every
     page, no history rows, and a new tab so the old session's pages are gone.
     It is offered whether or not an account is signed in. */
  function toggleIncognito(next) {
    const want = typeof next === 'boolean' ? next : !incognito;
    if (want === incognito) return { ok: true, incognito };
    if (want) {
      /* Snapshot by value: the mode may edit its own copies, and those edits
         must not reach the normal profile through a shared object. */
      const copy = value => (typeof structuredClone === 'function'
        ? structuredClone(value)
        : JSON.parse(JSON.stringify(value)));
      normalBookmarks = copy(bookmarksStore);
      normalSettings = copy(settings);
    }
    incognito = want;
    chats.setEphemeral(want);
    passwords.setEnabled(!want).catch(() => {});
    if (!want) downloads.forgetPrivate();
    const previous = incognitoSession;
    incognitoSession = want && session && typeof session.fromPartition === 'function'
      ? session.fromPartition('yoph-incognito-' + Date.now().toString(36))
      : null;
    if (incognitoSession) {
      guardPermissions(incognitoSession);
      downloads.track(incognitoSession, { private: true });
    }
    const fresh = tabs.open('yoph://newtab', { background: true });
    for (const tab of tabs.list().slice()) {
      if (tab.id !== fresh) tabs.close(tab.id);
    }
    tabs.activate(fresh);
    if (previous && previous.clearStorageData) previous.clearStorageData().catch(() => {});
    if (!want && normalBookmarks) {
      bookmarksStore = normalBookmarks;
      settings = normalSettings;
      sidebarOpen = Boolean(settings.sidebar);
      normalBookmarks = null;
      normalSettings = null;
      applyTheme();
      layout();
    }
    if (!want) { chats.refresh().then(() => broadcast()).catch(() => {}); pushSiteSession(); }
    try { win.setTitle(want ? 'Yophuim (Incognito)' : 'Yophuim'); } catch { /* older shells */ }
    broadcast();
    return { ok: true, incognito };
  }

  /* ------------------------------------------------------------- widgets */
  /* The new tab page asks for these: whatever is playing on the computer
     (falling back to a Yophuim tab), and a weather reading for this
     connection's rough location. Neither is stored. */
  let lastAudioId = '';
  let lastAudioAt = 0;

  function audibleTab() {
    for (const tab of tabsState.tabs) {
      const view = tabs.find(tab.id);
      const contents = view && view.webContents;
      if (contents && !contents.isDestroyed() && contents.isCurrentlyAudible && contents.isCurrentlyAudible()) {
        lastAudioId = tab.id;
        lastAudioAt = Date.now();
        return { tab, contents };
      }
    }
    /* Pausing makes a tab stop being audible. Keep its controls for a while
       so the same button can start it again. */
    if (lastAudioId && Date.now() - lastAudioAt < 30 * 60 * 1000) {
      const tab = tabsState.tabs.find(item => item.id === lastAudioId);
      const view = tab && tabs.find(tab.id);
      const contents = view && view.webContents;
      if (contents && !contents.isDestroyed()) return { tab, contents };
      lastAudioId = '';
    }
    return null;
  }

  async function tabMediaInfo() {
    const hit = audibleTab();
    if (!hit) return null;
    let meta = null;
    try {
      meta = await Promise.race([
        hit.contents.executeJavaScript(`(() => {
        const m = navigator.mediaSession && navigator.mediaSession.metadata;
        if (!m) return null;
        const art = Array.isArray(m.artwork) && m.artwork.length ? String(m.artwork[m.artwork.length - 1].src || '') : '';
        const media = document.querySelector('audio, video');
        const state = navigator.mediaSession && navigator.mediaSession.playbackState;
        return { title: String(m.title || ''), artist: String(m.artist || ''), album: String(m.album || ''), art,
          paused: state === 'paused' || Boolean(media && media.paused),
          ended: Boolean(media && media.ended) };
      })()`, true),
        new Promise(resolve => setTimeout(() => resolve(null), 800)),
      ]);
    } catch { /* a page can refuse; the title still helps */ }
    if (meta && meta.ended) { lastAudioId = ''; return null; }
    const audible = hit.contents.isCurrentlyAudible && hit.contents.isCurrentlyAudible();
    if (!meta && !audible) {
      /* A page with a plain audio element has no mediaSession metadata. Keep
         its card while the tab is paused so the play button can bring it back. */
      if (hit.tab && hit.tab.id === lastAudioId) {
        return { title: hit.tab.title || 'Audio', artist: '', album: '', art: '', paused: true };
      }
      lastAudioId = '';
      return null;
    }
    return {
      title: (meta && meta.title) || hit.tab.title || 'Playing',
      artist: (meta && meta.artist) || '',
      album: (meta && meta.album) || '',
      art: (meta && meta.art) || '',
      paused: Boolean(meta && meta.paused),
    };
  }

  async function mediaInfo() {
    if (settings.widgetAudio === false) return null;
    const system = await systemMedia.info();
    if (system && !system.paused) return withCover(system);
    const tab = await tabMediaInfo();
    return withCover(tab || system || null);
  }

  /* The widget draws a cover when there is one. A track the system or the page
     gave no picture for gets a lookup started, and the answer lands on the
     next poll; the page is never made to wait for a search. */
  function withCover(info) {
    if (!info || info.art) return info;
    const known = coverArt.known(info);
    if (known) return { ...info, art: known };
    coverArt.fill(info).catch(() => {});
    return info;
  }

  async function mediaControl(action) {
    const command = action === 'next' || action === 'prev' ? action : 'toggle';
    const system = await systemMedia.info();
    const hit = audibleTab();
    if (system && (!hit || !system.paused)) {
      const result = await systemMedia.control(command);
      if (result.ok) return result;
    }
    if (hit) {
      const keyCode = command === 'next' ? 'MediaNextTrack'
        : command === 'prev' ? 'MediaPreviousTrack' : 'MediaPlayPause';
      hit.contents.sendInputEvent({ type: 'keyDown', keyCode });
      hit.contents.sendInputEvent({ type: 'keyUp', keyCode });
      return { ok: true };
    }
    if (system) return systemMedia.control(command);
    return { ok: false, message: 'Nothing is playing.' };
  }

  /* The installer is a download like any other: it shows in the toolbar with
     its own progress and waits in the downloads menu when it is ready. */
  function downloadStartUpdate() {
    const update = updater.state();
    if (!update.url) return { ok: false, message: 'There is no download for this computer yet.' };
    const running = downloads.list().some(row => row.kind === 'update' && (row.state === 'progress' || row.state === 'paused'));
    if (running) return { ok: true, already: true, message: `Yophuim ${update.version} is already downloading.` };
    const started = downloads.start(update.url, { kind: 'update' });
    if (!started.ok) return started;
    return { ok: true, version: update.version, message: `Downloading Yophuim ${update.version}.` };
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
      incognito,
    }),
    resolve: text => toUrl(text, { engine: settings.engine }),
    /* AI mode on the new tab page: the question replaces the new tab with the
       website's full AI page, so the conversation gets the whole window. */
    openAi: question => {
      const text = String(question || '').trim();
      if (!text) return { ok: false, message: 'Ask something first.' };
      const id = tabs.state().activeId;
      if (!id) return { ok: false, message: 'There is no tab to use.' };
      setSidebar(false);
      tabs.navigate(id, 'https://ai.yoph-platform.com/?ask=' + encodeURIComponent(text));
      return { ok: true, id };
    },
    suggest: text => historyModel.suggest(incognito ? [] : historyList, bookmarksStore.items, text),
    openFind,
    findText: setFindText,
    findStep,
    closeFind,
    zoom: direction => zoomBy(direction),
    setSidebar,
    toggleBookmark,
    moveBookmark,
    addBookmark,
    updateBookmark,
    removeBookmark,
    bookmarkMenu,
    bookmarkItem: id => bookmarksStore.items.find(item => item.id === id && !item.deleted) || null,
    bookmarkList: () => ({
      folders: bookmarksStore.folders,
      items: bookmarksStore.items.filter(item => !item.deleted),
    }),
    openPopover,
    /** The Passwords page can send someone to the account menu's sign-in. */
    openSignIn: () => {
      /* One sign-in, in the only place that can ask for a code or a passkey:
         the site's own page. The session it leaves in its cookie is what
         signs this browser in, so nobody signs in twice. */
      const already = tabs.list().find(tab => String(tab.url || '').startsWith(SIGNIN_URL));
      if (already) {
        tabs.activate(already.id);
        return { ok: true, id: already.id };
      }
      return { ok: true, id: tabs.open(SIGNIN_URL) };
    },
    notify: () => broadcast(),
    updatePopover: patch => (popover ? popover.update(patch) : { ok: false }),
    closePopover: () => (popover ? popover.close() : { ok: false }),
    popoverSize: height => (popover ? popover.size(height) : { ok: false }),
    popoverState: () => (popover ? popover.state() : null),
    history: query => {
      if (incognito) return [];
      const needle = String(query || '').trim().toLowerCase();
      if (!needle) return historyList.slice(0, 300);
      return historyList.filter(row =>
        row.url.toLowerCase().includes(needle) || String(row.title || '').toLowerCase().includes(needle)).slice(0, 300);
    },
    removeHistory: url => {
      if (incognito) return { ok: true };
      historyList = historyModel.remove(historyList, url);
      sync.setHistory(historyList);
      broadcast();
      return { ok: true };
    },
    clearHistory: () => {
      if (incognito) return { ok: true };
      historyList = historyModel.clear();
      sync.setHistory(historyList);
      broadcast();
      return { ok: true };
    },
    signOut,
    toggleIncognito,
    mediaControl,
    setSettings,
    extensionList: () => ({ ok: true, extensions: extensions.list(), available: extensions.available() }),
    extensionPin: payload => extensions.pin(payload && payload.id, payload && payload.pinned !== false),
    extensionEnable: payload => extensions.setEnabled(payload && payload.id, payload && payload.enabled !== false),
    /* Removal takes the extension's storage with it, so it is asked about
       here, once, wherever the order came from. */
    extensionRemove: async id => {
      const row = extensions.list().find(item => item.id === String(id || ''));
      if (!row) return { ok: false, message: 'That extension is not installed.' };
      const asked = await confirmRemove(row.name);
      if (!asked) return { ok: false, cancelled: true, message: 'Nothing was removed.' };
      return extensions.remove(row.id);
    },
    extensionInstall: input => extensions.install(input),
    extensionOptions: id => extensions.options(id),
    extensionStore: id => {
      const row = extensions.list().find(item => item.id === String(id || ''));
      tabs.open(row ? row.store : extensions.storeHome);
      return { ok: true, url: row ? row.store : extensions.storeHome };
    },
    extensionMenu,
    extensionPanel,
    pageData: async () => ({
      topSites: incognito ? [] : historyModel.topSites(historyList, 8),
      bookmarks: bookmarksStore,
      recent: incognito ? [] : historyList.slice(0, 12),
      settings,
      account: account.state(),
      tabs: tabs.describe(),
      update: updater.state(),
      version: app.getVersion(),
      incognito,
      motion,
      passwords: passwords.status(),
      widgets: { audio: await mediaInfo() },
    }),
    downloadList: () => downloads.state(),
    downloadOpen: id => downloads.open(id),
    downloadShow: id => downloads.show(id),
    downloadPause: id => downloads.pause(id),
    downloadResume: id => downloads.resume(id),
    downloadCancel: id => downloads.cancel(id),
    downloadRetry: id => downloads.retry(id),
    downloadRemove: id => downloads.remove(id),
    downloadClear: () => downloads.clear(),
    downloadSeen: () => downloads.seen(),
    downloadFolder: () => downloads.openFolder(),
    downloadStartUpdate,
    listCookies,
    removeCookie,
    clearCookies,
    defaultBrowser: () => ({ ok: true, isDefault: defaultBrowser.isDefault() }),
    setDefaultBrowser: () => defaultBrowser.request(),
    permissionList: () => permissions.list([
      ...(incognito ? [] : historyList.map(row => row.url)),
      ...(bookmarksStore.items || []).map(item => item.url),
    ]),
    permissionSite: origin => permissions.site(origin),
    permissionSet: payload => permissions.set(payload && payload.origin, payload && payload.key, payload && payload.value),
    permissionAnswer: choice => settlePermission(choice),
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
  /* The chrome is our own page, but it is still white until it draws. */
  try { chromeView.setBackgroundColor(pageBackground()); } catch { /* older shells */ }
  chromeView.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  chromeView.webContents.on('before-input-event', shortcut);
  chromeView.webContents.loadFile(path.join(RENDERER, 'index.html'));

  const firstPaint = new Promise(resolve => {
    chromeView.webContents.once('did-finish-load', resolve);
  });

  tabs.attachTo(win);

  /* The extension engine needs the window and the tab strip before it can
     answer chrome.tabs, so it starts here rather than with the other modules.
     Tabs that opened while it was loading are handed over once it is ready,
     and the chrome repaints because their action icons have arrived. */
  extensionsReady = extensions.start().then(started => {
    if (!started) return;
    for (const tab of tabs.list()) {
      const view = tabs.view(tab.id);
      if (view) extensions.tabOpened(view.webContents);
    }
    const active = tabs.activeView();
    if (active) extensions.tabSelected(active.webContents);
    broadcast();
  });

  popover = createPopover({ electron, win, onInput: shortcut, motion: () => motion });
  popover.onClose(() => {
    passwords.cancel();
    if (permissionPrompt) settlePermission('', { close: false });
    send(EVENT, { type: 'popover-closed' });
    showPermissionPrompt();
  });

  /* A click anywhere outside a menu closes it: in the chrome, in a page, or on
     the window itself. The page views report their own clicks through the
     preload, because a view that is not focused still gets the mouse. */
  ipcMain.on('yoph:page-click', () => { if (popover) popover.close(); });
  win.on('blur', () => { if (popover) popover.close(); });

  /* The page preload is the only thing that knows what a login form looks
     like. It asks for the credential for its own origin and reports a submit;
     these routes insist the sender is a real tab and the origin is a bare
     http(s) site. A page cannot reach ipcRenderer, so it cannot spoof either.
     A tab can also host cross-origin sign-in iframes (Apple, for example), so
     the sender frame, not the tab's top URL, owns the origin that asked. */
  function senderOrigin(event) {
    try {
      const frame = event.senderFrame;
      const origin = frame && frame.url ? originOf(frame.url) : '';
      if (origin) return origin;
    } catch { /* frame already gone */ }
    return normaliseOrigin(event.sender.getURL());
  }

  ipcMain.handle('yoph:pm-lookup', (event, payload) => {
    if (!tabs.ownsWebContents(event.sender) || incognito) return { ok: false, credentials: null };
    const sender = senderOrigin(event);
    const asked = normaliseOrigin(payload && payload.origin);
    if (!sender || asked !== sender) return { ok: false, credentials: null };
    return { ok: true, credentials: passwords.lookup(sender) };
  });
  ipcMain.on('yoph:pm-capture', (event, payload) => {
    if (!tabs.ownsWebContents(event.sender) || incognito) return;
    const origin = normaliseOrigin(payload && payload.origin);
    const sender = senderOrigin(event);
    if (!origin || !sender || origin !== sender) return;
    const tabId = tabs.idForWebContents(event.sender);
    if (!tabId) return;
    passwords.capture({
      tabId,
      origin,
      username: String(payload && payload.username || ''),
      password: String(payload && payload.password || ''),
    });
  });
  /* A username-only step (enter the email, then the password on the next
     page) is kept per tab, in the main process, so the password page can
     offer the pair. The page never sees another tab's memory. */
  ipcMain.on('yoph:pm-username', (event, payload) => {
    if (!tabs.ownsWebContents(event.sender) || incognito) return;
    const origin = normaliseOrigin(payload && payload.origin);
    const sender = senderOrigin(event);
    if (!origin || !sender || origin !== sender) return;
    const tabId = tabs.idForWebContents(event.sender);
    if (!tabId) return;
    passwords.rememberUsername({
      tabId,
      origin,
      username: String(payload && payload.username || ''),
    });
  });

  registerActions({
    electron,
    ipcMain,
    context: { tabs, account, sync, ai, chats, popover, passwords, window: win, shell, actions },
  });

  /* -------------------------------------------------------------- restore */
  const last = readJson(paths.session, null) || {};
  const restore = Boolean(settings.restoreSession) && Array.isArray(last.tabs) && last.tabs.length > 0;
  const urls = restore ? last.tabs.filter(url => typeof url === 'string' && url) : [URL_PAGES.newtab];
  const activeIndex = restore ? Math.min(Math.max(0, Number(last.activeIndex) || 0), urls.length - 1) : 0;
  urls.forEach((url, index) => tabs.open(url, { index, background: index !== activeIndex }));

  applyTheme();
  /* With the setting on system, the desktop itself can change under us. */
  if (nativeTheme && typeof nativeTheme.on === 'function') {
    nativeTheme.on('updated', () => { applyTheme(); refreshMotion(); });
  }
  layout();
  win.on('resize', () => { layout(); placeSoon(); });
  win.on('move', placeSoon);
  win.on('maximize', () => { layout(); placeSoon(); });
  win.on('unmaximize', () => { layout(); placeSoon(); });
  /* The screen can fill without the key: the green button, a window manager
     shortcut, or a page that asked for full screen. */
  win.on('enter-full-screen', () => { windowFullscreen = true; syncFullScreen(); });
  win.on('leave-full-screen', () => { windowFullscreen = false; syncFullScreen(); });

  win.on('close', () => {
    closing = true;
    try {
      if (!incognito) {
        writeJson(paths.session, {
          tabs: tabs.list().map(tab => tab.url).filter(url => url && !url.startsWith('yoph://newtab')),
          activeIndex: Math.max(0, tabs.list().findIndex(tab => tab.id === tabsState.activeId)),
        });
      }
      if (boundsTimer) clearTimeout(boundsTimer);
      savePlace();
    } catch { /* a failed save must not stop a close */ }
  });

  win.on('closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  /* ------------------------------------------------------------ downloads */
  if (session && session.defaultSession) {
    downloads.track(session.defaultSession);
    guardPermissions(session.defaultSession);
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
  account.onChange(() => {
    const state = account.state();
    passwords.setSession(state.signedIn, state.username);
    broadcast();
    pushSiteSession();
  });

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

  /* The site's cookie is the second way in, and the way out: a sign-in in a
     tab, or a sign-out there, moves this browser without a reload. */
  if (siteCookies && typeof siteCookies.on === 'function') {
    siteCookies.on('changed', (_event, cookie) => {
      const name = String((cookie && cookie.name) || '');
      if (name === MOTION_COOKIE) refreshMotion();
      if (name !== SESSION_COOKIE) return;
      followSiteSession({ leaveWhenGone: true });
    });
  }
  followSiteSession();
  await refreshMotion();

  if (account.state().signedIn) {
    account.refresh().then(result => {
      if (!result.ok) broadcast();
      else {
        passwords.restore().catch(() => {});
        /* A full sync, not just a pull: work done offline must reach the
           account as soon as the session comes back. */
        sync.sync().then(pulled => {
          if (pulled.changed) refreshFromSync();
          broadcast();
        });
      }
    }).catch(() => {});
  }

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  /* A bookmark made a moment before closing should still reach the account.
     Give the pending write one chance; a failed one must not trap the quit. */
  let flushedOnQuit = false;
  app.on('before-quit', event => {
    if (flushedOnQuit || !account.state().signedIn || !sync.state().dirty) return;
    event.preventDefault();
    flushedOnQuit = true;
    sync.flush().catch(() => {}).finally(() => app.quit());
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
