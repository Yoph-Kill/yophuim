/* The chrome's behaviour. It owns no state of its own beyond what is on
   screen: every change goes through window.yoph.invoke and comes back as a
   fresh state object. Menus that hang over the page are drawn by a separate
   view (see popover.js); this file only says where and what. */

const $ = id => document.getElementById(id);
const displayUrl = url => {
  const text = String(url || '');
  return text === 'yoph://newtab' ? '' : text;
};
const invoke = (type, payload = {}) => window.yoph.invoke(type, payload);

/* Every glyph comes from icons.js (Material Symbols); the assistant keeps its
   own sparkle. A button remembers which glyph it holds, so a re-render that
   asks for the same one costs nothing and a change of mind still lands: the
   reload button has to become a stop sign while a page loads. */
const setIcon = (node, name) => {
  if (!node || node.dataset.icon === name) return;
  node.dataset.icon = name;
  node.innerHTML = iconSvg(name);
};

let state = null;
let thinking = false;
let suggest = [];
let suggestAt = -1;
let suggestTimer = null;
let omniboxEditing = false;
let toastTimer = null;
let popoverFor = '';

/* A state broadcast can arrive in the middle of a pointer drag. Rebuilding the
   strip then would leave the old captured node as a moving copy and draw a
   fresh one at the old place, so renders wait until the drag ends. */
let drag = null;
let bookmarkDrag = null;
let bookmarkDraggedAt = 0;
let tabsDirty = false;
let bookmarksDirty = false;

/* The tabs the strip has drawn before, so a new one can be told from a moved
   one. A tab keeps its fade for a moment after it first appears, because the
   strip is redrawn the instant the page says its title, and the redraw
   replaces the node mid-animation. */
const TAB_ENTER_MS = 260;
let knownTabs = new Map();
/* The sidebar's list of conversations, drawn in place of the thread. */
let pickerOpen = false;
let pickerChats = [];
/* The new-tab button riding the last tab while the strip moves. */
let plusFrame = 0;
let clipTimer = 0;

/* ---------------------------------------------------------------- animation */
/* Movement is a courtesy, not a feature: with Reduce motion on (the website's
   Settings page, or the desktop's own setting) every slide below is skipped
   and the pieces are simply in their new places. */
const motionReduced = () => document.documentElement.dataset.motion === 'reduced';

/** Where each of these nodes is now, by id, so a rebuild can slide from it. */
function leftsOf(host, selector) {
  const places = new Map();
  for (const node of host.querySelectorAll(selector)) {
    if (node.dataset.id) places.set(node.dataset.id, node.getBoundingClientRect().left);
  }
  return places;
}

/** Slide every node that moved from where it was to where it is now. */
function settle(host, selector, from) {
  if (!from || from.size === 0 || motionReduced()) return;
  let moved = false;
  for (const node of host.querySelectorAll(selector)) {
    const was = from.get(node.dataset.id);
    if (was === undefined) continue;
    const dx = was - node.getBoundingClientRect().left;
    if (Math.abs(dx) < 0.5) continue;
    lift(node, node.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], {
      duration: 180, easing: 'cubic-bezier(.2, .7, .3, 1)',
    }));
    moved = true;
  }
  if (moved) followPlus();
}

/* A tab on its way to a new place travels over its neighbours. Left at the
   bottom of the row, the close button of the tab it passes would cut it in
   half: the button is drawn on top of everything in the strip. */
function lift(node, anim) {
  node.classList.add('moving');
  const done = () => node.classList.remove('moving');
  anim.finished.then(done, done);
}

/** One piece slides from where the pointer let it go into the place it takes. */
function slideFrom(node, was) {
  if (!node || !was || motionReduced()) return;
  const now = node.getBoundingClientRect();
  const dx = was.left - now.left;
  const dy = was.top - now.top;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
  lift(node, node.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], {
    duration: 180, easing: 'cubic-bezier(.2, .7, .3, 1)',
  }));
  if (node.closest('#tabs')) {
    unclip();
    followPlus();
  }
}

/* The strip clips its own tabs, which is right for a row that fits and wrong
   for one sliding out of the box on its way to a new place. */
function unclip() {
  const host = $('tabs');
  if (!host) return;
  host.classList.add('sliding');
  clearTimeout(clipTimer);
  clipTimer = setTimeout(() => host.classList.remove('sliding'), 280);
}

/* The new-tab button is drawn after the tabs, so a tab that slides out to the
   right is cut off by it and one that slides back is covered by it. The button
   rides the right edge of the furthest tab until the strip is still again.
   `skip` is the tab under the pointer: it follows the hand, so the button
   follows the last tab that is not being dragged. */
function followPlus(skip) {
  const host = $('tabs');
  const plus = $('newtab');
  if (!host || !plus) return;
  if (plusFrame) cancelAnimationFrame(plusFrame);
  const started = performance.now();
  const step = () => {
    plusFrame = 0;
    const rest = [...host.children].filter(node => node !== skip);
    const last = rest[rest.length - 1];
    const box = host.getBoundingClientRect();
    const right = last ? last.getBoundingClientRect().right : box.right;
    /* Only to the right: a tab on its way out is the one that would be
       covered, and a button that drifts left would leave a hole behind it. */
    const dx = Math.max(0, right - box.right);
    plus.style.transform = dx < 0.5 ? '' : `translateX(${dx}px)`;
    /* Longer than the 180ms slide, so a strip still laying out is caught. */
    if (performance.now() - started < 320) plusFrame = requestAnimationFrame(step);
    else plus.style.transform = '';
  };
  step();
}

/* ---------------------------------------------------------------- rendering */
function render() {
  if (!state) return;
  const { layout, settings, account, bookmarks } = state;

  if (window.yophTheme) window.yophTheme.apply(settings.theme);
  document.documentElement.dataset.platform = window.yoph.platform;
  document.documentElement.dataset.motion = state.motion === 'reduced' ? 'reduced' : 'full';

  $('win-controls').hidden = window.yoph.platform === 'darwin';
  $('bookmarks').hidden = !settings.bookmarksBar;
  document.body.classList.toggle('has-bookmarks', Boolean(settings.bookmarksBar));
  document.documentElement.style.setProperty('--bookmarks-h', settings.bookmarksBar ? '30px' : '0px');

  renderTabs();
  renderToolbar();
  renderExtensions();
  /* A tab that came to the front may have its own version of an action
     (a per-tab badge, a per-tab popup), so the buttons are asked again. */
  if (actionsForTab !== state.activeId) {
    actionsForTab = state.activeId;
    refreshActions();
  }
  renderFind(layout.find);
  renderBookmarks(bookmarks);
  renderSidebar(layout.sidebar);
  renderAvatar(account);
  renderDownloads(state.downloads);
  paintSideGreeting();
  renderUpdateDot();
}

