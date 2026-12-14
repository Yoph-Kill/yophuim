/* The menus that hang over the page. Each kind is drawn from the payload the
   main process sends, and every choice goes back through the same IPC channel
   the chrome uses, so a menu needs no state of its own. */

const $ = id => document.getElementById(id);
const invoke = (type, payload = {}) => window.yoph.invoke(type, payload);

let data = { kind: 'none' };

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};

const close = () => invoke('popover.close');

/** A row only draws a hint when it starts with one; a row that gains a hint
    later (the update check) needs one made for it. */
function hintOf(button) {
  const found = button.querySelector('.hint');
  if (found) return found;
  const made = el('span', 'hint');
  button.append(made);
  return made;
}

/* The view is hidden while it is measured, and a hidden page draws no
   animation frames, so the height is reported from a timer instead. */
function measure() {
  setTimeout(() => {
    const pop = $('pop');
    const height = Math.ceil(Math.max(pop.getBoundingClientRect().height, pop.scrollHeight || 0));
    invoke('popover.size', { height });
  }, 0);
}

function row(root, { label, hint, accent, sub, id, picked, icon }) {
  const button = el('button', 'row' + (accent ? ' accent' : '') + (picked ? ' picked' : ''));
  button.type = 'button';
  if (icon) {
    const mark = el('span', 'ico');
    mark.innerHTML = iconSvg(icon, 16);
    button.append(mark);
  }
  const text = el('span', 'label', label);
  if (sub) text.append(el('span', 'sub', sub));
  button.append(text);
  if (hint) button.append(el('span', 'hint', hint));
  if (id) button.dataset.id = id;
  root.append(button);
  return button;
}

/* The account menu shows the saved sites, never a password. The Passwords
   page is the one place that reveals a secret. */
function passwordSection(vault) {
  const section = el('section', 'pm-section');
  const head = el('div', 'pm-section-head');
  head.append(el('span', null, 'Passwords'));
  const entries = Array.isArray(vault.entries) ? vault.entries : [];
  const hint = !vault.enabled ? 'Incognito'
    : !vault.unlocked ? 'Locked'
      : entries.length ? entries.length + ' saved' : '';
  if (hint) head.append(el('span', 'hint', hint));
  section.append(head);

  if (!vault.enabled) {
    section.append(el('p', 'pm-empty', 'Saved passwords are off in incognito.'));
  } else if (!vault.unlocked) {
    row(section, { id: 'passwords', label: 'Unlock saved passwords', sub: 'Enter your Yoph account password', hint: 'Locked', icon: 'key' });
  } else if (!entries.length) {
    section.append(el('p', 'pm-empty', 'No saved passwords yet.'));
  } else {
    for (const entry of entries.slice(0, 4)) {
      const button = el('button', 'pm-entry');
      button.type = 'button';
      button.dataset.id = 'passwords';
      let site = String(entry.origin || '');
      try { site = new URL(site).host.replace(/^www\./, ''); } catch { /* keep the stored text */ }
      button.append(
        el('span', 'pm-entry-site', site),
        el('span', 'pm-entry-user', entry.username || 'No username'),
      );
      section.append(button);
    }
    if (entries.length > 4) {
      section.append(el('p', 'pm-empty', 'and ' + (entries.length - 4) + ' more'));
    }
  }
  if (vault.enabled && vault.unlocked) {
    row(section, { id: 'passwords', label: entries.length ? 'Manage passwords' : 'Open Passwords', icon: 'key' });
  } else if (!vault.enabled) {
    row(section, { id: 'passwords', label: 'Open Passwords', icon: 'key' });
  }
  return section;
}

