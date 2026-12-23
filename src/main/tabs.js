/* One WebContentsView per tab, and the small state machine around them.
   The chrome (our own HTML) is a separate view underneath; the page views are
   laid on top of it, below the toolbar and left of the sidebar. */

import { PAGES, fileUrl } from './paths.js';
import { internalName, isInternal, siteName } from '../shared/url.js';
import { cleanText } from '../shared/aicontext.js';
import * as model from '../shared/tabs.js';
import { stepZoom } from '../shared/zoom.js';

export function createTabs({ electron, preloadPage, onState, onOpenExternal, onInput, onAsk, onEmpty, onFind, onNavigate, onTabClosed, onPageFullScreen, onLoaded, background, sessionFor, onTabOpened, onTabSelected, onTabRemoved }) {
  const views = new Map();
  /* A page view is white until its page paints, which flashes a light
     rectangle over a dark window every time a tab opens. Painting the view in
     the shell's colour first makes the wait invisible. */
  let pageColour = typeof background === 'function' ? background : () => '';
  const paint = view => {
    const colour = pageColour();
    if (!colour) return;
    try { view.setBackgroundColor(colour); } catch { /* older shells */ }
  };
  let tabs = [];
  let activeId = null;
  let bounds = { x: 0, y: 0, width: 0, height: 0 };
  let host = null;

  const emit = () => {
    if (onState) {
      onState({
        tabs: tabs.map(tab => ({
          ...tab,
          site: siteName(tab.url),
          secure: String(tab.url).startsWith('https://'),
        })),
        activeId,
      });
    }
  };

  const tabFor = id => model.find(tabs, id);

  function resolve(url) {
    if (isInternal(url)) {
      const name = internalName(url) || 'newtab';
      let search = '';
      let hash = '';
      try {
        const parsed = new URL(String(url));
        search = parsed.search || '';
        hash = parsed.hash || '';
      } catch { /* a bare yoph:// address */ }
      return {
        url: 'yoph://' + name + search + hash,
        file: PAGES[name] || PAGES.newtab,
        internal: name,
        search,
        hash,
      };
    }
    return { url, file: '', internal: '' };
  }

  function loadInto(view, target) {
    if (!target.file) return view.webContents.loadURL(target.url).catch(() => {});
    if (target.search || target.hash) {
      return view.webContents.loadURL(fileUrl(target.file) + (target.search || '') + (target.hash || '')).catch(() => {});
    }
    return view.webContents.loadFile(target.file);
  }

  /* Sizes from a window.open feature string, clamped to something a person can
     use. A popup never gets Node or a preload of ours: it is a web page. */
  function popupWindowOptions(features, session) {
    const number = name => {
      const match = String(features || '').match(new RegExp(name + '\\s*=\\s*(\\d+)', 'i'));
      return match ? Number(match[1]) : 0;
    };
    const width = Math.min(1400, Math.max(320, number('width') || 520));
    const height = Math.min(1200, Math.max(240, number('height') || 640));
    return {
      width,
      height,
      show: true,
      autoHideMenuBar: true,
      parent: host || undefined,
      backgroundColor: pageColour() || undefined,
      webPreferences: {
        session,
        preload: '',
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: true,
        webviewTag: false,
      },
    };
  }

  function attach(view, tab) {
    const contents = view.webContents;

    contents.setWindowOpenHandler(({ url, disposition, features }) => {
      if (url.startsWith('yoph://')) {
        open(url, { background: disposition === 'background-tab' });
        return { action: 'deny' };
      }
      /* A page that asks for a small window (sign-in, a share sheet, a media
         player) gets one, with the opener intact so the page that opened it
         can hear back. Plain window.open() calls and target=_blank links stay
         tabs. */
      if (url === 'about:blank' || (disposition === 'new-window' && String(features || '').trim())) {
        return { action: 'allow', overrideBrowserWindowOptions: popupWindowOptions(features, contents.session) };
      }
      if (/^https?:/i.test(url)) {
        open(url, { background: disposition === 'background-tab' });
        return { action: 'deny' };
      }
      if (onOpenExternal) onOpenExternal(url);
      return { action: 'deny' };
    });

    if (onInput) contents.on('before-input-event', (event, input) => onInput(event, input));
    /* A page asking for the whole screen (a video, a game, a slide deck) takes
       the toolbar with it: the app hides its chrome and puts it back when the
       page lets go. */
    contents.on('enter-html-full-screen', () => { if (onPageFullScreen) onPageFullScreen(tab.id, true); });
    contents.on('leave-html-full-screen', () => { if (onPageFullScreen) onPageFullScreen(tab.id, false); });
    /* Chromium reports every step of a find here: the first search, each
       next/previous move and the final count. The app decides whether the
       chrome should hear it; a background tab's answer is not on screen. */
    contents.on('found-in-page', (_event, result) => {
      if (onFind) onFind(tab.id, result || {});
    });

    /* Ctrl+wheel and a trackpad pinch arrive as a request, not as a change:
       nothing moves unless this handler moves it. */
    contents.on('zoom-changed', (_event, direction) => {
      const current = tabFor(tab.id) || tab;
      setZoom(tab.id, stepZoom(current.zoom, direction));
    });
    /* Chromium keeps zoom per origin, so a page that loads after the level was
       set would come back at 100%. The tab remembers, and says so again. */
    contents.on('did-finish-load', () => {
      const current = tabFor(tab.id);
      if (current && current.zoom) contents.setZoomLevel(current.zoom);
      if (onLoaded) {
        try { onLoaded(tab.id, contents.getURL()); } catch { /* a page hook must not stop the load */ }
      }
    });

    /* One of our own pages must not wander off on its own: a link there is
       handled by the page's click handler, which opens it in a tab. The flag
       is read from the live tab, not the one this view was created with -
       model.update() replaces the object, so a captured copy stops tracking. */
    contents.on('will-navigate', (event, url) => {
      const current = tabFor(tab.id);
      if (current && current.internal && !url.startsWith('file://')) event.preventDefault();
    });

    /* A tab that shows one of our own pages keeps its yoph:// address: the
       file it is really loading is an implementation detail. */
    const shown = raw => {
      const current = tabFor(tab.id);
      return current && current.internal ? current.url : raw;
    };

    const patch = changes => {
      tabs = model.update(tabs, tab.id, changes);
      emit();
    };

    /* A favicon event can arrive before the new document has committed, and
       the icon it carries can still be the page being left. Hold it until the
       load stops, and only apply it if it belongs to the address now showing. */
    let pendingFavicon = null;

    contents.on('page-title-updated', (_event, title) => patch({ title: String(title || '').slice(0, 300) }));
    contents.on('did-start-loading', () => {
      pendingFavicon = null;
      patch({ loading: true, favicon: '' });
    });
    contents.on('did-stop-loading', () => {
      const currentUrl = contents.getURL() || tab.url;
      const icon = pendingFavicon && pendingFavicon.url === currentUrl ? pendingFavicon.icon : '';
      pendingFavicon = null;
      patch({
        loading: false,
        favicon: icon,
        canGoBack: contents.navigationHistory ? contents.navigationHistory.canGoBack() : contents.canGoBack(),
        canGoForward: contents.navigationHistory ? contents.navigationHistory.canGoForward() : contents.canGoForward(),
        url: shown(currentUrl),
      });
    });
    contents.on('did-navigate', (_event, url) => {
      pendingFavicon = null;
      patch({
        url: shown(url),
        /* The old page's icon does not belong to the new address. Clear it
           until this page reports its own. */
        favicon: '',
        canGoBack: contents.navigationHistory ? contents.navigationHistory.canGoBack() : contents.canGoBack(),
        canGoForward: contents.navigationHistory ? contents.navigationHistory.canGoForward() : contents.canGoForward(),
      });
      if (onNavigate) onNavigate(tab.id, url);
    });
    contents.on('did-navigate-in-page', (_event, url) => {
      patch({ url });
      if (onNavigate) onNavigate(tab.id, url);
    });
    contents.on('page-favicon-updated', (_event, icons) => {
      if (!Array.isArray(icons) || !icons.length) return;
      /* Electron normally reports absolute URLs, but resolving against the
         page also copes with a relative icon and with data: URLs. */
      let icon = String(icons[icons.length - 1] || '');
      try { icon = new URL(icon, contents.getURL()).href; } catch { /* keep the raw value */ }
      if (!icon) return;
      pendingFavicon = { url: contents.getURL(), icon };
      if (!contents.isLoading()) patch({ favicon: icon });
    });
    contents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      patch({ loading: false, failed: { code, description, url } });
    });
    contents.on('render-process-gone', () => patch({ loading: false, crashed: true }));
    contents.on('context-menu', (_event, params) => {
      if (electron.Menu && electron.Menu.buildFromTemplate) {
        const items = [];
        if (params.linkURL) {
          items.push({ label: 'Open link in new tab', click: () => open(params.linkURL, { background: true }) });
          items.push({ label: 'Copy link address', click: () => electron.clipboard.writeText(params.linkURL) });
          items.push({ type: 'separator' });
        }
        if (params.isEditable) {
          items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' }, { role: 'selectAll' });
        } else if (params.selectionText) {
          items.push({ role: 'copy' }, { type: 'separator' });
          items.push({
            label: 'Ask Yoph about this',
            click: () => { if (onAsk) onAsk(String(params.selectionText || '').trim()); },
          });
        }
        items.push(
          { label: 'Zoom in', click: () => setZoom(tab.id, stepZoom((tabFor(tab.id) || tab).zoom, 'in')) },
          { label: 'Zoom out', click: () => setZoom(tab.id, stepZoom((tabFor(tab.id) || tab).zoom, 'out')) },
          { label: 'Reset zoom', click: () => setZoom(tab.id, 0) },
          { type: 'separator' },
          { label: 'Back', enabled: contents.canGoBack(), click: () => contents.navigationHistory.goBack() },
          { label: 'Forward', enabled: contents.canGoForward(), click: () => contents.navigationHistory.goForward() },
          { label: 'Reload', click: () => contents.reload() },
        );
        electron.Menu.buildFromTemplate(items).popup({ window: host });
      }
    });
  }

  function place(view) {
    view.setBounds(bounds);
    view.setVisible(true);
  }

  function open(url, { index = null, background = false } = {}) {
    const target = resolve(url);
    const tab = { ...model.makeTab({ url: target.url }), internal: target.internal };
    tabs = model.insert(tabs, tab, { index });
    const view = new electron.WebContentsView({
      webPreferences: {
        preload: preloadPage,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: true,
        spellcheck: true,
        webviewTag: false,
        ...(sessionFor && sessionFor() ? { session: sessionFor() } : {}),
      },
    });
    views.set(tab.id, view);
    paint(view);
    attach(view, tab);
    if (host) host.contentView.addChildView(view);
    place(view);
    if (onTabOpened) onTabOpened(view.webContents);
    loadInto(view, target);
    if (!background) activate(tab.id);
    else {
      view.setVisible(false);
      emit();
    }
    return tab.id;
  }

  function activate(id) {
    if (!views.has(id)) return;
    activeId = id;
    for (const [otherId, view] of views) {
      if (otherId === id) place(view);
      else view.setVisible(false);
    }
    const view = views.get(id);
    view.webContents.focus();
    if (onTabSelected) onTabSelected(view.webContents);
    emit();
  }

  function close(id) {
    const view = views.get(id);
    if (!view) return null;
    views.delete(id);
    if (host) host.contentView.removeChildView(view);
    if (onTabRemoved) onTabRemoved(view.webContents);
    if (onTabClosed) onTabClosed(id);
    const result = model.remove(tabs, id, activeId);
    tabs = result.tabs;
    try { view.webContents.close(); } catch { /* already gone */ }
    if (result.nextActiveId && result.nextActiveId !== activeId) activate(result.nextActiveId);
    else if (!result.nextActiveId) activeId = null;
    emit();
    /* The last tab closing closes the window, the way a browser does: an
       empty window with no way back to a page is not a place to be. */
    if (tabs.length === 0 && onEmpty) onEmpty();
    return result.nextActiveId;
  }

  function setZoom(id, level) {
    const view = views.get(id);
    const tab = tabFor(id);
    if (!view || !tab) return null;
    view.webContents.setZoomLevel(level);
    tabs = model.update(tabs, id, { zoom: level });
    emit();
    return level;
  }

  function navigate(id, url) {
    const view = views.get(id);
    if (!view) return;
    const target = resolve(url);
    const tab = tabFor(id);
    if (tab) {
      tab.internal = target.internal;
      tab.url = target.url;
    }
    loadInto(view, target);
  }

  function act(id, action) {
    const view = views.get(id || activeId);
    if (!view) return;
    const contents = view.webContents;
    const history = contents.navigationHistory;
    if (action === 'back' && history && history.canGoBack()) history.goBack();
    else if (action === 'forward' && history && history.canGoForward()) history.goForward();
    else if (action === 'reload') contents.reload();
    else if (action === 'hard') contents.reloadIgnoringCache();
    else if (action === 'stop') contents.stop();
  }

  /* Find in page belongs to one tab's webContents. Starting a search replaces
     the previous one, so a query typed over another never leaves two
     highlights behind; findNext walks the matches of the search already
     running. Closing clears the selection as well as the highlights. */
  function findInPage(id, text, { forward = true, findNext = false } = {}) {
    const view = views.get(id || activeId);
    const contents = view && view.webContents;
    const query = String(text || '');
    if (!contents || typeof contents.findInPage !== 'function') return null;
    if (!query) {
      stopFind(id);
      return null;
    }
    return contents.findInPage(query, { forward: Boolean(forward), findNext: Boolean(findNext) });
  }

  function stopFind(id) {
    const view = views.get(id || activeId);
    const contents = view && view.webContents;
    if (contents && typeof contents.stopFindInPage === 'function') contents.stopFindInPage('clearSelection');
  }

  /* A page that measured itself once keeps the width it was loaded at unless it
     hears that the window moved under it. This is the cheapest way to say so
     without reloading anything. */
  function reflow() {
    const view = views.get(activeId);
    const contents = view && view.webContents;
    if (!contents || typeof contents.executeJavaScript !== 'function') return;
    if (!/^https?:/i.test(String(contents.getURL() || ''))) return;
    try {
      contents.executeJavaScript('window.dispatchEvent(new Event("resize"))').catch(() => {});
    } catch { /* the page has gone away */ }
  }

  /* The text of a page, for the assistant. innerText is what a person sees:
     it leaves out markup, <script> and <style> bodies, and it does not run
     anything. Our own pages are skipped - they are the browser, not a site. */
  const EXTRACT_TEXT = '(() => { try { return document.body ? document.body.innerText : ""; } catch (_) { return ""; } })()';

  async function readText(id) {
    const tab = tabFor(id || activeId);
    const view = views.get(id || activeId);
    if (!tab || !view) return { ok: false, message: 'That tab is gone.' };
    const url = String(view.webContents.getURL() || tab.url || '');
    if (!/^https?:/i.test(url)) {
      return { ok: false, message: 'That tab is one of the browser\'s own pages, so it has no page text.' };
    }
    let raw = '';
    try {
      raw = await view.webContents.executeJavaScript(EXTRACT_TEXT, true);
    } catch {
      return { ok: false, message: 'That page did not let the browser read it.' };
    }
    const body = cleanText(raw);
    if (!body) return { ok: false, message: 'That page has no readable text.' };
    return { ok: true, url, title: tab.title || '', text: body };
  }

  /* Run a small script in every open page on one origin. Used to hand a new
     session to the suite and Yoph Search without asking the reader to reload. */
  function runOnSite(origin, code) {
    for (const view of views.values()) {
      const contents = view.webContents;
      if (!contents || typeof contents.executeJavaScript !== 'function') continue;
      const url = String(contents.getURL() || '');
      if (!url.startsWith(origin)) continue;
      contents.executeJavaScript(code, true).catch(() => {});
    }
  }

  function setBounds(rect) {
    const changed = !bounds || rect.width !== bounds.width || rect.height !== bounds.height;
    bounds = rect;
    for (const [id, view] of views) {
      view.setBounds(rect);
      if (id !== activeId) view.setVisible(false);
    }
    if (changed) reflow();
  }

  function attachTo(win) {
    host = win;
    for (const view of views.values()) win.contentView.addChildView(view);
  }

  return {
    open,
    close,
    activate,
    navigate,
    act,
    setZoom,
    /** The shell's theme changed: every page, open or not, follows it. */
    setBackground: colour => {
      pageColour = () => String(colour || '');
      for (const view of views.values()) paint(view);
    },
    setBounds,
    attachTo,
    state: () => ({ tabs, activeId }),
    list: () => tabs,
    view: id => views.get(id),
    activeView: () => views.get(activeId),
    step: direction => {
      const id = model.step(tabs, activeId, direction);
      if (id) activate(id);
      return id;
    },
    byNumber: number => {
      const id = model.byNumber(tabs, number);
      if (id) activate(id);
      return id;
    },
    move: (id, index) => {
      tabs = model.move(tabs, id, index);
      emit();
    },
    patch: (id, changes) => {
      tabs = model.update(tabs, id, changes);
      emit();
    },
    find: id => views.get(id) || null,
    findInPage,
    stopFind,
    describe: () => model.describe(tabs, activeId),
    readText,
    runOnSite,
    send: (id, channel, payload) => {
      const view = views.get(id);
      if (!view || view.webContents.isDestroyed()) return false;
      view.webContents.send(channel, payload);
      return true;
    },
    sendAll: (channel, payload) => {
      for (const view of views.values()) {
        if (!view.webContents.isDestroyed()) view.webContents.send(channel, payload);
      }
    },
    /** Only a real tab may report a login; the chrome and the menus may not. */
    ownsWebContents: contents => {
      if (!contents) return false;
      for (const view of views.values()) {
        if (view.webContents === contents) return true;
      }
      return false;
    },
    idForWebContents: contents => {
      for (const [id, view] of views) {
        if (view.webContents === contents) return id;
      }
      return null;
    },
    /** The chrome tells us the strip width so a dropped tab lands where it looks. */
    fileUrlFor: name => fileUrl(PAGES[name] || PAGES.newtab),
  };
}