/* The find bar is a row in the chrome, so the page view starts below it. The
   main process owns the height; the renderer only says whether it is open. */
function renderFind(open) {
  $('find').hidden = !open;
  document.body.classList.toggle('has-find', Boolean(open));
  document.documentElement.style.setProperty('--find-h', open ? '40px' : '0px');
  if (!open && document.activeElement && document.activeElement.id === 'find-input') $('find-input').blur();
  paintFindButtons();
}

function paintFindButtons() {
  const empty = !$('find-input').value;
  $('find-prev').disabled = empty;
  $('find-next').disabled = empty;
}

/* Chromium reports the active match and the total. With no match the bar says
   0/0 rather than keeping the last count, which would look like an answer. */
function paintFindCount(result) {
  const count = $('find-count');
  if (!$('find-input').value) {
    count.textContent = '';
    count.classList.remove('none');
    return;
  }
  const matches = Number(result.matches) || 0;
  const active = Math.max(0, Math.min(Number(result.active) || 0, matches));
  count.textContent = matches ? `${active}/${matches}` : '0/0';
  count.classList.toggle('none', matches === 0);
}

function renderTabs() {
  if (drag) {
    tabsDirty = true;
    return;
  }
  tabsDirty = false;
  const host = $('tabs');
  /* Measured before the rebuild, so a tab caught mid-slide carries on from
     where it is instead of jumping to the end of the slide. */
  const from = leftsOf(host, '.tab');
  host.textContent = '';
  for (const tab of state.tabs) {
    const el = document.createElement('div');
    const first = knownTabs.get(tab.id);
    const fresh = first === undefined || Date.now() - first < TAB_ENTER_MS;
    el.className = 'tab' + (tab.id === state.activeId ? ' active' : '') + (tab.loading ? ' loading' : '')
      + (fresh ? ' enter' : '');
    el.dataset.id = tab.id;
    el.draggable = false;
    el.setAttribute('role', 'tab');
    el.setAttribute('aria-selected', tab.id === state.activeId ? 'true' : 'false');

    const favicon = document.createElement('span');
    favicon.className = 'favicon';
    const internal = String(tab.url).startsWith('yoph://');
    const src = tab.favicon && /^(https?|data|file):/.test(tab.favicon) ? tab.favicon
      : internal ? '../../assets/icon-32.png' : '';
    if (src) {
      const img = document.createElement('img');
      img.src = src;
      img.alt = '';
      img.draggable = false;
      img.onerror = () => { img.remove(); if (!internal) favicon.textContent = (tab.site || '?')[0].toUpperCase(); };
      favicon.append(img);
    } else if (!tab.loading) {
      favicon.textContent = (tab.site || '?').slice(0, 1).toUpperCase();
    }

    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = tab.title || tab.url || 'New tab';

    const close = document.createElement('button');
    close.className = 'close';
    close.title = 'Close tab (Ctrl+W)';
    close.setAttribute('aria-label', 'Close tab');
    close.innerHTML = iconSvg('close', 10);
    close.addEventListener('click', event => {
      event.stopPropagation();
      invoke('tab.close', { id: tab.id });
    });

    el.append(favicon, title, close);
    el.title = tab.title ? `${tab.title}\n${tab.url}` : tab.url;
    el.addEventListener('click', () => invoke('tab.activate', { id: tab.id }));
    el.addEventListener('auxclick', event => {
      if (event.button === 1) invoke('tab.close', { id: tab.id });
    });
    host.append(el);
  }
  knownTabs = new Map(state.tabs.map(tab => [tab.id, knownTabs.get(tab.id) ?? Date.now()]));
  settle(host, '.tab', from);
}

