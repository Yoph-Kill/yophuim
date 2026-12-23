/* Just enough Electron to boot the app in Node: a window, views with a
   webContents that records what it was asked to load, an IPC registry and a
   safeStorage that is honest about having no keyring. */

import { EventEmitter } from 'node:events';

class FakeWebContents extends EventEmitter {
  constructor() {
    super();
    this.loaded = [];
    this.sent = [];
    this.url = '';
    this.loading = false;
    this.destroyed = false;
    this.windowOpenHandler = null;
    this.zoomLevel = 0;
    this.findCalls = [];
    this.stopFindCalls = [];
    this.scripts = [];
    this.navigationHistory = {
      canGoBack: () => false,
      canGoForward: () => false,
      goBack() {},
      goForward() {},
    };
  }

  loadFile(file) {
    this.loaded.push({ kind: 'file', value: file });
    this.url = 'file://' + file;
    this.loading = true;
    queueMicrotask(() => {
      if (this.destroyed) return;
      this.loading = false;
      this.emit('did-finish-load');
      this.emit('did-stop-loading');
    });
    return Promise.resolve();
  }

  loadURL(url) {
    this.loaded.push({ kind: 'url', value: url });
    this.url = url;
    this.loading = true;
    queueMicrotask(() => {
      if (this.destroyed) return;
      this.loading = false;
      this.emit('did-finish-load');
      this.emit('did-navigate', {}, url);
      this.emit('did-stop-loading');
    });
    return Promise.resolve();
  }

  setWindowOpenHandler(handler) {
    this.windowOpenHandler = handler;
  }

  setZoomLevel(level) {
    this.zoomLevel = Number(level) || 0;
  }

  getZoomLevel() {
    return this.zoomLevel;
  }

  /* Find in page: the fake records the request and returns an id, the way
     Electron does. A test drives the answer by emitting 'found-in-page'. */
  findInPage(text, options = {}) {
    this.findCalls.push({ text: String(text), options: { ...options } });
    return this.findCalls.length;
  }

  stopFindInPage(action) {
    this.stopFindCalls.push(String(action));
  }

  emitFound(result) {
    this.emit('found-in-page', {}, result);
  }


  send(channel, payload) {
    this.sent.push({ channel, payload });
  }

  /* The app hands a session to open site tabs by running a line of script in
     them; a test can read what it would have run. */
  executeJavaScript(code) {
    this.scripts.push(String(code));
    return Promise.resolve(undefined);
  }

  getURL() {
    return this.url;
  }

  isLoading() {
    return Boolean(this.loading);
  }

  focus() {}

  isDestroyed() {
    return this.destroyed;
  }

  close() {
    this.destroyed = true;
  }

  reload() {}

  reloadIgnoringCache() {}

  stop() {}

  openDevTools() {}
}

class FakeView {
  constructor(options = {}) {
    this.options = options;
    this.bounds = null;
    this.visible = true;
    this.background = '';
    this.webContents = new FakeWebContents();
  }

  setBackgroundColor(colour) {
    this.background = String(colour);
  }

  setBounds(rect) {
    this.bounds = rect;
  }

  setVisible(value) {
    this.visible = value;
  }

  isVisible() {
    return this.visible;
  }
}

class FakeContentView {
  constructor() {
    this.children = [];
  }

  /* Electron moves a child that is already there to the top; the fake has to
     do the same or the order tests would pass for the wrong reason. */
  addChildView(view) {
    this.children = this.children.filter(child => child !== view);
    this.children.push(view);
  }

  removeChildView(view) {
    this.children = this.children.filter(child => child !== view);
  }
}

class FakeWindow extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
    this.contentView = new FakeContentView();
    this.shown = false;
    this.destroyed = false;
    this.maximised = false;
    this.fullscreen = false;
    this.bounds = {
      x: Number.isFinite(options.x) ? options.x : 0,
      y: Number.isFinite(options.y) ? options.y : 0,
      width: options.width || 1280,
      height: options.height || 840,
    };
  }

  getContentSize() {
    return [this.bounds.width, this.bounds.height];
  }

  getBounds() {
    return this.bounds;
  }

  /* Electron reports the size a maximised or full screen window goes back to.
     The fake remembers the rectangle it had before either happened. */
  getNormalBounds() {
    return this.normalBounds || this.bounds;
  }

  show() {
    this.shown = true;
  }

  isDestroyed() {
    return this.destroyed;
  }

  isMaximized() {
    return this.maximised;
  }

  maximize() {
    this.normalBounds = this.normalBounds || this.bounds;
    this.maximised = true;
  }

  /* The real window announces both changes the way a window manager does, so
     code that listens for them is exercised here too. */
  setFullScreen(value) {
    const want = Boolean(value);
    if (this.fullscreen === want) return;
    if (want) this.normalBounds = this.bounds;
    this.fullscreen = want;
    this.emit(want ? 'enter-full-screen' : 'leave-full-screen');
    if (!want) this.normalBounds = null;
  }

  isFullScreen() {
    return Boolean(this.fullscreen);
  }

  unmaximize() {
    this.maximised = false;
    this.normalBounds = null;
  }

  minimize() {}

  restore() {}

  focus() {}

  close() {
    this.emit('close');
    this.destroyed = true;
    this.emit('closed');
  }
}

