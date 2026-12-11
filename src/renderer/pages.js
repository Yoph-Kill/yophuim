/* Behaviour for the four pages Yophuim serves itself. One file, switched on
   document.body.dataset.page, so the pages stay small and the shared pieces
   (escaping, times, empty states) are written once. */

const invoke = (type, payload = {}) => window.yoph.invoke(type, payload);

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};

const when = iso => {
  const at = Date.parse(String(iso || ''));
  if (!Number.isFinite(at)) return '';
  const seconds = Math.round((Date.now() - at) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return minutes + ' min ago';
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours + ' h ago';
  const days = Math.round(hours / 24);
  if (days < 7) return days === 1 ? 'yesterday' : days + ' days ago';
  return new Date(at).toLocaleDateString();
};

const host = url => {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
};

const open = url => invoke('nav.go', { text: url });

const MARK = `<svg viewBox="0 0 48 48" fill="none" aria-hidden="true">
  <circle cx="24" cy="24" r="21" stroke="#dd7e6b" stroke-width="2.4"/>
  <path d="M24 13v11l8 5" stroke="#dd7e6b" stroke-width="2.4" stroke-linecap="round"/>
</svg>`;

/* ------------------------------------------------------------------ new tab */
function newtab(root) {
  root.innerHTML = `
    <div class="wrap">
      <div class="mark">${MARK}</div>
      <form class="search" id="search">
        <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/></svg>
        <input id="q" placeholder="Search or type a web address" spellcheck="false" autocomplete="off" aria-label="Search or type a web address">
      </form>
      <div class="tiles" id="tiles"></div>
      <div class="newtab-foot" id="foot"></div>
    </div>`;

  const input = root.querySelector('#q');
  root.querySelector('#search').addEventListener('submit', event => {
    event.preventDefault();
    if (input.value.trim()) open(input.value);
  });
  setTimeout(() => input.focus(), 30);

  invoke('page.data').then(data => {
    if (!data || !data.ok) return;
    const tiles = root.querySelector('#tiles');
    tiles.textContent = '';
    for (const site of data.topSites || []) {
      const tile = el('button', 'tile');
      tile.title = site.url;
      const letter = el('span', 'letter', (site.host || '?').slice(0, 1).toUpperCase());
      const label = el('span', null, site.host);
      tile.append(letter, label);
      tile.addEventListener('click', () => open(site.url));
      tiles.append(tile);
    }
    if (!data.topSites || data.topSites.length === 0) {
      const hint = el('div', 'empty', 'Pages you visit will collect here.');
      hint.style.gridColumn = '1 / -1';
      tiles.append(hint);
    }

    const foot = root.querySelector('#foot');
    foot.textContent = '';
    const account = data.account || {};
    foot.append(el('span', null, account.signedIn
      ? `Signed in as ${(account.user && (account.user.displayName || account.user.username)) || account.username}`
      : 'Not signed in — use the avatar in the toolbar'));
    foot.append(el('span', null, '·'));
    const ask = el('button', null, 'Ask Yoph about these tabs');
    ask.addEventListener('click', () => invoke('sidebar.set', { open: true }));
    foot.append(ask);
  });
}

/* ----------------------------------------------------------------- settings */
function paintGroup(group, value) {
  if (!group) return;
  for (const button of group.querySelectorAll('button[data-value]')) {
    button.setAttribute('aria-checked', String(button.dataset.value === value));
  }
}

function settings(root) {
  root.innerHTML = `
    <div class="wrap">
      <h1>Settings</h1>
      <p class="lede">Yophuim keeps these in your Yoph account, so the browser feels the same on every computer you sign in to.</p>
      <section class="card"><h2>Account</h2><div id="account"></div></section>
      <section class="card"><h2>Search</h2>
        <div class="row">
          <div class="label"><b>Search engine</b><span>Used when what you type is not an address.</span></div>
          <div class="segmented" role="radiogroup" aria-label="Search engine">
            <button type="button" role="radio" aria-checked="false" data-value="ddg">DuckDuckGo</button>
            <button type="button" role="radio" aria-checked="false" data-value="google">Google</button>
            <button type="button" role="radio" aria-checked="false" data-value="bing">Bing</button>
          </div>
        </div>
      </section>
      <section class="card"><h2>Appearance and behaviour</h2>
        <div class="row">
          <div class="label"><b>Theme</b><span>Follow the system, or pick one.</span></div>
          <div class="segmented" role="radiogroup" aria-label="Theme">
            <button type="button" role="radio" aria-checked="false" data-value="system">System</button>
            <button type="button" role="radio" aria-checked="false" data-value="light">Light</button>
            <button type="button" role="radio" aria-checked="false" data-value="dark">Dark</button>
          </div>
        </div>
        <div class="row">
          <div class="label"><b>Show the bookmarks bar</b><span>A row of bookmarks under the address bar.</span></div>
          <button type="button" class="switch" role="switch" aria-checked="false" id="bookmarksBar" aria-label="Show the bookmarks bar"></button>
        </div>
        <div class="row">
          <div class="label"><b>Reopen the tabs from last time</b><span>Start where you left off.</span></div>
          <button type="button" class="switch" role="switch" aria-checked="false" id="restoreSession" aria-label="Reopen the tabs from last time"></button>
        </div>
        <div class="row">
          <div class="label"><b>Sidebar</b><span>Ask Yoph AI about the tabs you have open.</span></div>
          <button type="button" class="switch" role="switch" aria-checked="false" id="sidebar" aria-label="Open the sidebar by default"></button>
        </div>
      </section>
      <section class="card"><h2>Data</h2>
        <div class="row">
          <div class="label"><b>Saved to your account</b><span id="sync-note">Bookmarks, history and settings.</span></div>
          <button class="btn" id="sync">Sync now</button>
        </div>
        <div class="row">
          <div class="label"><b>History</b><span id="history-note"></span></div>
          <button class="btn" id="clear">Clear history</button>
        </div>
      </section>
      <section class="card"><h2>About</h2>
        <div class="row"><div class="label"><b>Yophuim</b><span id="about"></span></div></div>
        <div class="row">
          <div class="label"><b>Updates</b><span id="update-note">Checked when Yophuim starts.</span></div>
          <button class="btn" id="update">Check for updates</button>
        </div>
      </section>
      <p class="foot">Bookmarks and history are kept in your account, in a folder the website does not show. Nothing is sent anywhere else.</p>
    </div>`;

  const set = patch => invoke('settings.set', { patch });

  for (const group of root.querySelectorAll('.segmented')) {
    group.addEventListener('click', event => {
      const choice = event.target.closest('button[data-value]');
      if (!choice) return;
      const key = group.getAttribute('aria-label') === 'Theme' ? 'theme' : 'engine';
      set({ [key]: choice.dataset.value });
      if (key === 'theme' && window.yophTheme) window.yophTheme.apply(choice.dataset.value);
      paintGroup(group, choice.dataset.value);
    });
  }

  for (const id of ['bookmarksBar', 'restoreSession', 'sidebar']) {
    root.querySelector('#' + id).addEventListener('click', event => {
      const on = event.currentTarget.getAttribute('aria-checked') !== 'true';
      event.currentTarget.setAttribute('aria-checked', String(on));
      set({ [id]: on });
    });
  }

  root.querySelector('#sync').addEventListener('click', async event => {
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = 'Saving…';
    const result = await invoke('sync.now');
    button.disabled = false;
    button.textContent = 'Sync now';
    root.querySelector('#sync-note').textContent = result.ok ? 'Saved just now.' : (result.message || 'Could not save.');
  });

  root.querySelector('#clear').addEventListener('click', async () => {
    await invoke('history.clear');
    root.querySelector('#history-note').textContent = 'History is empty.';
  });

  const updateButton = root.querySelector('#update');
  const updateNote = root.querySelector('#update-note');

  const paintUpdate = result => {
    if (!result) return;
    if (result.available) {
      updateNote.textContent = `Version ${result.version} is ready.${result.notes ? ' ' + result.notes : ''}`;
      updateButton.textContent = `Download ${result.version}`;
      updateButton.classList.add('primary');
    } else if (result.ok) {
      updateNote.textContent = result.version ? `You have the newest version (${result.version}).` : 'You have the newest version.';
      updateButton.textContent = 'Check for updates';
      updateButton.classList.remove('primary');
    } else {
      updateNote.textContent = result.message || 'Could not check for updates.';
    }
  };

  updateButton.addEventListener('click', async () => {
    if (updateButton.classList.contains('primary')) {
      const opened = await invoke('update.open');
      if (!opened.ok) updateNote.textContent = opened.message || 'Could not open the download.';
      return;
    }
    updateButton.disabled = true;
    updateButton.textContent = 'Checking…';
    const result = await invoke('update.check', { force: true });
    updateButton.disabled = false;
    paintUpdate(result);
  });

  Promise.all([invoke('page.data'), invoke('app.info')]).then(([data, info]) => {
    if (window.yophTheme) window.yophTheme.apply(data.settings && data.settings.theme);
    if (data && data.ok) {
      paintGroup(root.querySelector('[aria-label="Search engine"]'), data.settings.engine);
      paintGroup(root.querySelector('[aria-label="Theme"]'), data.settings.theme);
      root.querySelector('#bookmarksBar').setAttribute('aria-checked', String(Boolean(data.settings.bookmarksBar)));
      root.querySelector('#restoreSession').setAttribute('aria-checked', String(Boolean(data.settings.restoreSession)));
      root.querySelector('#sidebar').setAttribute('aria-checked', String(Boolean(data.settings.sidebar)));
      root.querySelector('#history-note').textContent = `${(data.recent || []).length} of your recent pages are listed in History.`;
      paintUpdate({ ...(data.update || {}), ok: true, version: (data.update && data.update.version) || data.version });

      const account = root.querySelector('#account');
      account.textContent = '';
      const row = el('div', 'row');
      const label = el('div', 'label');
      const name = el('b', null, data.account.signedIn
        ? ((data.account.user && (data.account.user.displayName || data.account.user.username)) || data.account.username)
        : 'Not signed in');
      const sub = el('span', null, data.account.signedIn
        ? 'Bookmarks and history are saved to this account.'
        : 'Sign in from the avatar in the toolbar to save your data.');
      label.append(name, sub);
      row.append(label);
      if (data.account.signedIn) {
        const out = el('button', 'btn', 'Sign out');
        out.addEventListener('click', async () => {
          await invoke('account.signout');
          location.reload();
        });
        row.append(out);
      }
      account.append(row);
    }
    if (info && info.ok) {
      root.querySelector('#about').textContent = `Version ${info.version} · Electron ${info.electron} · Chromium ${info.chrome}`;
    }
  });
}

/* ------------------------------------------------------------------ history */
function history(root) {
  root.innerHTML = `
    <div class="wrap">
      <h1>History</h1>
      <p class="lede">Pages you visited on every computer signed in to your account.</p>
      <div class="searchline">
        <input type="text" id="q" placeholder="Search history" spellcheck="false">
        <button class="btn" id="clear">Clear all</button>
      </div>
      <section class="card"><ul class="list" id="list"></ul></section>
    </div>`;

  const list = root.querySelector('#list');
  const query = root.querySelector('#q');

  const paint = rows => {
    list.textContent = '';
    if (!rows || rows.length === 0) {
      list.append(el('li', 'empty', 'Nothing here yet.'));
      return;
    }
    for (const row of rows) {
      const item = el('li');
      const what = el('div', 'what');
      const title = el('b', null, row.title || row.url);
      const url = el('span', null, row.url);
      what.append(title, url);
      const time = el('span', 'when', when(row.at));
      const drop = el('button', 'drop', '×');
      drop.title = 'Remove from history';
      drop.addEventListener('click', async () => {
        await invoke('history.remove', { url: row.url });
        item.remove();
      });
      item.append(what, time, drop);
      item.addEventListener('dblclick', () => open(row.url));
      item.style.cursor = 'default';
      list.append(item);
    }
  };

  const load = async () => {
    const result = await invoke('history.list', { query: query.value });
    paint(result.ok ? result.history : []);
  };

  let timer = null;
  query.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(load, 120);
  });
  root.querySelector('#clear').addEventListener('click', async () => {
    await invoke('history.clear');
    paint([]);
  });
  load();
}