function renderToolbar() {
  const tab = state.tabs.find(item => item.id === state.activeId);
  $('back').disabled = !(tab && tab.canGoBack);
  $('forward').disabled = !(tab && tab.canGoForward);
  setIcon($('back'), 'back');
  setIcon($('forward'), 'forward');
  setIcon($('reload'), tab && tab.loading ? 'stop' : 'reload');
  setIcon($('home'), 'home');
  setIcon($('star'), 'star');
  setIcon($('ai-btn'), 'sparkle');
  setIcon($('extensions'), 'extension');
  setIcon($('downloads'), 'download');
  setIcon($('find-glyph'), 'search');
  setIcon($('find-prev'), 'expand');
  setIcon($('find-next'), 'expand');
  setIcon($('find-close'), 'close');
  setIcon($('side-close'), 'close');
  setIcon($('side-send'), 'send');
  setIcon($('chat-new'), 'plus');
  setIcon($('chat-pick'), pickerOpen ? 'back' : 'chats');
  $('chat-pick').title = pickerOpen ? 'Back to the chat' : 'Your chats';
  $('chat-pick').setAttribute('aria-label', $('chat-pick').title);
  setIcon($('side-mark'), 'sparkle');
  setIcon($('win-min'), 'minus');
  setIcon($('win-max'), 'maximise');
  setIcon($('win-close'), 'close');

  /* The zoom chip only exists while the page is not at 100%: it is the way
     back without knowing the shortcut. It is judged by the percentage on
     screen, not by the level, so a level that rounds to 100% shows nothing. */
  const zoom = Number(tab && tab.zoom) || 0;
  const percent = Math.round(Math.pow(1.2, zoom) * 100);
  const chip = $('zoom');
  chip.hidden = percent === 100;
  chip.textContent = percent === 100 ? '' : percent + '%';

  const starred = Boolean(state.bookmarked);
  setIcon($('star'), starred ? 'starFilled' : 'star');
  $('star').classList.toggle('on', starred);
  $('star').setAttribute('aria-pressed', starred ? 'true' : 'false');
  $('star').title = starred ? 'Remove bookmark (Ctrl+D)' : 'Bookmark this page (Ctrl+D)';
  /* A page with no address the account can keep has nothing to star: the
     button is not there to be pressed and then refused. */
  $('star').hidden = !(tab && /^https?:\/\//i.test(String(tab.url || '')));
  $('ai-btn').classList.toggle('on', Boolean(state.layout.sidebar));

  const input = $('omnibox');
  if (!omniboxEditing) input.value = tab ? displayUrl(tab.url) : '';
  const icon = $('omni-icon');
  const url = String((tab && tab.url) || '');
  const secure = url.startsWith('https://');
  const insecure = url.startsWith('http://');
  icon.innerHTML = secure ? iconSvg('lock', 14)
    : insecure ? iconSvg('warning', 14)
    : url.startsWith('yoph://') ? iconSvg('page', 14)
    : iconSvg('search', 14);
  icon.classList.toggle('warn', insecure);
  icon.title = insecure ? 'Not secure · Site permissions' : 'Site permissions';
  icon.setAttribute('aria-label', icon.title);
}

/* ------------------------------------------------------------ extensions */
/* Two things stand for extensions in the toolbar: the pinned ones, as their
   own icons, and the puzzle button that holds everyone else. What a pinned
   icon looks like right now - title, badge, and which tab's version of it -
   comes from the library that runs them; which extensions are pinned comes
   from the main process. Neither is cached across a restart here. */
const pinnedButtons = new Map();
let actionsForTab = null;
let actionsTimer = 0;

const badgeColour = value => {
  if (Array.isArray(value) && value.length >= 3) {
    const [r, g, b, a] = value;
    return `rgba(${Number(r) || 0},${Number(g) || 0},${Number(b) || 0},${a == null ? 1 : a})`;
  }
  return typeof value === 'string' ? value : '';
};

function pinnedButton(id) {
  let button = pinnedButtons.get(id);
  if (button) return button;
  button = document.createElement('button');
  button.type = 'button';
  button.className = 'ext-action';
  button.dataset.id = id;
  button.innerHTML = '<img alt=""><span class="badge"></span>';
  /* The library draws an action icon from its own route; an extension whose
     icon it will not serve falls back to the one the shell read from the
     extension's folder. */
  const face = button.querySelector('img');
  face.addEventListener('error', () => {
    const fallback = button.dataset.fallback || '';
    if (!fallback || face.getAttribute('src') === fallback) return;
    face.setAttribute('src', fallback);
  });
  button.addEventListener('click', () => {
    if (window.yophActions) window.yophActions.activate(id, button);
  });
  /* A middle click is a press too, and the library already knows what the
     extension asked for; the page underneath must not see it. */
  button.addEventListener('auxclick', event => {
    if (event.button !== 1) return;
    event.preventDefault();
    if (window.yophActions) window.yophActions.activate(id, button);
  });
  pinnedButtons.set(id, button);
  return button;
}

function renderExtensions() {
  const list = Array.isArray(state.extensions) ? state.extensions : [];
  const pinned = list.filter(item => item && item.pinned && item.action !== false);
  const host = $('ext-pinned');
  const keep = new Set();
  for (const item of pinned) {
    keep.add(item.id);
    const button = pinnedButton(item.id);
    const look = window.yophActions ? window.yophActions.look(item.id) : { title: '', badge: '', badgeColour: '' };
    button.title = look.title || item.name || 'Extension';
    button.setAttribute('aria-label', button.title);
    const img = button.querySelector('img');
    const src = window.yophActions ? window.yophActions.icon(item.id) : item.icon;
    button.dataset.fallback = item.icon || '';
    if (src && img.getAttribute('src') !== src) img.setAttribute('src', src);
    const badge = button.querySelector('.badge');
    const text = String(look.badge || '');
    if (badge.textContent !== text) badge.textContent = text;
    badge.style.background = badgeColour(look.badgeColour);
    /* Appending a node that is already here moves it, so the order is the
       pin order without rebuilding the images on every repaint. */
    if (button.parentNode !== host || host.children[host.children.length - 1] !== button) host.append(button);
  }
  for (const [id, button] of [...pinnedButtons]) {
    if (keep.has(id)) continue;
    button.remove();
    pinnedButtons.delete(id);
  }
  const puzzle = $('extensions');
  puzzle.dataset.count = String(list.length);
  puzzle.title = list.length ? `Extensions (${list.length})` : 'Extensions';
}

/* The library announces a badge or title change; the answer is the whole
   state again, which is one call and never out of date. A tab switch is the
   other reason to ask, because an action can differ per tab. */
function refreshActions(delay = 30) {
  if (!window.yophActions) return;
  clearTimeout(actionsTimer);
  actionsTimer = setTimeout(async () => {
    await window.yophActions.state();
    if (state) renderExtensions();
  }, delay);
}

function openExtensions() {
  if (popoverFor === 'extensions') {
    closePopover();
    return;
  }
  popoverAt('extensions', $('extensions'), { width: 340 });
}

/** A site that never sent a favicon still has one at the usual address.
    PNG-only sites are common enough that a failed .ico is not the end. */
const faviconCandidates = (url, stored) => {
  const list = [];
  if (stored) list.push(stored);
  try {
    const origin = new URL(url).origin;
    for (const path of ['/favicon.ico', '/favicon.png', '/apple-touch-icon.png']) {
      const src = origin + path;
      if (!list.includes(src)) list.push(src);
    }
  } catch { /* not a web address */ }
  return list;
};

/* A frame's worth of renders can overlap - the state arrives, then the bar is
   measured - so each render carries a token and only the newest may trim. */
let barToken = 0;

function renderBookmarks(items) {
  if (bookmarkDrag) {
    bookmarksDirty = true;
    return;
  }
  bookmarksDirty = false;
  const token = ++barToken;
  const host = $('bookmarks');
  const from = leftsOf(host, 'button[data-id]');
  host.textContent = '';
  if (!items || items.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'empty';
    empty.textContent = 'Bookmarks you add show up here.';
    host.append(empty);
    return;
  }
  const shown = items.slice(0, 40);
  for (const item of shown) {
    const button = document.createElement('button');
    button.dataset.id = item.id;
    button.title = item.url;
    button.draggable = false;

    const fav = document.createElement('img');
    fav.className = 'fav';
    fav.alt = '';
    fav.draggable = false;
    const sources = faviconCandidates(item.url, item.favicon);
    let source = 0;
    fav.onerror = () => {
      if (source < sources.length) {
        fav.src = sources[source++];
        return;
      }
      fav.remove();
      const dot = document.createElement('span');
      dot.className = 'dot';
      button.prepend(dot);
    };
    if (sources.length) fav.src = sources[source++];

    const label = document.createElement('span');
    label.textContent = item.title;
    button.append(fav, label);
    button.addEventListener('click', event => {
      /* A pointer drag must not also open the bookmark it dropped. */
      if (Date.now() - bookmarkDraggedAt < 300) {
        event.preventDefault();
        return;
      }
      invoke('nav.go', { text: item.url });
    });
    button.addEventListener('auxclick', event => {
      if (event.button === 1) invoke('tab.new', { url: item.url, background: true });
    });
    button.addEventListener('contextmenu', event => {
      event.preventDefault();
      invoke('bookmark.menu', { id: item.id, from: 'chrome' });
    });
    host.append(button);
  }
  settle(host, 'button[data-id]', from);

  /* More bookmarks than the bar is wide: the ones that do not fit move behind
     one button on the right, which lists them. The widths are measured once
     the buttons are in the document, because a label's width is its text, and
     after the frame is laid out, because the sidebar changes the bar's width. */
  const buttons = [...host.querySelectorAll('button')];
  requestAnimationFrame(() => {
    if (token !== barToken || !host.isConnected) return;
    if (bookmarkDrag) {
      bookmarksDirty = true;
      return;
    }
    const widths = buttons.map(button => button.getBoundingClientRect().width);
    const fit = fitBookmarks(widths, host.clientWidth - 16);
    if (!fit.overflow) return;

    const extra = shown.slice(fit.count);
    for (const button of buttons.slice(fit.count)) button.remove();
    const more = document.createElement('button');
    more.className = 'more';
    more.title = `${fit.overflow} more bookmark${fit.overflow === 1 ? '' : 's'}`;
    more.setAttribute('aria-label', more.title);
    more.innerHTML = iconSvg('expand', 14);
    more.addEventListener('click', () => {
      const box = more.getBoundingClientRect();
      invoke('popover.open', {
        kind: 'bookmarks',
        x: Math.round(Math.max(8, box.right - 280)),
        y: Math.round(box.bottom + 6),
        width: 280,
        items: extra.map(item => ({ id: item.id, title: item.title, url: item.url, favicon: item.favicon })),
      });
    });
    host.append(more);
  });
}

/* The bar is as wide as the window minus the sidebar, so a window resize or a
   sidebar that opens can hide bookmarks that fitted a moment ago. */
let barWidth = 0;
if (typeof ResizeObserver === 'function') {
  new ResizeObserver(entries => {
    const width = Math.round(entries[0].contentRect.width);
    if (!state || width === barWidth) return;
    barWidth = width;
    renderBookmarks(state.bookmarks);
  }).observe($('bookmarks'));
}

function renderSidebar(open) {
  const panel = $('sidebar');
  const wasOpen = !panel.hidden;
  panel.hidden = !open;
  if (!open) pickerOpen = false;
  if (open && !wasOpen) {
    /* Restart the slide even if the class is still on the element. */
    panel.classList.remove('enter');
    void panel.offsetWidth;
    panel.classList.add('enter');
    /* The box is the reason the sidebar was opened, so the next keystroke is
       a question rather than a search for the caret. */
    focusPrompt();
  }
  paintSide();
}

/** The prompt box, ready for typing. */
function focusPrompt() {
  if (pickerOpen) return;
  const box = $('side-input');
  if (!box || !state || !state.layout.sidebar) return;
  box.focus();
  try { box.setSelectionRange(box.value.length, box.value.length); } catch { /* older shells */ }
}

function paintSide() {
  if (pickerOpen) renderPicker();
  else renderThread();
}

/* The list of conversations takes the whole sidebar: the thread is a
   conversation, and picking another one is the same kind of choice as picking
   a tab, so it gets the room rather than a menu over the top. */
function renderPicker() {
  const body = $('side-body');
  const empty = $('side-empty');
  body.querySelectorAll('.msg, .tool-line, .pick-row, .pick-note').forEach(node => node.remove());
  empty.hidden = true;

  const signedIn = Boolean(state && state.account && state.account.signedIn);
  const list = Array.isArray(pickerChats) ? pickerChats : [];

  const fresh = document.createElement('button');
  fresh.type = 'button';
  fresh.className = 'pick-row new';
  fresh.innerHTML = iconSvg('plus', 14);
  const freshName = document.createElement('span');
  freshName.className = 'pick-name';
  freshName.textContent = 'New chat';
  const freshHint = document.createElement('span');
  freshHint.className = 'pick-hint';
  freshHint.textContent = 'Ctrl+Shift+N';
  fresh.append(freshName, freshHint);
  fresh.addEventListener('click', async () => {
    await invoke('chats.new');
    closePicker();
  });
  body.append(fresh);

  if (list.length === 0) {
    const note = document.createElement('p');
    note.className = 'pick-note';
    note.textContent = signedIn
      ? 'No chats yet. Ask something and it is saved to your account.'
      : 'Sign in to see your chats.';
    body.append(note);
  }

  const current = String((state && state.chats && state.chats.current) || '');
  for (const chat of list) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'pick-row' + (chat.fileId === current ? ' picked' : '');
    const name = document.createElement('span');
    name.className = 'pick-name';
    name.textContent = chat.name || 'Chat';
    const when = document.createElement('span');
    when.className = 'pick-hint';
    when.textContent = chat.sub || '';
    row.append(name, when);
    row.addEventListener('click', async () => {
      await invoke('chats.open', { fileId: chat.fileId });
      closePicker();
    });
    body.append(row);
  }
  body.scrollTop = 0;
}