/** A cookie jar that behaves like Electron's: get() filters, remove() matches
    the url's host and the name, nothing else is touched, and every write is
    announced the way the real jar announces it. */
export function createCookieJar(seed = []) {
  const jar = seed.map(cookie => ({ ...cookie }));
  const events = new EventEmitter();
  const hostOf = url => {
    try { return new URL(url).hostname; } catch { return ''; }
  };
  return {
    jar,
    on: (name, listener) => { events.on(name, listener); return jar; },
    off: (name, listener) => { events.off(name, listener); return jar; },
    async get(filter = {}) {
      return jar.filter(cookie => {
        if (filter.name && cookie.name !== filter.name) return false;
        if (filter.domain && cookie.domain !== filter.domain) return false;
        return true;
      });
    },
    async remove(url, name) {
      const host = hostOf(url);
      let removed = null;
      for (let i = jar.length - 1; i >= 0; i -= 1) {
        const domain = String(jar[i].domain || '').replace(/^\./, '');
        if (jar[i].name === name && domain === host) removed = jar.splice(i, 1)[0];
      }
      if (removed) events.emit('changed', {}, removed, 'explicit', true);
    },
    /* A write replaces the cookie with the same name, domain and path, the way
       a real jar does; pushing a second one would leave the first answering. */
    async set(cookie) {
      const domain = String(cookie.domain || '').replace(/^\./, '');
      const at = jar.findIndex(existing => existing.name === cookie.name
        && String(existing.domain || '').replace(/^\./, '') === domain
        && (existing.path || '/') === (cookie.path || '/'));
      if (at >= 0) jar[at] = { ...jar[at], ...cookie };
      else jar.push({ ...cookie });
      events.emit('changed', {}, { ...cookie }, 'explicit', at >= 0);
    },
  };
}

export function createFakeElectron({ userData = '/tmp/yophuim-test', version = '0.1.0' } = {}) {
  const handlers = new Map();
  const app = new EventEmitter();

  Object.assign(app, {
    name: '',
    packaged: false,
    setName(name) { this.name = name; },
    getPath() { return userData; },
    getVersion() { return version; },
    get isPackaged() { return this.packaged; },
    whenReady: () => Promise.resolve(),
    quit() { this.quitCalled = true; },
    requestSingleInstanceLock: () => true,
    setAppUserModelId() {},
  });

  const sent = new Map();
  const ipcMain = {
    handlers,
    sent,
    handle(channel, handler) { handlers.set(channel, handler); },
    on(channel, listener) {
      if (!sent.has(channel)) sent.set(channel, []);
      sent.get(channel).push(listener);
    },
    emit(channel, ...args) {
      for (const listener of sent.get(channel) || []) listener({}, ...args);
    },
    invoke(channel, payload, sender = { id: 1 }) {
      const handler = handlers.get(channel);
      if (!handler) return Promise.reject(new Error('no handler for ' + channel));
      const event = { sender: { id: 1, getURL: () => 'file:///app/src/renderer/index.html', ...sender } };
      return handler(event, payload);
    },
  };

  const electron = {
    app,
    ipcMain,
    BaseWindow: FakeWindow,
    BrowserWindow: FakeWindow,
    WebContentsView: FakeView,
    safeStorage: { isEncryptionAvailable: () => false },
    shell: {
      opened: [],
      openExternal(url) { this.opened.push(url); return Promise.resolve(); },
      showItemInFolder(path) { this.shown = path; },
      openPath(path) { this.openedPaths = [...(this.openedPaths || []), path]; return Promise.resolve(''); },
    },
    clipboard: { writeText() {} },
    Menu: { buildFromTemplate: items => ({ items, popup() {} }), setApplicationMenu() {} },
    session: {
      defaultSession: Object.assign(new EventEmitter(), {
        cookies: createCookieJar(),
        downloads: [],
        downloadURL(url) { this.downloads.push(url); },
      }),
    },
    nativeTheme: {
      shouldUseDarkColors: false,
      shouldUseReducedMotion: false,
      themeSource: 'system',
      listeners: [],
      on(name, handler) { if (name === 'updated') this.listeners.push(handler); },
    },
    /* One 1920x1080 screen with a taskbar along the bottom, which is enough
       for the placement rules to have something real to work with. */
    screen: {
      displays: [{ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }],
      getAllDisplays() { return this.displays; },
      getPrimaryDisplay() { return this.displays[0]; },
    },
  };
  electron.session.defaultSession.setPermissionRequestHandler = () => {};

  return { electron, app, ipcMain, handlers, FakeWindow, FakeView, userData };
}
