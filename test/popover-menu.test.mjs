import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createDocument } from './fakes/dom.mjs';

const source = fs.readFileSync(new URL('../src/renderer/popover.js', import.meta.url), 'utf8');

/** The menu renderer, running against the fake document, with every call it
    makes to the main process recorded. */
function mount({ answer = () => ({ ok: true }) } = {}) {
  const { document, root, body } = createDocument();
  const calls = [];
  let onEvent = () => {};
  const window = {
    yoph: {
      invoke: async (type, payload = {}) => { calls.push({ type, payload }); return answer(type, payload); },
      onEvent: handler => { onEvent = handler; },
    },
  };
  const context = vm.createContext({
    window,
    document,
    URL,
    setTimeout,
    clearTimeout,
    console,
    iconSvg: () => '<svg></svg>',
  });
  vm.runInContext(source, context);
  return {
    calls,
    body,
    /** Draw the menu the way the main process would. */
    draw: payload => onEvent({ type: 'popover', payload }),
    settle: () => new Promise(resolve => setTimeout(resolve, 20)),
  };
}

function findById(node, id) {
  for (const child of node.children) {
    if (child.dataset && child.dataset.id === id) return child;
    const found = findById(child, id);
    if (found) return found;
  }
  return null;
}

test('one click on Settings opens one tab, however often the menu was drawn', async () => {
  const menu = mount();
  for (let i = 0; i < 8; i += 1) menu.draw({ kind: 'account', user: { name: 'Ada' }, version: '0.2.1' });
  await menu.settle();

  const settings = findById(menu.body, 'settings');
  assert.ok(settings, 'the account menu has a Settings row');
  settings.click();
  await menu.settle();

  const opened = menu.calls.filter(call => call.type === 'tab.new');
  assert.equal(opened.length, 1, `eight repaints must not open eight tabs, opened ${opened.length}`);
  assert.equal(opened[0].payload.url, 'yoph://settings');
});

/* ------------------------------------------------------- signed out menu */
const idsIn = node => {
  const found = [];
  const walk = child => {
    if (child.dataset && child.dataset.id) found.push(child.dataset.id);
    for (const grand of child.children) walk(grand);
  };
  for (const child of node.children) walk(child);
  return found;
};

test('signed out, the menu leads with Sign in and keeps what needs no account', async () => {
  const menu = mount();
  menu.draw({ kind: 'account', signedIn: false, version: '0.3.0', update: {} });
  await menu.settle();

  const ids = idsIn(menu.body);
  assert.equal(ids[0], 'signin', 'the reason to open the menu comes first');
  for (const id of ['settings', 'history', 'bookmarks', 'cookies', 'passwords', 'incognito', 'update', 'about']) {
    assert.ok(ids.includes(id), `a signed-out menu still offers ${id}`);
  }
  assert.ok(!ids.includes('sync'), 'Sync now needs an account');
  assert.ok(!ids.includes('signout'), 'and so does Sign out');

  findById(menu.body, 'signin').click();
  await menu.settle();
  assert.deepEqual(
    menu.calls.filter(call => call.type === 'account.prompt').length,
    1,
    'pressing it asks the shell for the site page, which can ask for a code',
  );
  assert.ok(menu.calls.some(call => call.type === 'popover.close'), 'and the menu gets out of the way');
});

test('signed in, the menu has no sign-in row and brings back Sync now and Sign out', async () => {
  const menu = mount();
  menu.draw({ kind: 'account', signedIn: true, user: { name: 'Ada' }, version: '0.3.0', update: {} });
  await menu.settle();

  const ids = idsIn(menu.body);
  assert.ok(!ids.includes('signin'), 'nothing to sign in to');
  assert.ok(ids.includes('sync') && ids.includes('signout'), 'the account rows are back');
});

test('a menu the window cut short is the only one that scrolls', async () => {
  const roomy = mount({ answer: type => (type === 'popover.size' ? { ok: true, bounds: { height: 120 } } : { ok: true }) });
  roomy.draw({ kind: 'account', signedIn: false, version: '0.3.0', update: {} });
  await roomy.settle();
  const roomyPop = roomy.body.children.find(child => child.className.includes('pop'));
  assert.ok(!roomyPop.className.split(' ').includes('scroll'), 'a card that fits draws no bar');

  const cramped = mount({ answer: type => (type === 'popover.size' ? { ok: true, bounds: { height: 96 } } : { ok: true }) });
  cramped.draw({ kind: 'account', signedIn: false, version: '0.3.0', update: {} });
  await cramped.settle();
  const crampedPop = cramped.body.children.find(child => child.className.includes('pop'));
  assert.ok(crampedPop.className.split(' ').includes('scroll'), 'one the window could not fit does');
});