async function openPicker() {
  pickerOpen = true;
  pickerChats = (state && state.chats && Array.isArray(state.chats.chats)) ? state.chats.chats : [];
  paintSide();
  renderToolbar();
  try {
    const info = await invoke('chats.list');
    if (info && Array.isArray(info.chats)) {
      pickerChats = info.chats;
      if (pickerOpen) renderPicker();
    }
  } catch { /* the list on screen still works; a refresh can wait */ }
}

function closePicker() {
  pickerOpen = false;
  paintSide();
  renderToolbar();
  focusPrompt();
}

/* The thread draws like the website's AI page: a bubble for you, a bubble for
   the answer with Markdown in it, and a thin line for each tool the assistant
   used, so a long answer that read three pages says so. */
const TOOL_WORDS = {
  read_tab: 'Reading a tab',
  web_search: 'Searching the web',
  web_read: 'Reading a page',
  wiki: 'Reading Wikipedia',
  weather: 'Checking the weather',
};

function toolLine(row) {
  const words = TOOL_WORDS[row.name] || String(row.name || 'Working').replace(/_/g, ' ');
  const args = row.args || {};
  const target = String(args.tab || args.query || args.url || args.place || '').trim();
  return target ? `${words} · ${target}` : words;
}

function renderThread() {
  const body = $('side-body');
  const empty = $('side-empty');
  const chat = (state && state.chats) || {};
  const messages = Array.isArray(chat.messages) ? chat.messages : [];
  body.querySelectorAll('.msg, .tool-line, .pick-row, .pick-note').forEach(node => node.remove());
  empty.hidden = messages.length > 0 || thinking;
  for (const message of messages) {
    if (message.who === 'tool') {
      const line = document.createElement('div');
      line.className = 'tool-line' + (message.ok === false ? ' bad' : '');
      line.innerHTML = iconSvg(message.ok === false ? 'warning' : 'check', 13);
      const label = document.createElement('span');
      label.textContent = toolLine(message);
      line.append(label);
      body.append(line);
      continue;
    }
    const row = document.createElement('div');
    row.className = 'msg ' + (message.who === 'ai' ? 'ai' : message.who === 'system' ? 'system' : 'me');
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    if (message.who === 'ai' && window.Markdown) bubble.innerHTML = window.Markdown.render(message.text);
    else bubble.textContent = message.text;
    row.append(bubble);
    body.append(row);
  }
  if (thinking) {
    const row = document.createElement('div');
    row.className = 'msg ai thinking';
    row.innerHTML = '<div class="bubble"><span class="dots"><i></i><i></i><i></i></span></div>';
    body.append(row);
  }
  body.scrollTop = body.scrollHeight;
}