/* --------------------------------------------------------------- account */
function account(root) {
  root.className = 'pop account';
  const user = data.user || {};
  const who = el('div', 'who');
  const face = el('div', 'avatar');
  const pictureRef = String(user.avatarPicture || user.avatarImage || '');
  const picture = /^https:|^data:image\//.test(pictureRef) ? pictureRef : '';
  if (picture) {
    const img = el('img');
    img.src = picture;
    img.alt = '';
    face.append(img);
  } else {
    const emoji = String(user.avatarEmoji || '').trim();
    face.textContent = emoji && emoji !== '?' ? emoji : String(user.name || '?').slice(0, 1).toUpperCase();
  }
  who.append(face);
  const text = el('div');
  text.append(el('b', null, user.name || 'Signed in'), el('span', null, data.sync || 'Signed in'));
  who.append(text);
  root.append(who, el('hr'));

  const vault = data.passwords || null;
  const signedIn = Boolean(vault && vault.signedIn);
  if (signedIn) root.append(passwordSection(vault), el('hr'));
  const rows = [
    ['settings', 'Settings', 'Ctrl+,', 'settings'],
    ['history', 'History', 'Ctrl+H', 'history'],
    ['bookmarks', 'Bookmarks', '', 'bookmark'],
    ['cookies', 'Cookies', '', 'cookie'],
    ...(signedIn ? [] : [['passwords', 'Passwords', '', 'key']]),
    ['sync', 'Sync now', '', 'sync'],
    ['incognito', data.incognito ? 'Incognito mode on' : 'Incognito mode', data.incognito ? 'On' : 'Off', 'shield'],
    ['signout', 'Sign out', '', 'logout'],
  ];
  for (const [id, label, hint, icon] of rows) row(root, { id, label, hint, icon });
  root.append(el('hr'));

  const update = data.update || {};
  row(root, {
    id: 'update',
    label: update.checking ? 'Checking for updates…' : update.available ? `Update to ${update.version}` : 'Check for updates',
    hint: update.available ? 'Download' : '',
    accent: Boolean(update.available),
    icon: 'update',
  });
  row(root, { id: 'about', label: 'Status', hint: 'v' + (data.version || ''), icon: 'info' });

  root.addEventListener('click', async event => {
    const button = event.target.closest('button[data-id]');
    if (!button) return;
    const id = button.dataset.id;
    if (id === 'settings') { await invoke('tab.new', { url: 'yoph://settings' }); close(); return; }
    if (id === 'history') { await invoke('tab.new', { url: 'yoph://history' }); close(); return; }
    if (id === 'bookmarks') { await invoke('tab.new', { url: 'yoph://bookmarks' }); close(); return; }
    if (id === 'cookies') { await invoke('tab.new', { url: 'yoph://cookies' }); close(); return; }
    if (id === 'passwords') { await invoke('tab.new', { url: 'yoph://passwords' }); close(); return; }
    if (id === 'sync') {
      button.querySelector('.hint').textContent = 'Saving…';
      const result = await invoke('sync.now');
      if (result && result.ok) close();
      else button.querySelector('.hint').textContent = (result && result.message) || 'Could not save';
      return;
    }
    if (id === 'signout') { await invoke('account.signout'); close(); return; }
    if (id === 'incognito') { await invoke('incognito.toggle'); close(); return; }
    if (id === 'about') {
      /* The status page, with the browser's own changes already chosen: this
         menu is about Yophuim, so the list opens on the app. */
      await invoke('shell.openExternal', { url: 'https://yoph-kill.github.io/yoph-tools/status.html?area=app' });
      close();
      return;
    }
    if (id === 'update') {
      const update = data.update || {};
      if (update.available) {
        /* The installer is fetched by the browser itself, so its progress is
           on the download button and it waits in the downloads menu. */
        const started = await invoke('download.update');
        if (started && started.ok) close();
        else hintOf(button).textContent = (started && started.message) || 'Could not start the download.';
        return;
      }
      /* The menu stays open while the check runs. It used to close the moment
         the answer arrived, so the answer - which is the only reason to press
         it - was never seen. */
      const label = button.querySelector('.label');
      const hint = hintOf(button);
      label.textContent = 'Checking for updates…';
      hint.textContent = '';
      button.disabled = true;
      const result = await invoke('update.check', { force: true });
      button.disabled = false;
      if (!result || result.ok === false) {
        label.textContent = 'Check for updates';
        hint.textContent = (result && result.message) || 'Could not check';
        return;
      }
      data.update = { ...update, ...result };
      if (result.available) {
        label.textContent = `Update to ${result.version}`;
        hint.textContent = 'Download';
        button.className = 'row accent';
      } else {
        label.textContent = 'Up to date';
        hint.textContent = 'Checked just now';
      }
      return;
    }
  });
}

