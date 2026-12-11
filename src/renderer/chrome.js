/* The chrome's behaviour. It owns no state of its own beyond what is on
   screen: every change goes through window.yoph.invoke and comes back as a
   fresh state object. */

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
  globe: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M4 12h16"/><path d="M12 4c2.6 2.7 2.6 13.3 0 16M12 4c-2.6 2.7-2.6 13.3 0 16"/></svg>',
  sparkle: '<svg viewBox="0 0 24 24"><path d="M11 3l1.7 4.4L17 9l-4.3 1.6L11 15l-1.7-4.4L5 9l4.3-1.6z"/><path d="M17.5 14l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  send: '<svg viewBox="0 0 24 24"><path d="M5 12l14-7-5 14-3-6z"/></svg>',
  page: '<svg viewBox="0 0 24 24"><path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4"/></svg>',
};

const setIcon = (node, name) => {
  if (node && !node.querySelector('svg')) node.innerHTML = ICONS[name] || '';
};

let state = null;
let thread = [];
let thinking = false;
let suggest = [];
let suggestAt = -1;
let suggestTimer = null;
let omniboxEditing = false;
let toastTimer = null;

/* ---------------------------------------------------------------- rendering */
function render() {
  if (!state) return;
  const { layout, settings, account, sync, bookmarks, bookmarked } = state;

  const theme = settings.theme === 'system'
    ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : settings.theme;
  document.documentElement.dataset.theme = theme;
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
  if (!$('menu').hidden) renderMenu();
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

  $('star').classList.toggle('on', Boolean(state.bookmarked));
  $('ai-btn').classList.toggle('on', Boolean(state.layout.sidebar));

  const input = $('omnibox');
  if (!omniboxEditing) input.value = tab ? tab.url : '';
  const icon = $('omni-icon');
  icon.innerHTML = tab && String(tab.url).startsWith('https://') ? ICONS.lock
    : tab && String(tab.url).startsWith('yoph://') ? ICONS.page
    : ICONS.search;
}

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
    button.title = item.url;
    const dot = document.createElement('span');
    dot.className = 'dot';
    const label = document.createElement('span');
    label.textContent = item.title;
    button.append(dot, label);
    button.addEventListener('click', () => invoke('nav.go', { text: item.url }));
    host.append(button);
  }
}

function renderSidebar(open) {
  $('sidebar').hidden = !open;
  const count = state.tabs.length;
  $('side-chip').textContent = count === 0 ? 'No tabs open' : count === 1 ? '1 tab open' : `${count} tabs open`;
  renderThread();
}