function renderUpdateDot() {
  const update = state.update || {};
  $('avatar').classList.toggle('has-update', Boolean(update.available));
  $('avatar').title = state.incognito ? 'Incognito mode'
    : update.available ? `Update to ${update.version} is ready`
      : state.account.signedIn ? 'Your account' : 'Sign in to Yoph';
}

/* The download button is its own status line: a ring while a file moves, the
   accent while a finished file has not been looked at, quiet otherwise. A
   server that never sent a length gets a pulsing ring instead of a number. */
function renderDownloads(downloads) {
  const node = $('downloads');
  const info = downloads || {};
  const active = Number(info.active) || 0;
  const unseen = Number(info.unseen) || 0;
  const progress = Number(info.progress);
  node.classList.toggle('active', active > 0);
  node.classList.toggle('paused', active > 0 && Boolean(info.paused));
  node.classList.toggle('has-new', unseen > 0);
  node.classList.toggle('unknown', active > 0 && progress < 0);
  if (active > 0 && progress >= 0) node.style.setProperty('--dl', String(progress));
  else node.style.removeProperty('--dl');
  node.title = active > 0
    ? (info.paused ? 'Downloads paused'
      : `Downloading ${active} file${active === 1 ? '' : 's'}${progress >= 0 ? ` · ${progress}%` : ''}`)
    : unseen > 0 ? `${unseen} new download${unseen === 1 ? '' : 's'}`
      : 'Downloads (Ctrl+J)';
}

/** What the downloads menu draws, straight from the state the app broadcasts. */
function downloadsPayload() {
  const info = (state && state.downloads) || {};
  return {
    items: Array.isArray(info.items) ? info.items : [],
    active: Number(info.active) || 0,
    unseen: Number(info.unseen) || 0,
    progress: Number(info.progress) || 0,
    paused: Boolean(info.paused),
  };
}

function openDownloads() {
  if (popoverFor === 'downloads') {
    closePopover();
    return;
  }
  popoverAt('downloads', $('downloads'), { width: 344, payload: downloadsPayload() });
  /* Looking at the list is what makes it not news. */
  invoke('download.seen');
}

/* The chip in the corner is the person, not a letter Y: their picture if the
   account has one, else their emoji, else their initial, and a person outline
   while nobody is signed in. The menu behind it carries the sign-in. */
function renderAvatar(account) {
  const node = $('avatar');
  const user = account.user || {};
  const name = user.displayName || account.username || '';
  node.classList.toggle('incognito', Boolean(state.incognito));
  node.classList.toggle('off', !account.signedIn && !state.incognito);
  node.title = account.signedIn ? `${name} · signed in` : 'Sign in to Yoph';

  /* A glyph stands in for a picture: a shield in incognito, a person outline
     when nobody is signed in. */
  const glyph = state.incognito ? 'shield' : !account.signedIn ? 'person' : '';
  if (glyph) {
    node.dataset.picture = '';
    node.dataset.label = '';
    if (node.dataset.icon !== glyph) {
      node.dataset.icon = glyph;
      node.textContent = '';
      node.innerHTML = iconSvg(glyph);
    }
    return;
  }
  if (node.dataset.icon) {
    node.dataset.icon = '';
    node.dataset.label = '';
    node.textContent = '';
  }

  const picture = account.signedIn && /^https:|^data:image\//.test(String(user.avatarPicture || user.avatarImage || ''))
    ? String(user.avatarPicture || user.avatarImage)
    : '';
  if (picture) {
    if (node.dataset.picture !== picture) {
      node.dataset.picture = picture;
      node.dataset.label = '';
      const img = document.createElement('img');
      img.src = picture;
      img.alt = '';
      node.textContent = '';
      node.append(img);
    }
    return;
  }
  /* No picture: the account's emoji, or its initial. (The API sends '?' as its
     own default; that is not an emoji, so it falls through to the initial.) */
  const emoji = String(user.avatarEmoji || '').trim();
  const label = emoji && emoji !== '?' ? emoji
    : name ? name[0].toUpperCase() : '?';
  if (node.dataset.label !== label || node.dataset.picture) {
    node.dataset.label = label;
    node.dataset.picture = '';
    node.textContent = label;
  }
}