/* ---------------------------------------------------------------- sign in */
function signin(root) {
  root.append(el('p', 'note', 'Sign in to keep bookmarks, history, settings and chats in your Yoph account.'));

  const form = el('form');
  const username = el('input');
  username.name = 'username';
  username.placeholder = 'Username';
  username.autocomplete = 'username';
  username.spellcheck = false;
  const password = el('input');
  password.name = 'password';
  password.type = 'password';
  password.placeholder = 'Password';
  password.autocomplete = 'current-password';
  const submit = el('button', 'primary', 'Sign in');
  submit.type = 'submit';
  const create = el('button', 'row', 'Create an account');
  create.type = 'button';
  create.dataset.id = 'create';
  const error = el('p', 'note bad');
  error.hidden = true;
  form.append(username, password, submit, create, error);
  root.append(form);

  form.addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = true;
    error.hidden = true;
    const result = await invoke('account.signin', {
      username: username.value.trim(), password: password.value,
    });
    submit.disabled = false;
    if (result && result.ok) {
      close();
      return;
    }
    error.textContent = (result && result.message) || 'That did not work.';
    error.hidden = false;
    measure();
  });

  /* Cookies and settings belong to the browser, not to the account, so they
     stay within reach before signing in. */
  root.append(el('hr'));
  for (const [id, label, icon] of [['settings', 'Settings', 'settings'], ['cookies', 'Cookies', 'cookie'], ['incognito', data.incognito ? 'Incognito mode on' : 'Incognito mode', 'shield']]) {
    row(root, { id, label, icon });
  }
  root.addEventListener('click', async event => {
    const button = event.target.closest('button[data-id]');
    if (!button) return;
    const id = button.dataset.id;
    if (id === 'create') {
      await invoke('tab.new', { url: data.signup || 'https://yoph-kill.github.io/yoph-tools/signup.html' });
      close();
      return;
    }
    if (id === 'settings') { await invoke('tab.new', { url: 'yoph://settings' }); close(); }
    if (id === 'cookies') { await invoke('tab.new', { url: 'yoph://cookies' }); close(); }
    if (id === 'incognito') { await invoke('incognito.toggle'); close(); }
  });

  setTimeout(() => username.focus(), 30);
}

/* ------------------------------------------------------------- suggestions */
function suggest(root) {
  const items = Array.isArray(data.items) ? data.items : [];
  items.forEach((item, index) => {
    const button = el('button', 'srow' + (index === data.picked ? ' picked' : ''));
    button.type = 'button';
    button.append(el('span', 'kind', item.kind === 'bookmark' ? 'Bookmark' : 'History'));
    const body = el('span', 'body');
    body.append(el('b', null, item.title || item.url), el('span', 'url', item.url));
    button.append(body);
    button.addEventListener('mousedown', event => {
      event.preventDefault();
      invoke('nav.go', { text: item.url });
      close();
    });
    root.append(button);
  });
}

/* ------------------------------------------------------------------ chats */
function chats(root) {
  const head = el('div', 'head');
  const mark = el('span', 'sparkle');
  mark.innerHTML = iconSvg('sparkle', 16);
  head.append(mark, el('span', null, 'Your chats'), el('span', 'grow'));
  root.append(head);

  row(root, { id: 'new', label: 'New chat', hint: 'Ctrl+Shift+N', accent: true, icon: 'plus' });
  const list = Array.isArray(data.chats) ? data.chats : [];
  if (list.length === 0) {
    root.append(el('p', 'note', 'No chats yet. Ask something and it is saved to your account.'));
  }
  for (const chat of list) {
    row(root, {
      id: 'chat:' + chat.fileId,
      label: chat.name || 'Chat',
      sub: chat.sub || '',
      picked: chat.fileId === data.current,
    });
  }
  root.addEventListener('click', async event => {
    const button = event.target.closest('button[data-id]');
    if (!button) return;
    const id = button.dataset.id;
    if (id === 'new') await invoke('chats.new');
    else if (id.startsWith('chat:')) await invoke('chats.open', { fileId: id.slice(5) });
    close();
  });
}