function renderThread() {
  const body = $('side-body');
  const empty = $('side-empty');
  body.querySelectorAll('.msg').forEach(node => node.remove());
  empty.hidden = thread.length > 0 || thinking;
  for (const message of thread) {
    const row = document.createElement('div');
    row.className = 'msg ' + (message.who === 'me' ? 'me' : message.who === 'bad' ? 'bad' : '');
    const who = document.createElement('div');
    who.className = 'who';
    who.textContent = message.who === 'me' ? 'You' : message.who === 'bad' ? 'Yoph AI' : 'Yoph AI';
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

/* ------------------------------------------------------------------ the menu */
function renderMenu() {
  const menu = $('menu');
  menu.textContent = '';
  const account = state.account;

  if (!account.signedIn) {
    const note = document.createElement('div');
    note.className = 'note';
    note.textContent = 'Sign in to keep bookmarks, history and settings in your Yoph account.';
    menu.append(note);

    const form = document.createElement('form');
    form.innerHTML = `
      <input name="username" placeholder="Username" autocomplete="username" spellcheck="false">
      <input name="password" type="password" placeholder="Password" autocomplete="current-password">
      <input name="displayName" placeholder="Your name (optional)" hidden>
      <button class="primary" type="submit">Sign in</button>
      <button type="button" class="row" data-toggle="signup">Create an account</button>
      <div class="note bad" data-error hidden></div>`;
    const button = form.querySelector('button.primary');
    const error = form.querySelector('[data-error]');
    let mode = 'signin';
    form.querySelector('[data-toggle]').addEventListener('click', () => {
      mode = mode === 'signin' ? 'signup' : 'signin';
      form.querySelector('[name=displayName]').hidden = mode === 'signin';
      button.textContent = mode === 'signin' ? 'Sign in' : 'Create account';
      form.querySelector('[data-toggle]').textContent = mode === 'signin' ? 'Create an account' : 'I already have an account';
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const username = form.querySelector('[name=username]').value.trim();
      const password = form.querySelector('[name=password]').value;
      const displayName = form.querySelector('[name=displayName]').value.trim();
      button.disabled = true;
      error.hidden = true;
      const result = mode === 'signin'
        ? await invoke('account.signin', { username, password })
        : await invoke('account.signup', { username, password, displayName });
      button.disabled = false;
      if (!result.ok) {
        error.textContent = result.message || 'That did not work.';
        error.hidden = false;
        return;
      }
      thread = [];
      showToast(`Signed in as ${(result.user && (result.user.displayName || result.user.username)) || username}.`);
    });
    menu.append(form);
    return;
  }

  const user = account.user || {};
  const who = document.createElement('div');
  who.className = 'who';
  const avatar = document.createElement('div');
  avatar.className = 'avatar';
  avatar.textContent = (user.displayName || account.username || 'Y').slice(0, 1).toUpperCase();
  const text = document.createElement('div');
  const name = document.createElement('b');
  name.textContent = user.displayName || account.username;
  const sub = document.createElement('span');
  const sync = state.sync || {};
  sub.textContent = sync.status === 'syncing' ? 'Saving…'
    : sync.message ? sync.message
    : sync.lastSyncAt ? 'Saved to your account' : 'Signed in';
  text.append(name, sub);
  who.append(avatar, text);
  menu.append(who, document.createElement('hr'));

  const rows = [
    ['settings', 'Settings', 'Ctrl+,'],
    ['history', 'History', 'Ctrl+H'],
    ['bookmarks', 'Bookmarks', ''],
    ['sync', 'Sync now', ''],
    ['signout', 'Sign out', ''],
  ];
  for (const [act, label, hint] of rows) {
    const button = document.createElement('button');
    button.className = 'row';
    button.dataset.act = act;
    button.innerHTML = `<span></span><span class="hint">${hint}</span>`;
    button.firstElementChild.textContent = label;
    button.addEventListener('click', async () => {
      if (act === 'settings') invoke('tab.new', { url: 'yoph://settings' });
      if (act === 'history') invoke('tab.new', { url: 'yoph://history' });
      if (act === 'bookmarks') invoke('tab.new', { url: 'yoph://bookmarks' });
      if (act === 'sync') {
        showToast('Saving…');
        const result = await invoke('sync.now');
        showToast(result.ok ? 'Saved to your account.' : result.message || 'Could not save.');
        return;
      }
      if (act === 'signout') {
        await invoke('account.signout');
        thread = [];
        showToast('Signed out.');
      }
      closeMenu();
    });
    menu.append(button);
  }

  menu.append(document.createElement('hr'));

  const update = state.update || {};
  const updater = document.createElement('button');
  updater.className = 'row' + (update.available ? ' accent' : '');
  updater.innerHTML = '<span></span><span class="hint"></span>';
  updater.firstElementChild.textContent = update.checking
    ? 'Checking for updates…'
    : update.available ? `Update to ${update.version}` : 'Check for updates';
  updater.querySelector('.hint').textContent = update.available ? 'Download' : '';
  updater.addEventListener('click', async () => {
    if (update.available) {
      const opened = await invoke('update.open');
      if (!opened.ok) showToast(opened.message || 'Could not open the download.');
      closeMenu();
      return;
    }
    updater.firstElementChild.textContent = 'Checking for updates…';
    const result = await invoke('update.check', { force: true });
    if (!result.ok) showToast(result.message || 'Could not check for updates.');
    else if (result.available) showToast(`Yophuim ${result.version} is ready.`);
    else showToast('You have the newest version.');
    closeMenu();
  });
  menu.append(updater);

  const about = document.createElement('button');
  about.className = 'row';
  about.innerHTML = '<span>About Yophuim</span><span class="hint"></span>';
  about.querySelector('.hint').textContent = 'v' + (state.version || '');
  about.addEventListener('click', () => invoke('shell.openExternal', { url: 'https://github.com/Yoph-Kill/yophuim' }));
  menu.append(about);
}

function openMenu() {
  renderMenu();
  $('menu').hidden = false;
}

function closeMenu() {
  $('menu').hidden = true;
}

/* ----------------------------------------------------------------- omnibox */
function closeSuggest() {
  suggest = [];
  suggestAt = -1;
  $('suggest').hidden = true;
}

function renderSuggest() {
  const host = $('suggest');
  host.textContent = '';
  if (suggest.length === 0) {
    host.hidden = true;
    return;
  }
  suggest.forEach((item, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = index === suggestAt ? 'picked' : '';
    const kind = document.createElement('span');
    kind.className = 'kind';
    kind.textContent = item.kind === 'bookmark' ? 'Bookmark' : 'History';
    const row = document.createElement('span');
    row.className = 'row';
    const title = document.createElement('b');
    title.textContent = item.title;
    const url = document.createElement('span');
    url.textContent = item.url;
    row.append(title, url);
    button.append(kind, row);
    button.addEventListener('mousedown', event => {
      event.preventDefault();
      invoke('nav.go', { text: item.url });
      closeSuggest();
      $('omnibox').blur();
    });
    host.append(button);
  });
  host.hidden = false;
}

function askSuggest(text) {
  clearTimeout(suggestTimer);
  if (!text.trim()) {
    closeSuggest();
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
  thread.push({ who: 'me', text });
  thinking = true;
  renderThread();
  const result = await invoke('ai.ask', { text });
  thinking = false;
  if (result.ok) thread.push({ who: 'ai', text: result.text });
  else thread.push({ who: 'bad', text: result.message || 'The assistant did not answer.' });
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
  const result = await invoke('bookmark.toggle', { url: tab.url, title: tab.title });
  if (!result.ok) showToast(result.message || 'Could not bookmark this page.');
});
$('ai-btn').addEventListener('click', () => invoke('sidebar.set', { open: !state.layout.sidebar }));
$('side-close').addEventListener('click', () => invoke('sidebar.set', { open: false }));
$('win-min').addEventListener('click', () => invoke('window.minimise'));
$('win-max').addEventListener('click', () => invoke('window.maximise'));
$('win-close').addEventListener('click', () => invoke('window.close'));

$('avatar').addEventListener('click', () => {
  if ($('menu').hidden) openMenu();
  else closeMenu();
});

document.addEventListener('mousedown', event => {
  if (!event.target.closest('#menu') && !event.target.closest('#avatar')) closeMenu();
  if (!event.target.closest('#suggest') && !event.target.closest('.omnibox')) closeSuggest();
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
    closeSuggest();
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
  closeSuggest();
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
    $('side-input').focus();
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