/* ----------------------------------------------------------------- popovers */
function popoverAt(kind, node, options = {}) {
  const box = node && node.getBoundingClientRect
    ? node.getBoundingClientRect()
    : { left: 8, top: 8, width: 268, bottom: 8 };
  popoverFor = kind;
  return invoke('popover.open', {
    kind,
    x: Math.round(box.left),
    y: Math.round(box.bottom + 6),
    width: Math.round(options.width || box.width || 268),
    ...(options.payload || {}),
  });
}

function closePopover() {
  if (!popoverFor) return;
  popoverFor = '';
  invoke('popover.close');
}

/* ----------------------------------------------------------------- omnibox */
function renderSuggest() {
  if (suggest.length === 0) {
    closePopover();
    return;
  }
  if (popoverFor === 'suggest') {
    invoke('popover.update', { patch: { items: suggest, picked: suggestAt } });
    return;
  }
  const box = $('omnibox-form').getBoundingClientRect();
  popoverFor = 'suggest';
  invoke('popover.open', {
    kind: 'suggest',
    x: Math.round(box.left),
    y: Math.round(box.bottom + 4),
    width: Math.round(box.width),
    items: suggest,
    picked: suggestAt,
  });
}

function askSuggest(text) {
  clearTimeout(suggestTimer);
  if (!text.trim()) {
    suggest = [];
    suggestAt = -1;
    renderSuggest();
    return;
  }
  suggestTimer = setTimeout(async () => {
    const result = await invoke('omnibox.suggest', { text });
    suggest = result.ok ? result.items : [];
    suggestAt = -1;
    renderSuggest();
  }, 70);
}

/* ------------------------------------------------------------------ sidebar */
async function ask(question) {
  const text = String(question || '').trim();
  if (!text || thinking) return;
  thinking = true;
  renderThread();
  try {
    const result = await invoke('chats.ask', { text });
    if (result && !result.ok) showToast(result.message || 'The assistant did not answer.');
    /* An answer can arrive and still not be kept: say so instead of letting the
       chat look saved. */
    else if (result && result.message) showToast(result.message);
  } catch {
    showToast('The assistant did not answer.');
  } finally {
    thinking = false;
    renderThread();
  }
}

function showToast(text) {
  const node = $('toast');
  node.textContent = text;
  node.hidden = false;
  node.classList.remove('enter');
  void node.offsetWidth;
  node.classList.add('enter');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, 3200);
}

/* -------------------------------------------------------------------- wiring */
$('newtab').addEventListener('click', () => invoke('tab.new'));
/* Empty strip space behaves like a title bar: a double click maximises, and a
   second one puts the window back. On a tab, or on a button, it does nothing. */
$('strip').addEventListener('dblclick', event => {
  if (event.target.closest('.tab, button')) return;
  invoke('window.maximise');
});
$('back').addEventListener('click', () => invoke('nav.back'));
$('forward').addEventListener('click', () => invoke('nav.forward'));
$('reload').addEventListener('click', () => {
  const tab = state && state.tabs.find(item => item.id === state.activeId);
  invoke(tab && tab.loading ? 'nav.stop' : 'nav.reload');
});
$('home').addEventListener('click', () => invoke('nav.home'));
$('omni-icon').addEventListener('click', () => {
  const tab = state && state.tabs.find(item => item.id === state.activeId);
  const url = tab && tab.url;
  let target = 'yoph://permissions';
  if (/^https?:\/\//i.test(String(url || ''))) {
    try { target += '?site=' + encodeURIComponent(new URL(url).origin); } catch { /* keep the full list */ }
  }
  invoke('tab.new', { url: target });
});
$('star').addEventListener('click', async event => {
  /* The star sits inside the address form; it is a button, not a submit. */
  event.preventDefault();
  event.stopPropagation();
  const tab = state && state.tabs.find(item => item.id === state.activeId);
  if (!tab) return;
  if (!/^https?:\/\//i.test(String(tab.url || ''))) {
    showToast('This page cannot be bookmarked.');
    return;
  }
  try {
    const result = await invoke('bookmark.toggle', { url: tab.url, title: tab.title, favicon: tab.favicon });
    if (!result || !result.ok) showToast((result && result.message) || 'Could not bookmark this page.');
    else showToast(result.added ? 'Bookmark added.' : 'Bookmark removed.');
  } catch {
    showToast('Could not bookmark this page.');
  }
});
$('ai-btn').addEventListener('click', () => invoke('sidebar.set', { open: !state.layout.sidebar }));
$('downloads').addEventListener('click', openDownloads);
$('extensions').addEventListener('click', openExtensions);
$('zoom').addEventListener('click', () => invoke('zoom', { direction: 'reset' }));
$('side-close').addEventListener('click', () => invoke('sidebar.set', { open: false }));
$('chat-new').addEventListener('click', async () => {
  await invoke('chats.new');
  if (pickerOpen) closePicker();
  focusPrompt();
});
/* The conversation list is a page of the sidebar, not a menu over it. The
   button is the way in and the way back out. */
$('chat-pick').addEventListener('click', () => {
  if (pickerOpen) closePicker();
  else openPicker();
});
$('win-min').addEventListener('click', () => invoke('window.minimise'));
$('win-max').addEventListener('click', () => invoke('window.maximise'));
$('win-close').addEventListener('click', () => invoke('window.close'));

/* A second click on the button that opened a menu closes it again, so the
   button has to be left alone while the menu it owns is open. */
const OPENERS = new Set(['avatar', 'downloads']);
function isOpener(node) {
  const button = node && node.closest ? node.closest('button') : null;
  return Boolean(button && OPENERS.has(button.id));
}

$('avatar').addEventListener('click', () => {
  if (popoverFor === 'account') {
    closePopover();
    return;
  }
  popoverAt('account', $('avatar'), { width: 268 });
});

document.addEventListener('mousedown', event => {
  if (isOpener(event.target)) return;
  closePopover();
});