/* ------------------------------------------------------------- bookmarks */
function bookmarks(root) {
  const items = Array.isArray(data.items) ? data.items : [];
  root.append(el('p', 'note', 'More bookmarks'));
  for (const item of items) {
    const button = el('button', 'row');
    button.type = 'button';
    button.title = item.url;
    const label = el('span', 'label', item.title || item.url);
    button.append(label);
    button.addEventListener('mousedown', event => {
      event.preventDefault();
      invoke('nav.go', { text: item.url });
      close();
    });
    root.append(button);
  }
}

/* --------------------------------------------------------------- bookmark */
function bookmark(root) {
  const item = data.item || {};
  const form = el('form');
  const title = el('input');
  title.name = 'title';
  title.placeholder = 'Name';
  title.value = item.title || '';
  const url = el('input');
  url.name = 'url';
  url.placeholder = 'Address';
  url.value = item.url || '';
  url.spellcheck = false;
  const buttons = el('div', 'buttons');
  const save = el('button', 'primary', 'Save');
  save.type = 'submit';
  const remove = el('button', 'ghost', 'Remove');
  remove.type = 'button';
  buttons.append(save, remove);
  const error = el('p', 'note bad');
  error.hidden = true;
  form.append(title, url, buttons, error);
  root.append(form);

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const result = await invoke('bookmark.update', { id: item.id, title: title.value, url: url.value });
    if (result && result.ok) close();
    else {
      error.textContent = (result && result.message) || 'That address cannot be saved.';
      error.hidden = false;
      measure();
    }
  });

  remove.addEventListener('click', async () => {
    await invoke('bookmark.remove', { id: item.id });
    close();
  });

  setTimeout(() => { title.focus(); title.select(); }, 30);
}

/* --------------------------------------------------------------- downloads */
const DOWNLOAD_ACTIONS = {
  open: 'download.open',
  install: 'download.open',
  show: 'download.show',
  pause: 'download.pause',
  resume: 'download.resume',
  cancel: 'download.cancel',
  retry: 'download.retry',
  remove: 'download.remove',
  clear: 'download.clear',
};

