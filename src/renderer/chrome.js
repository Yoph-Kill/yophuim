/* The chrome's behaviour. It owns no state of its own beyond what is on
   screen: every change goes through window.yoph.invoke and comes back as a
   fresh state object. Menus that hang over the page are drawn by a separate
   view (see popover.js); this file only says where and what. */

const $ = id => document.getElementById(id);
const invoke = (type, payload = {}) => window.yoph.invoke(type, payload);

const ICONS = {
  back: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
  forward: '<svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>',
  reload: '<svg viewBox="0 0 24 24"><path d="M20.5 12a8.5 8.5 0 1 1-2.5-6"/><path d="M20.5 4v4.5H16"/></svg>',
  stop: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  home: '<svg viewBox="0 0 24 24"><path d="M4 11l8-7 8 7"/><path d="M6.5 10v9h11v-9"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="M12 4l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8L4.5 10.2l5.9-.9z"/></svg>',
  lock: '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/></svg>',
  sparkle: '<svg viewBox="0 0 24 24"><path d="M11 3l1.7 4.4L17 9l-4.3 1.6L11 15l-1.7-4.4L5 9l4.3-1.6z"/><path d="M17.5 14l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  send: '<svg viewBox="0 0 24 24"><path d="M5 12l14-7-5 14-3-6z"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  chats: '<svg viewBox="0 0 24 24"><path d="M4 6h11v8H8l-4 3z"/><path d="M9 4h11v9h-2"/></svg>',
  page: '<svg viewBox="0 0 24 24"><path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4"/></svg>',
};

const setIcon = (node, name) => {
  if (node && !node.querySelector('svg')) node.innerHTML = ICONS[name] || '';
};

let state = null;
let thinking = false;
let suggest = [];
let suggestAt = -1;
let suggestTimer = null;
let omniboxEditing = false;
let toastTimer = null;
let popoverFor = '';

/* ---------------------------------------------------------------- rendering */
function render() {
  if (!state) return;
  const { layout, settings, account, bookmarks } = state;

  if (window.yophTheme) window.yophTheme.apply(settings.theme);
  document.documentElement.dataset.platform = window.yoph.platform;

  $('win-controls').hidden = window.yoph.platform === 'darwin';
  $('bookmarks').hidden = !settings.bookmarksBar;
  document.documentElement.style.setProperty('--bookmarks-h', settings.bookmarksBar ? '30px' : '0px');

  renderTabs();
  renderToolbar();
  renderBookmarks(bookmarks);
  renderSidebar(layout.sidebar);
  renderAvatar(account);
  renderUpdateDot();
}