$('omnibox').addEventListener('focus', event => {
  omniboxEditing = true;
  event.target.select();
});
$('omnibox').addEventListener('blur', () => {
  omniboxEditing = false;
  setTimeout(() => {
    if (!document.activeElement || document.activeElement.id !== 'omnibox') {
      const tab = state && state.tabs.find(item => item.id === state.activeId);
      $('omnibox').value = tab ? displayUrl(tab.url) : '';
    }
  }, 0);
});
$('omnibox').addEventListener('input', event => askSuggest(event.target.value));
$('omnibox').addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    suggest = [];
    suggestAt = -1;
    renderSuggest();
    $('omnibox').blur();
    return;
  }
  if (event.key === 'ArrowDown' && suggest.length) {
    event.preventDefault();
    suggestAt = (suggestAt + 1) % suggest.length;
    renderSuggest();
    return;
  }
  if (event.key === 'ArrowUp' && suggest.length) {
    event.preventDefault();
    suggestAt = suggestAt <= 0 ? suggest.length - 1 : suggestAt - 1;
    renderSuggest();
    return;
  }
});

$('omnibox-form').addEventListener('submit', event => {
  event.preventDefault();
  const typed = $('omnibox').value;
  const chosen = suggestAt >= 0 && suggest[suggestAt] ? suggest[suggestAt].url : typed;
  suggest = [];
  suggestAt = -1;
  closePopover();
  $('omnibox').blur();
  invoke('nav.go', { text: chosen });
});

$('side-form').addEventListener('submit', event => {
  event.preventDefault();
  const input = $('side-input');
  const text = input.value.trim();
  if (!text) return;
  /* An answer in flight keeps the question in the box rather than swallowing
     it: the person can send it again in a second. */
  if (thinking) {
    showToast('One question at a time.');
    return;
  }
  input.value = '';
  input.style.height = '';
  ask(text);
});

$('side-input').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    $('side-form').requestSubmit();
  }
});

$('side-input').addEventListener('input', event => {
  const node = event.target;
  node.style.height = 'auto';
  node.style.height = Math.min(120, node.scrollHeight) + 'px';
});

$('side-body').addEventListener('click', event => {
  const link = event.target.closest('a[href]');
  if (!link) return;
  event.preventDefault();
  const href = link.getAttribute('href');
  if (/^https?:\/\//i.test(href)) invoke('tab.new', { url: href });
});

function paintSideGreeting() {
  const node = $('side-greeting');
  if (!node) return;
  const account = (state && state.account) || {};
  const user = account.user || {};
  const name = account.signedIn ? String(user.displayName || account.username || '').trim() : '';
  node.textContent = name ? `Let's dive in, ${name}.` : "Let's dive in.";
}

/* Drag a tab with the pointer, the way Chrome does: the tab keeps the exact
   place the pointer picked it up and stays on the strip while the other tabs
   move around it. The main process is told once, on release. */
function flip(nodes) {
  if (motionReduced()) return () => {};
  const before = new Map(nodes.map(node => [node, node.getBoundingClientRect()]));
  return () => {
    let moved = false;
    for (const node of nodes) {
      const was = before.get(node);
      const now = node.getBoundingClientRect();
      const dx = was.left - now.left;
      if (!dx) continue;
      lift(node, node.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], {
        duration: 160, easing: 'cubic-bezier(.2,.7,.3,1)',
      }));
      moved = true;
    }
    if (moved && nodes.some(node => node.closest('#tabs'))) {
      unclip();
      followPlus(drag ? drag.node : null);
    }
  };
}

function tabNodes() {
  return [...$('tabs').querySelectorAll('.tab')];
}

$('tabs').addEventListener('dragstart', event => event.preventDefault());
$('bookmarks').addEventListener('dragstart', event => event.preventDefault());

$('tabs').addEventListener('pointerdown', event => {
  const tab = event.target.closest('.tab');
  if (!tab || event.button !== 0 || event.target.closest('.close')) return;
  const box = tab.getBoundingClientRect();
  drag = {
    node: tab,
    id: tab.dataset.id,
    pointerId: event.pointerId,
    grabX: event.clientX - box.left,
    x: 0,
    startX: event.clientX,
  };
  tab.classList.add('dragging');
  $('tabs').classList.add('dragging');
  tab.style.transition = 'none';
  try { tab.setPointerCapture(event.pointerId); } catch { /* older shells */ }
});

window.addEventListener('pointermove', event => {
  if (!drag || event.pointerId !== drag.pointerId) return;
  event.preventDefault();
  const others = tabNodes().filter(node => node !== drag.node);
  const before = others.find(node => {
    const box = node.getBoundingClientRect();
    return event.clientX < box.left + box.width / 2;
  });
  if (before !== drag.node.nextElementSibling) {
    const play = flip(others);
    $('tabs').insertBefore(drag.node, before || null);
    play();
  }
  const desired = event.clientX - drag.grabX;
  const layoutLeft = drag.node.getBoundingClientRect().left - drag.x;
  drag.x = desired - layoutLeft;
  drag.node.style.transform = `translateX(${drag.x}px)`;
});

function endDrag(event) {
  if (!drag || event.pointerId !== drag.pointerId) return;
  const { node, id, pointerId, startX } = drag;
  const moved = Math.abs(event.clientX - startX) > 3;
  /* Taken before the offset is dropped: this is where the eye last saw the
     tab, and where its slide into the slot begins. */
  const was = node.getBoundingClientRect();
  drag = null;
  node.classList.remove('dragging');
  $('tabs').classList.remove('dragging');
  node.style.transform = '';
  node.style.transition = '';
  try { node.releasePointerCapture(pointerId); } catch { /* already released */ }
  if (moved) {
    slideFrom(node, was);
    const index = tabNodes().indexOf(node);
    if (index >= 0) invoke('tab.move', { id, index });
  }
  if (tabsDirty && !moved) renderTabs();
}

window.addEventListener('pointerup', endDrag);
window.addEventListener('pointercancel', endDrag);

/* The bookmarks bar reorders the same way the tab strip does: the row follows
   the pointer, the others slide out of the way, and the drop saves the order. */
function bookmarkNodes() {
  return [...$('bookmarks').querySelectorAll('button[data-id]')];
}

$('bookmarks').addEventListener('pointerdown', event => {
  const button = event.target.closest('button[data-id]');
  if (!button || event.button !== 0) return;
  const box = button.getBoundingClientRect();
  bookmarkDrag = {
    node: button,
    id: button.dataset.id,
    pointerId: event.pointerId,
    grabX: event.clientX - box.left,
    x: 0,
    startX: event.clientX,
  };
  button.classList.add('dragging');
  $('bookmarks').classList.add('dragging');
  button.style.transition = 'none';
  try { button.setPointerCapture(event.pointerId); } catch { /* older shells */ }
});