function downloads(root) {
  root.className = 'pop downloads';
  const items = Array.isArray(data.items) ? data.items : [];

  const head = el('div', 'head');
  const mark = el('span', 'sparkle');
  mark.innerHTML = iconSvg('download', 14);
  head.append(mark, el('span', null, 'Downloads'), el('span', 'grow'));
  if (items.some(item => !item.pause && !item.resume)) {
    const clear = el('button', 'link', 'Clear all');
    clear.type = 'button';
    clear.dataset.id = 'clear';
    head.append(clear);
  }
  root.append(head);

  if (data.error) root.append(el('p', 'note bad', data.error));

  if (items.length === 0) {
    const empty = el('div', 'dl-empty');
    const glyph = el('span', 'dl-glyph');
    glyph.innerHTML = iconSvg('download', 26);
    empty.append(glyph, el('p', 'note', 'Files you download appear here.'));
    root.append(empty);
    return;
  }

  for (const item of items) {
    const card = el('div', 'dl-row'
      + (item.state === 'completed' ? ' done' : '')
      + (item.state === 'cancelled' ? ' cancelled' : ''));
    const body = el('div', 'dl-body');
    const name = el('b', 'dl-name', item.name);
    name.title = item.name;
    body.append(name, el('span', 'dl-detail', item.detail));
    if (item.state === 'progress' || item.state === 'paused') {
      const bar = el('div', 'dl-bar');
      const fill = el('i');
      if (item.percent >= 0) fill.style.width = item.percent + '%';
      else fill.className = 'unknown';
      bar.append(fill);
      body.append(bar);
    }
    card.append(body);

    const actions = el('div', 'dl-actions');
    const add = (id, iconName, title) => {
      const button = el('button', 'dl-btn');
      button.type = 'button';
      button.dataset.id = id;
      button.dataset.row = item.id;
      button.title = title;
      button.setAttribute('aria-label', title);
      button.innerHTML = iconSvg(iconName, 14);
      actions.append(button);
    };
    if (item.install) add('install', 'update', 'Install');
    else if (item.open) add('open', 'external', 'Open');
    if (item.pause) add('pause', 'pause', 'Pause');
    if (item.resume) add('resume', 'play', 'Resume');
    if (item.cancel) add('cancel', 'close', 'Cancel');
    if (item.retry) add('retry', 'reload', 'Retry');
    if (item.open || item.install) add('show', 'folder', 'Show in folder');
    if (item.remove) add('remove', 'close', 'Remove from list');
    card.append(actions);

    /* A finished file opens when the row itself is pressed, the way a browser
       does it; the buttons stay for everything else. */
    if (item.open || item.install) {
      card.classList.add('clickable');
      card.addEventListener('click', event => {
        if (event.target.closest('button')) return;
        runDownload('open', item.id);
      });
    }
    root.append(card);
  }

  const foot = el('div', 'dl-foot');
  const folder = el('button', 'link', 'Open downloads folder');
  folder.type = 'button';
  folder.dataset.id = 'folder';
  foot.append(folder);
  root.append(foot);

  root.addEventListener('click', event => {
    const button = event.target.closest('button[data-id]');
    if (!button) return;
    const id = button.dataset.id;
    if (id === 'clear') { runDownload('clear'); return; }
    if (id === 'folder') { invoke('download.folder'); close(); return; }
    runDownload(id, button.dataset.row);
  });
}

async function runDownload(action, id) {
  const type = DOWNLOAD_ACTIONS[action];
  if (!type) return;
  const result = await invoke(type, id ? { id } : {});
  if (result && result.ok === false) {
    data = { ...data, error: result.message || 'That did not work.' };
    paint();
    return;
  }
  if (result && Array.isArray(result.items)) {
    data = {
      ...data,
      items: result.items,
      active: result.active,
      unseen: result.unseen,
      progress: result.progress,
      paused: result.paused,
      error: '',
    };
    paint();
  }
}

/* ---------------------------------------------------------- save password */
/* The card is shown after the person has left the login page. The credential
   is already held by the main process; this form only lets them correct it. */
function passwordSave(root) {
  root.className = 'pop password-save';
  const update = data.mode === 'update';
  const head = el('div', 'head');
  const mark = el('span', 'sparkle');
  mark.innerHTML = iconSvg('key', 15);
  head.append(mark, el('span', null, update ? 'Update saved password?' : 'Save this password?'), el('span', 'grow'));
  root.append(head);

  const site = el('p', 'pm-site', String(data.origin || ''));
  root.append(site);

  const form = el('form');
  const username = el('input');
  username.name = 'username';
  username.placeholder = 'Username or email';
  username.autocomplete = 'off';
  username.spellcheck = false;
  username.value = String(data.username || '');
  const password = el('input');
  password.name = 'password';
  password.type = 'password';
  password.placeholder = 'Password';
  password.autocomplete = 'off';
  password.value = String(data.password || '');

  const reveal = el('button', 'link pm-show', 'Show');
  reveal.type = 'button';
  reveal.addEventListener('click', () => {
    const shown = password.type === 'text';
    password.type = shown ? 'password' : 'text';
    reveal.textContent = shown ? 'Show' : 'Hide';
  });

  const locked = Boolean(data.locked);
  let unlock = null;
  if (locked) {
    unlock = el('input');
    unlock.name = 'unlock';
    unlock.type = 'password';
    unlock.placeholder = 'Yoph account password';
    unlock.autocomplete = 'current-password';
  }

  const buttons = el('div', 'buttons');
  const cancel = el('button', 'ghost', 'Cancel');
  cancel.type = 'button';
  const save = el('button', 'primary', update ? 'Update' : 'Save');
  save.type = 'submit';
  buttons.append(cancel, save);
  const error = el('p', 'note bad');
  error.hidden = true;
  if (locked) {
    const hint = el('p', 'pm-hint', 'Enter your Yoph account password to unlock the vault. It never leaves this device.');
    form.append(username, password, reveal, unlock, hint, buttons, error);
  } else {
    form.append(username, password, reveal, buttons, error);
  }
  root.append(form);

  form.addEventListener('submit', async event => {
    event.preventDefault();
    save.disabled = true;
    const payload = { choice: 'save', username: username.value, password: password.value };
    if (locked) payload.unlock = unlock.value;
    const result = await invoke('password.confirm', payload);
    save.disabled = false;
    if (result && result.ok) close();
    else {
      error.textContent = (result && result.message) || 'That password could not be saved.';
      error.hidden = false;
      measure();
    }
  });
  cancel.addEventListener('click', async () => {
    await invoke('password.confirm', { choice: 'cancel' });
    close();
  });

  setTimeout(() => {
    if (locked) unlock.focus();
    else { password.focus(); password.select(); }
  }, 30);
}