/* --------------------------------------------------------- update check */
function textIn(node, className) {
  for (const child of node.children) {
    if (child.className === className) return child.textContent;
    const found = textIn(child, className);
    if (found != null) return found;
  }
  return null;
}

const accountMenu = () => ({ kind: 'account', user: { name: 'Ada' }, version: '0.3.0', update: {} });

test('a check for updates stays in the menu and says it is up to date', async () => {
  const menu = mount({
    answer: type => (type === 'update.check'
      ? { ok: true, checking: false, available: false, version: '', lastCheckedAt: '2026-12-12T09:00:00.000Z' }
      : { ok: true }),
  });
  menu.draw(accountMenu());
  await menu.settle();

  const update = findById(menu.body, 'update');
  update.click();
  await menu.settle();

  assert.equal(menu.calls.filter(call => call.type === 'popover.close').length, 0, 'the menu stays open');
  assert.equal(textIn(update, 'label'), 'Up to date');
  assert.equal(textIn(update, 'hint'), 'Checked just now');
  assert.ok(menu.calls.some(call => call.type === 'update.check' && call.payload.force), 'it asks the shell for a real check');
});

test('a found update turns the row into the download, still inside the menu', async () => {
  const menu = mount({
    answer: type => (type === 'update.check'
      ? { ok: true, checking: false, available: true, version: '0.3.1' }
      : { ok: true }),
  });
  menu.draw(accountMenu());
  await menu.settle();

  const update = findById(menu.body, 'update');
  update.click();
  await menu.settle();

  assert.equal(menu.calls.filter(call => call.type === 'popover.close').length, 0);
  assert.equal(textIn(update, 'label'), 'Update to 0.3.1');
  assert.equal(textIn(update, 'hint'), 'Download');
  assert.match(update.className, /accent/, 'and it is the row that wants pressing');

  update.click();
  await menu.settle();
  assert.deepEqual(
    menu.calls.filter(call => call.type === 'download.update').map(call => call.type),
    ['download.update'],
    'the second press downloads the installer, not another check',
  );
  assert.ok(menu.calls.some(call => call.type === 'popover.close'), 'and then the menu may go');
});

test('a failed check says why, and the row can be pressed again', async () => {
  const menu = mount({
    answer: type => (type === 'update.check'
      ? { ok: false, message: 'Could not reach the server.' }
      : { ok: true }),
  });
  menu.draw(accountMenu());
  await menu.settle();

  const update = findById(menu.body, 'update');
  update.click();
  await menu.settle();

  assert.equal(textIn(update, 'label'), 'Check for updates');
  assert.equal(textIn(update, 'hint'), 'Could not reach the server.');
  assert.equal(update.disabled, false, 'the row is pressable again');
  assert.equal(menu.calls.filter(call => call.type === 'popover.close').length, 0);
});

/* ------------------------------------------------------------- downloads */
const moving = {
  id: 'd1', name: 'report.pdf', state: 'progress', kind: 'file', percent: 42,
  detail: '4.20 MB of 10.0 MB · 1.20 MB/s', pause: true, cancel: true,
};

test('the downloads menu lists a file with the buttons that can act on it', async () => {
  const menu = mount();
  menu.draw({ kind: 'downloads', items: [moving], active: 1, unseen: 0 });
  await menu.settle();

  const row = menu.body.querySelector('.dl-row');
  assert.ok(row, 'one row per file');
  assert.equal(textIn(row, 'dl-name'), 'report.pdf');
  assert.equal(textIn(row, 'dl-detail'), '4.20 MB of 10.0 MB · 1.20 MB/s');
  assert.ok(row.querySelector('.dl-bar'), 'a moving file has a bar');
  assert.ok(findById(menu.body, 'pause'), 'pause is offered');
  assert.ok(findById(menu.body, 'cancel'), 'cancel is offered');
  assert.equal(findById(menu.body, 'open'), null, 'nothing to open yet');
  assert.equal(findById(menu.body, 'clear'), null, 'nothing finished to clear');
});