function renderTabs() {
  const host = $('tabs');
  host.textContent = '';
  for (const tab of state.tabs) {
    const el = document.createElement('div');
    el.className = 'tab' + (tab.id === state.activeId ? ' active' : '') + (tab.loading ? ' loading' : '');
    el.dataset.id = tab.id;
    el.setAttribute('role', 'tab');
    el.setAttribute('aria-selected', tab.id === state.activeId ? 'true' : 'false');
    el.draggable = true;

    const favicon = document.createElement('span');
    favicon.className = 'favicon';
    if (tab.favicon && /^https?:|^data:/.test(tab.favicon)) {
      const img = document.createElement('img');
      img.src = tab.favicon;
      img.alt = '';
      img.onerror = () => { img.remove(); favicon.textContent = (tab.site || '?')[0].toUpperCase(); };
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
    close.innerHTML = ICONS.close;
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
  setIcon($('side-close'), 'close');
  setIcon($('side-send'), 'send');
  setIcon($('chat-new'), 'plus');
  setIcon($('chat-pick'), 'chats');
  setIcon($('side-mark'), 'sparkle');

  $('star').classList.toggle('on', Boolean(state.bookmarked));
  $('ai-btn').classList.toggle('on', Boolean(state.layout.sidebar));

  const input = $('omnibox');
  if (!omniboxEditing) input.value = tab ? tab.url : '';
  const icon = $('omni-icon');
  icon.innerHTML = tab && String(tab.url).startsWith('https://') ? ICONS.lock
    : tab && String(tab.url).startsWith('yoph://') ? ICONS.page
    : ICONS.search;
}

/** A site that never sent a favicon still has one at the usual address. */
const faviconFor = url => {
  try {
    return new URL(url).origin + '/favicon.ico';
  } catch {
    return '';
  }
};

function renderBookmarks(items) {
  const host = $('bookmarks');
  host.textContent = '';
  if (!items || items.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'empty';
    empty.textContent = 'Bookmarks you add show up here.';
    host.append(empty);
    return;
  }
  for (const item of items.slice(0, 24)) {
    const button = document.createElement('button');
    button.dataset.id = item.id;
    button.title = item.url;

    const fav = document.createElement('img');
    fav.className = 'fav';
    fav.alt = '';
    fav.src = item.favicon || faviconFor(item.url);
    fav.onerror = () => {
      fav.remove();
      const dot = document.createElement('span');
      dot.className = 'dot';
      button.prepend(dot);
    };

    const label = document.createElement('span');
    label.textContent = item.title;
    button.append(fav, label);
    button.addEventListener('click', () => invoke('nav.go', { text: item.url }));
    button.addEventListener('auxclick', event => {
      if (event.button === 1) invoke('tab.new', { url: item.url, background: true });
    });
    button.addEventListener('contextmenu', event => {
      event.preventDefault();
      invoke('bookmark.menu', { id: item.id, from: 'chrome' });
    });
    host.append(button);
  }
}

function renderSidebar(open) {
  $('sidebar').hidden = !open;
  renderThread();
}

function renderThread() {
  const body = $('side-body');
  const empty = $('side-empty');
  const chat = (state && state.chats) || {};
  const messages = Array.isArray(chat.messages) ? chat.messages : [];
  body.querySelectorAll('.msg').forEach(node => node.remove());
  empty.hidden = messages.length > 0 || thinking;
  for (const message of messages) {
    const row = document.createElement('div');
    row.className = 'msg' + (message.who === 'ai' ? '' : message.who === 'system' ? ' bad' : ' me');
    const who = document.createElement('div');
    who.className = 'who';
    who.textContent = message.who === 'ai' ? 'Yoph AI' : message.who === 'system' ? 'Yoph' : 'You';
    const text = document.createElement('div');
    text.className = 'text';
    text.textContent = message.text;
    row.append(who, text);
    body.append(row);
  }
  if (thinking) {
    const row = document.createElement('div');
    row.className = 'msg thinking';
    row.innerHTML = '<div class="who">Yoph AI</div><div class="text">Thinking…</div>';
    body.append(row);
  }
  body.scrollTop = body.scrollHeight;
}

function renderUpdateDot() {
  const update = state.update || {};
  $('avatar').classList.toggle('has-update', Boolean(update.available));
  $('avatar').title = update.available
    ? `Update to ${update.version} is ready`
    : state.account.signedIn ? 'Your account' : 'Sign in to Yoph';
}

function renderAvatar(account) {
  const node = $('avatar');
  node.classList.toggle('off', !account.signedIn);
  const user = account.user || {};
  const name = user.displayName || account.username || '';
  node.textContent = name ? name.slice(0, 1).toUpperCase() : 'Y';
  node.title = account.signedIn ? `${name} · signed in` : 'Sign in to Yoph';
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
  const result = await invoke('chats.ask', { text });
  thinking = false;
  if (result && !result.ok) showToast(result.message || 'The assistant did not answer.');
  renderThread();
}

function showToast(text) {
  const node = $('toast');
  node.textContent = text;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, 3200);
}

/* -------------------------------------------------------------------- wiring */
$('newtab').addEventListener('click', () => invoke('tab.new'));
$('back').addEventListener('click', () => invoke('nav.back'));
$('forward').addEventListener('click', () => invoke('nav.forward'));
$('reload').addEventListener('click', () => {
  const tab = state && state.tabs.find(item => item.id === state.activeId);
  invoke(tab && tab.loading ? 'nav.stop' : 'nav.reload');
});
$('home').addEventListener('click', () => invoke('nav.home'));
$('star').addEventListener('click', async () => {
  const tab = state && state.tabs.find(item => item.id === state.activeId);
  if (!tab) return;
  const result = await invoke('bookmark.toggle', { url: tab.url, title: tab.title, favicon: tab.favicon });
  if (!result.ok) showToast(result.message || 'Could not bookmark this page.');
});
$('ai-btn').addEventListener('click', () => invoke('sidebar.set', { open: !state.layout.sidebar }));
$('side-close').addEventListener('click', () => invoke('sidebar.set', { open: false }));
$('chat-new').addEventListener('click', async () => {
  await invoke('chats.new');
  $('side-input').focus();
});
$('chat-pick').addEventListener('click', () => popoverAt('chats', $('chat-pick'), { width: 300 }));
$('win-min').addEventListener('click', () => invoke('window.minimise'));
$('win-max').addEventListener('click', () => invoke('window.maximise'));
$('win-close').addEventListener('click', () => invoke('window.close'));

/* A second click on the button that opened a menu closes it again, so the
   button has to be left alone while the menu it owns is open. */
const OPENERS = new Set(['avatar', 'chat-pick']);
function isOpener(node) {
  const button = node && node.closest ? node.closest('button') : null;
  return Boolean(button && OPENERS.has(button.id));
}

$('avatar').addEventListener('click', () => {
  if (popoverFor === 'account' || popoverFor === 'signin') {
    closePopover();
    return;
  }
  const signedIn = state && state.account && state.account.signedIn;
  if (signedIn) popoverAt('account', $('avatar'), { width: 268 });
  else popoverAt('signin', $('avatar'), { width: 300 });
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
      $('omnibox').value = tab ? tab.url : '';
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
  const text = input.value;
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

$('quick').addEventListener('click', event => {
  const button = event.target.closest('button[data-q]');
  if (button) ask(button.dataset.q);
});

/* Drag a tab to reorder it. */
let dragId = null;
$('tabs').addEventListener('dragstart', event => {
  const tab = event.target.closest('.tab');
  if (!tab) return;
  dragId = tab.dataset.id;
  tab.classList.add('dragging');
  event.dataTransfer.effectAllowed = 'move';
});
$('tabs').addEventListener('dragend', event => {
  const tab = event.target.closest('.tab');
  if (tab) tab.classList.remove('dragging');
  dragId = null;
});
$('tabs').addEventListener('dragover', event => {
  if (dragId) event.preventDefault();
});
$('tabs').addEventListener('drop', event => {
  if (!dragId) return;
  event.preventDefault();
  const nodes = [...$('tabs').querySelectorAll('.tab')];
  const index = nodes.findIndex(node => {
    const box = node.getBoundingClientRect();
    return event.clientX < box.left + box.width / 2;
  });
  const target = index === -1 ? nodes.length - 1 : index;
  invoke('tab.move', { id: dragId, index: target });
  dragId = null;
});

/* State in, events in. */
window.yoph.onState(next => {
  state = next;
  render();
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
  if (event.type === 'download') {
    showToast(event.state === 'completed' ? `Downloaded ${event.name}.` : `${event.name}: ${event.state}.`);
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