window.addEventListener('pointermove', event => {
  if (!bookmarkDrag || event.pointerId !== bookmarkDrag.pointerId) return;
  event.preventDefault();
  const others = bookmarkNodes().filter(node => node !== bookmarkDrag.node);
  const before = others.find(node => {
    const box = node.getBoundingClientRect();
    return event.clientX < box.left + box.width / 2;
  });
  if (before !== bookmarkDrag.node.nextElementSibling) {
    const play = flip(others);
    $('bookmarks').insertBefore(bookmarkDrag.node, before || null);
    play();
  }
  const desired = event.clientX - bookmarkDrag.grabX;
  const layoutLeft = bookmarkDrag.node.getBoundingClientRect().left - bookmarkDrag.x;
  bookmarkDrag.x = desired - layoutLeft;
  bookmarkDrag.node.style.transform = `translateX(${bookmarkDrag.x}px)`;
});

function endBookmarkDrag(event) {
  if (!bookmarkDrag || event.pointerId !== bookmarkDrag.pointerId) return;
  const { node, id, pointerId, startX } = bookmarkDrag;
  const moved = Math.abs(event.clientX - startX) > 3;
  const was = node.getBoundingClientRect();
  bookmarkDrag = null;
  node.classList.remove('dragging');
  $('bookmarks').classList.remove('dragging');
  node.style.transform = '';
  node.style.transition = '';
  try { node.releasePointerCapture(pointerId); } catch { /* already released */ }
  if (!moved) {
    if (bookmarksDirty) renderBookmarks(state.bookmarks);
    return;
  }
  bookmarkDraggedAt = Date.now();
  slideFrom(node, was);
  const index = bookmarkNodes().indexOf(node);
  if (index >= 0) invoke('bookmark.move', { id, index });
}

window.addEventListener('pointerup', endBookmarkDrag);
window.addEventListener('pointercancel', endBookmarkDrag);

/* A link dragged from a page onto the top bar opens in a new tab, the way
   every other browser treats it. The strip and toolbar are drop zones; the
   grip beside the tabs still drags the window on Windows. */
const linkFrom = transfer => {
  if (!transfer) return '';
  const list = transfer.getData('text/uri-list') || '';
  const plain = transfer.getData('text/plain') || '';
  const candidate = (list.split('\n').find(line => line && !line.startsWith('#')) || plain).trim();
  return /^https?:\/\//i.test(candidate) ? candidate : '';
};

const linkDrag = transfer => Boolean(transfer)
  && [...transfer.types].some(type => /text\/(uri-list|plain)/.test(type));
const linkDropZone = target => {
  const element = target && target.closest ? target : target && target.parentElement;
  return Boolean(element && element.closest('#strip, #toolbar, #bookmarks'));
};
document.addEventListener('dragover', event => {
  if (!linkDrag(event.dataTransfer) || !linkDropZone(event.target)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
});
document.addEventListener('drop', event => {
  if (!linkDropZone(event.target)) return;
  const url = linkFrom(event.dataTransfer);
  if (!url) return;
  event.preventDefault();
  invoke('tab.new', { url });
});

/* ---------------------------------------------------------------- find bar */
$('find-input').addEventListener('input', event => {
  $('find-count').textContent = '';
  $('find-count').classList.remove('none');
  paintFindButtons();
  invoke('find.query', { text: event.target.value });
});

$('find-input').addEventListener('keydown', event => {
  if (event.key === 'Enter') {
    event.preventDefault();
    invoke(event.shiftKey ? 'find.prev' : 'find.next');
  } else if (event.key === 'Escape') {
    event.preventDefault();
    invoke('find.close');
  }
});

$('find-prev').addEventListener('click', () => invoke('find.prev'));
$('find-next').addEventListener('click', () => invoke('find.next'));
$('find-close').addEventListener('click', () => invoke('find.close'));

/* State in, events in. */
window.yoph.onState(next => {
  state = next;
  render();
  if (popoverFor === 'downloads') invoke('popover.update', { patch: downloadsPayload() });
});

window.yoph.onEvent(event => {
  if (!event) return;
  if (event.type === 'focus-omnibox') {
    $('omnibox').focus();
    $('omnibox').select();
  }
  if (event.type === 'focus-ai') {
    const box = $('side-input');
    if (event.text) box.value = String(event.text);
    if (event.submit) {
      const text = String(event.text || '').trim();
      if (!text) return;
      if (thinking) {
        showToast('One question at a time.');
        return;
      }
      box.value = '';
      box.style.height = '';
      ask(text);
      return;
    }
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }
  if (event.type === 'popover-closed') {
    popoverFor = '';
  }
  if (event.type === 'edit-bookmark') {
    const node = $('bookmarks').querySelector(`button[data-id="${event.id}"]`);
    popoverAt('bookmark', node || $('bookmarks'), { width: 320, payload: { id: event.id } });
  }
  if (event.type === 'update') {
    showToast(`Yophuim ${event.version} is ready — open the menu to get it.`);
  }
  if (event.type === 'find-focus') {
    const box = $('find-input');
    box.focus();
    box.select();
    paintFindButtons();
  }
  if (event.type === 'find-result') paintFindCount(event);
  if (event.type === 'find-closed') $('find-input').blur();
  if (event.type === 'open-downloads') openDownloads();
  if (event.type === 'download-start') showToast(`Downloading ${event.name}.`);
  if (event.type === 'download') {
    showToast(event.state === 'completed' ? `Downloaded ${event.name}.` : `${event.name} did not finish.`);
  }
});

invoke('app.info').then(info => {
  if (info && info.ok) {
    state = state || {};
    state.version = info.version;
    if (!state.bootMs) state.bootMs = info.bootMs;
    document.title = 'Yophuim';
    if (info.bootMs) console.info(`Yophuim ready in ${info.bootMs} ms`);
  }
});

matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => render());

/* The badge on a pinned action changes without the page changing, so the
   library is asked to say so; the first ask paints what is already there. */
if (window.yophActions) {
  window.yophActions.watch(() => refreshActions(0));
  refreshActions(0);
}