test('a press on pause asks the shell, then draws the answer', async () => {
  const paused = { ...moving, state: 'paused', detail: 'Paused · 4.20 MB of 10.0 MB', pause: false, resume: true };
  const menu = mount({
    answer: type => (type === 'download.pause'
      ? { ok: true, items: [paused], active: 1, unseen: 0, progress: 42, paused: true }
      : { ok: true }),
  });
  menu.draw({ kind: 'downloads', items: [moving], active: 1, unseen: 0 });
  await menu.settle();

  findById(menu.body, 'pause').click();
  await menu.settle();

  const call = menu.calls.find(entry => entry.type === 'download.pause');
  assert.equal(call.payload.id, 'd1', 'the row is named, not guessed');
  assert.equal(textIn(menu.body.querySelector('.dl-row'), 'dl-detail'), paused.detail);
  assert.ok(findById(menu.body, 'resume'), 'the row now offers resume');
  assert.equal(findById(menu.body, 'pause'), null);
});

test('a finished file opens from the row, and offers Show in folder', async () => {
  const done = {
    id: 'd2', name: 'Yophuim-Setup-0.7.0.exe', state: 'completed', kind: 'update',
    percent: 100, detail: '86.2 MB', open: true, install: true, remove: true,
  };
  const menu = mount();
  menu.draw({ kind: 'downloads', items: [done], active: 0, unseen: 1 });
  await menu.settle();

  const row = menu.body.querySelector('.dl-row');
  assert.match(row.className, /clickable/);
  assert.ok(findById(menu.body, 'install'), 'an installer says Install');
  assert.ok(findById(menu.body, 'show'), 'and can be shown in its folder');
  assert.ok(findById(menu.body, 'clear'), 'and the list can be cleared');

  row.click();
  await menu.settle();
  assert.deepEqual(
    menu.calls.filter(entry => entry.type === 'download.open').map(entry => entry.payload.id),
    ['d2'],
    'a press on the row opens the file',
  );
});

test('a failed file offers a retry, and Clear all asks for one thing', async () => {
  const failed = {
    id: 'd3', name: 'big.iso', state: 'failed', kind: 'file', percent: 12,
    detail: 'Failed · check your connection', retry: true, remove: true,
  };
  const menu = mount({ answer: type => (type === 'download.clear' ? { ok: true, items: [], active: 0, unseen: 0 } : { ok: true }) });
  menu.draw({ kind: 'downloads', items: [failed], active: 0, unseen: 1 });
  await menu.settle();

  assert.ok(findById(menu.body, 'retry'));
  findById(menu.body, 'clear').click();
  await menu.settle();
  assert.equal(menu.calls.filter(entry => entry.type === 'download.clear').length, 1);
  assert.ok(menu.body.querySelector('.dl-empty'), 'the list is empty again');
});

test('an empty list says what the menu is for, with no text in the skeleton', async () => {
  const menu = mount();
  menu.draw({ kind: 'downloads', items: [], active: 0, unseen: 0 });
  await menu.settle();
  const empty = menu.body.querySelector('.dl-empty');
  assert.ok(empty);
  assert.match(textIn(empty, 'note'), /download/i);
  assert.ok(!findById(menu.body, 'clear'), 'nothing to clear');
});

function findClass(node, className) {
  for (const child of node.children) {
    if (child.className === className) return child;
    const found = findClass(child, className);
    if (found) return found;
  }
  return null;
}

test('the account menu offers Manage passwords without previewing saved sites', async () => {
  const menu = mount();
  menu.draw({
    ...accountMenu(),
    passwords: {
      signedIn: true, enabled: true, unlocked: true, count: 2,
      entries: [
        { id: 'pw_1', origin: 'https://www.example.com', username: 'ada@example.com' },
        { id: 'pw_2', origin: 'https://mail.example.org', username: 'ada' },
      ],
    },
  });
  await menu.settle();

  assert.equal(findClass(menu.body, 'pm-section'), null, 'the account menu has no preview section');
  assert.equal(findClass(menu.body, 'pm-entry'), null, 'no saved site is listed in the menu');
  const manage = findById(menu.body, 'passwords');
  assert.ok(manage, 'the account menu has a Manage passwords button');
  assert.equal(textIn(manage, 'label'), 'Manage passwords');
  manage.click();
  await menu.settle();
  assert.deepEqual(menu.calls.filter(call => call.type === 'tab.new').map(call => call.payload.url), ['yoph://passwords']);
});

test('the account menu opens the Passwords page', async () => {
  const menu = mount();
  menu.draw(accountMenu());
  await menu.settle();

  const passwords = findById(menu.body, 'passwords');
  assert.ok(passwords, 'the account menu has a Passwords row');
  passwords.click();
  await menu.settle();

  const opened = menu.calls.filter(call => call.type === 'tab.new');
  assert.deepEqual(opened.map(call => call.payload.url), ['yoph://passwords']);
});