/* ---------------------------------------------------------------- bookmarks */
function bookmarks(root) {
  root.innerHTML = `
    <div class="wrap">
      <h1>Bookmarks</h1>
      <p class="lede">Saved to your Yoph account. Ctrl+D saves the page you are reading.</p>
      <section class="card"><ul class="list" id="list"></ul></section>
    </div>`;

  const list = root.querySelector('#list');
  invoke('bookmark.list').then(result => {
    list.textContent = '';
    const items = result && result.ok ? result.bookmarks.items : [];
    if (items.length === 0) {
      list.append(el('li', 'empty', 'No bookmarks yet. Press Ctrl+D on a page you want to keep.'));
      return;
    }
    for (const item of items) {
      const row = el('li');
      const what = el('div', 'what');
      what.append(el('b', null, item.title), el('span', null, item.url));
      const drop = el('button', 'drop', '×');
      drop.title = 'Remove bookmark';
      drop.addEventListener('click', async () => {
        await invoke('bookmark.remove', { id: item.id });
        row.remove();
      });
      row.append(what, drop);
      row.addEventListener('dblclick', () => open(item.url));
      list.append(row);
    }
  });
}

/* Every page follows the person's own theme, not only the desktop's. */
if (window.yophTheme) {
  invoke('page.data').then(data => {
    if (data && data.settings) window.yophTheme.apply(data.settings.theme);
  });
}

const page = document.body.dataset.page;
const root = document.getElementById('main');
if (page === 'newtab') newtab(root);
if (page === 'settings') settings(root);
if (page === 'history') history(root);
if (page === 'bookmarks') bookmarks(root);