/* ------------------------------------------------------------- permissions */
/* The question a site gets when its answer is Ask. The answer is remembered
   for that site, so the same question does not return until it is changed on
   the Permissions page. */
function permissionPrompt(root) {
  root.className = 'pop permission-prompt';
  const labels = {
    camera: 'camera', microphone: 'microphone', geolocation: 'location',
    notifications: 'notifications', clipboard: 'clipboard', fullscreen: 'full screen',
  };
  const keys = Array.isArray(data.keys) ? data.keys.filter(key => labels[key]) : [];
  const names = keys.map(key => labels[key]);
  const title = names.length === 1
    ? `Allow ${names[0]}?`
    : names.length > 1 ? 'Allow these permissions?' : 'Allow this site?';

  const head = el('div', 'head');
  const mark = el('span', 'sparkle');
  mark.innerHTML = iconSvg('shield', 15);
  head.append(mark, el('span', null, 'Site permission'), el('span', 'grow'));
  root.append(head, el('p', 'pm-site', String(data.origin || '')), el('p', 'perm-title', title));
  if (names.length > 1) root.append(el('p', 'note', names.join(', ')));
  root.append(el('p', 'note', 'The site will remember this answer. You can change it under the lock at any time.'));

  const buttons = el('div', 'buttons');
  const block = el('button', 'ghost', 'Block');
  block.type = 'button';
  block.dataset.id = 'block';
  const allow = el('button', 'primary', 'Allow');
  allow.type = 'button';
  allow.dataset.id = 'allow';
  buttons.append(block, allow);
  root.append(buttons);

  root.addEventListener('click', async event => {
    const button = event.target.closest('button[data-id]');
    if (!button) return;
    button.disabled = true;
    await invoke('permission.answer', { choice: button.dataset.id });
    close();
  });
}

/* ------------------------------------------------------------------ paint */
function paint() {
  /* A fresh root every time: the painters below attach their click handler to
     it, and a listener left on the old node would fire once more for every
     repaint — eight opens of the account menu, eight settings tabs. */
  const previous = $('pop');
  const root = previous.cloneNode(false);
  root.className = 'pop';
  previous.replaceWith(root);
  if (window.yophTheme) window.yophTheme.apply(data.theme);
  const kind = data.kind;
  if (kind === 'account') account(root);
  else if (kind === 'signin') signin(root);
  else if (kind === 'suggest') suggest(root);
  else if (kind === 'chats') chats(root);
  else if (kind === 'bookmark') bookmark(root);
  else if (kind === 'bookmarks') bookmarks(root);
  else if (kind === 'downloads') downloads(root);
  else if (kind === 'password-save') passwordSave(root);
  else if (kind === 'permission') permissionPrompt(root);
  measure();
}

window.yoph.onEvent(event => {
  if (!event || event.type !== 'popover') return;
  data = event.payload || { kind: 'none' };
  paint();
});

invoke('popover.state').then(payload => {
  if (payload && payload.kind && payload.kind !== 'none') {
    data = payload;
    paint();
  }
});