test('the save-password card names the site and cancels without saving', async () => {
  const menu = mount();
  menu.draw({
    kind: 'password-save', origin: 'https://example.com',
    username: 'ada@example.com', password: 'hunter2', mode: 'update',
  });
  await menu.settle();

  assert.equal(textIn(menu.body, 'pm-site'), 'https://example.com');
  const fields = [];
  const walk = node => {
    if (node.tagName === 'INPUT') fields.push({ name: node.name, type: node.type, value: node.value });
    for (const child of node.children) walk(child);
  };
  walk(menu.body);
  assert.deepEqual(fields.map(field => field.name), ['username', 'password']);
  assert.equal(fields[0].value, 'ada@example.com');
  assert.equal(fields[1].value, 'hunter2');
  assert.equal(fields[1].type, 'password', 'the password starts masked');

  let cancel = null;
  const find = node => {
    if (node.tagName === 'BUTTON' && node.textContent === 'Cancel') cancel = node;
    for (const child of node.children) find(child);
  };
  find(menu.body);
  assert.ok(cancel, 'the card offers a way out');
  cancel.click();
  await menu.settle();

  const call = menu.calls.find(entry => entry.type === 'password.confirm');
  assert.ok(call, 'the answer goes back to the main process');
  assert.equal(call.payload.choice, 'cancel');
  assert.ok(menu.calls.some(entry => entry.type === 'popover.close'));
});

test('a locked save card sends the account password with the save', async () => {
  const menu = mount();
  menu.draw({
    kind: 'password-save', origin: 'https://example.com',
    username: 'ada@example.com', password: 'hunter2', mode: 'save',
    locked: true, hasVault: false,
  });
  await menu.settle();

  const fields = [];
  const walk = node => {
    if (node.tagName === 'INPUT') fields.push(node);
    for (const child of node.children) walk(child);
  };
  walk(menu.body);
  assert.deepEqual(fields.map(field => field.name), ['username', 'password', 'unlock']);
  assert.equal(fields[2].type, 'password', 'the account password starts masked');
  fields[2].value = 'correct horse battery staple';

  let form = null;
  const find = node => {
    if (node.tagName === 'FORM') form = node;
    for (const child of node.children) find(child);
  };
  find(menu.body);
  assert.ok(form, 'the card is a form');
  const event = { preventDefault() {}, target: form };
  for (const handler of form.listeners.get('submit') || []) handler(event);
  await menu.settle();

  const call = menu.calls.find(entry => entry.type === 'password.confirm');
  assert.ok(call, 'the answer goes back to the main process');
  assert.equal(call.payload.choice, 'save');
  assert.equal(call.payload.unlock, 'correct horse battery staple');
});

test('a permission card names the site and answers once', async () => {
  const menu = mount();
  menu.draw({ kind: 'permission', origin: 'https://example.com', keys: ['camera', 'microphone'] });
  await menu.settle();

  assert.match(textIn(menu.body, 'pm-site'), /example\.com/);
  assert.match(textIn(menu.body, 'perm-title'), /permissions/);
  const allow = findById(menu.body, 'allow');
  assert.ok(allow, 'the card offers Allow');
  allow.click();
  await menu.settle();

  const answer = menu.calls.find(call => call.type === 'permission.answer');
  assert.equal(answer.payload.choice, 'allow');
  assert.ok(menu.calls.some(call => call.type === 'popover.close'), 'and the card gets out of the way');
});

test('the account menu says when the vault is locked', async () => {
  const menu = mount();
  menu.draw({
    kind: 'account', user: { name: 'Ada' }, version: '0.9.2',
    passwords: { signedIn: true, enabled: true, unlocked: false, hasVault: true, count: 0 },
  });
  await menu.settle();
  const row = findById(menu.body, 'passwords');
  assert.ok(row, 'the account menu has a Passwords row');
  assert.equal(textIn(row, 'hint'), 'Locked');
});

test('a cancelled row is struck through, has no file icon, and removes with an X', async () => {
  const cancelled = {
    id: 'd4', name: 'stopped.zip', state: 'cancelled', kind: 'file', percent: 0,
    detail: 'Cancelled', retry: true, remove: true,
  };
  const menu = mount();
  menu.draw({ kind: 'downloads', items: [cancelled], active: 0, unseen: 0 });
  await menu.settle();

  const row = menu.body.querySelector('.dl-row');
  assert.match(row.className, /cancelled/);
  assert.equal(row.querySelector('.dl-glyph'), null, 'the per-file icon is gone');
  assert.equal(textIn(row, 'dl-detail'), 'Cancelled');
  assert.ok(findById(menu.body, 'remove'), 'the row can be removed');
});
