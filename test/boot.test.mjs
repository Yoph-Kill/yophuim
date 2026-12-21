import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createFakeElectron } from './fakes/electron.mjs';
import { createFakeApi } from './fakes/api.mjs';
import { start } from '../src/main/app.js';
import { createSecretStore } from '../src/main/store.js';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yophuim-boot-'));

async function boot({ dir = temp(), fetch, translateFetch, smoke = false, platform = 'win32', arch = 'x64' } = {}) {
  const fake = createFakeElectron({ userData: dir });
  const result = await start(fake.electron, {
    userData: dir,
    fetch,
    translateFetch,
    smoke,
    platform,
    arch,
    startedAt: performance.now(),
    smokeDelay: 0,
  });
  const win = result.win;
  return { ...fake, dir, result, win, chrome: win.contentView.children[0] };
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('boots into a window with the chrome and one new tab', async () => {
  const { win, chrome, result, handlers } = await boot();
  assert.equal(win.shown, true, 'the window is shown');
  assert.match(chrome.webContents.loaded[0].value, /src[\\/]renderer[\\/]index\.html$/);
  assert.equal(result.tabs.list().length, 1);
  assert.equal(result.tabs.list()[0].url, 'yoph://newtab');
  assert.ok(result.bootMs >= 0 && result.bootMs < 2000, `boot took ${result.bootMs} ms`);
  assert.ok(handlers.has('yoph:action'), 'the chrome can talk to the app');
});

test('a saved session comes back in order, with the right tab active', async () => {
  const dir = temp();
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({
    tabs: ['https://example.com', 'https://yoph-kill.github.io/yoph-tools/'],
    activeIndex: 1,
  }));
  const { result } = await boot({ dir });
  const tabs = result.tabs.list();
  assert.deepEqual(tabs.map(tab => tab.url), ['https://example.com', 'https://yoph-kill.github.io/yoph-tools/']);
  assert.equal(result.tabs.state().activeId, tabs[1].id);
});

test('the chrome can open, navigate and close tabs through one channel', async () => {
  const { ipcMain, result } = await boot();
  const invoke = payload => ipcMain.invoke('yoph:action', payload);

  const opened = await invoke({ type: 'tab.new', url: 'https://example.com' });
  assert.equal(opened.ok, true);
  assert.equal(result.tabs.list().length, 2);

  const navigated = await invoke({ type: 'nav.go', text: 'example.com/docs' });
  assert.equal(navigated.ok, true);
  assert.equal(navigated.url, 'https://example.com/docs');
  const active = result.tabs.list().find(tab => tab.id === result.tabs.state().activeId);
  assert.equal(active.url, 'https://example.com/docs');

  const searched = await invoke({ type: 'nav.go', text: 'how to boil an egg' });
  assert.equal(searched.kind, 'search');
  assert.equal(searched.url, 'https://yoph-kill.github.io/yoph-search/?q=how%20to%20boil%20an%20egg');

  const closed = await invoke({ type: 'tab.close', id: opened.id });
  assert.equal(closed.ok, true);
  assert.equal(result.tabs.list().length, 1);

  const unknown = await invoke({ type: 'does.not.exist' });
  assert.equal(unknown.ok, false);
  assert.match(unknown.message, /Unknown action/);

  const info = await invoke({ type: 'app.info' });
  assert.equal(info.ok, true);
  assert.equal(info.platform, process.platform);
  assert.ok(info.version);
});

test('bookmarking twice adds one, and the state says so', async () => {
  const { ipcMain, chrome } = await boot();
  const invoke = payload => ipcMain.invoke('yoph:action', payload);
  await invoke({ type: 'nav.go', text: 'https://example.com' });

  const first = await invoke({ type: 'bookmark.toggle', url: 'https://example.com', title: 'Example' });
  assert.equal(first.added, true);
  const added = chrome.webContents.sent.filter(message => message.channel === 'yoph:state').at(-1);
  assert.equal(added.payload.bookmarked, true, 'the star is on after adding');
  assert.equal(added.payload.bookmarks.length, 1);

  const second = await invoke({ type: 'bookmark.toggle', url: 'https://example.com', title: 'Example' });
  assert.equal(second.added, false);

  const last = chrome.webContents.sent.filter(message => message.channel === 'yoph:state').at(-1);
  assert.equal(last.payload.bookmarks.length, 0, 'the bookmark was toggled off again');
  assert.equal(last.payload.bookmarked, false, 'the star is off again');
});

test('bookmarks survive a restart', async () => {
  const dir = temp();
  const first = await boot({ dir });
  await first.ipcMain.invoke('yoph:action', { type: 'bookmark.add', url: 'https://yoph-kill.github.io/yoph-tools/', title: 'Yoph Suite' });
  first.result.win.close();
  await wait(10);

  const second = await boot({ dir });
  const data = await second.ipcMain.invoke('yoph:action', { type: 'page.data' });
  assert.equal(data.bookmarks.items.length, 1);
  assert.equal(data.bookmarks.items[0].title, 'Yoph Suite');
});

test('a signed-in boot keeps the token sealed on disk and pulls the hidden folder', async () => {
  const dir = temp();
  const api = createFakeApi();
  const store = createSecretStore({ file: path.join(dir, 'account.json'), safeStorage: null });
  store.save({ username: 'ada', token: 'token-1' });
  const raw = fs.readFileSync(path.join(dir, 'account.json'), 'utf8');
  assert.equal(raw.includes('token-1'), false, 'the token is never written in the clear');

  const { ipcMain, result } = await boot({ dir, fetch: api.fetch });
  assert.equal(result.win.shown, true);
  await wait(60);

  const state = await ipcMain.invoke('yoph:action', { type: 'account.state' });
  assert.equal(state.account.signedIn, true);
  assert.ok(api.files.some(file => file.path === '/data/yophuim'), 'the hidden folder exists in the account');
  assert.ok(api.actions().includes('auth.session'));
});

test('the AI sidebar sends the tab list and shows the answer', async () => {
  const dir = temp();
  const api = createFakeApi();
  const store = createSecretStore({ file: path.join(dir, 'account.json'), safeStorage: null });
  store.save({ username: 'ada', token: 'token-1' });

  const { ipcMain, result } = await boot({ dir, fetch: api.fetch });
  await wait(30);
  await ipcMain.invoke('yoph:action', { type: 'tab.new', url: 'https://example.com' });
  const answer = await ipcMain.invoke('yoph:action', { type: 'ai.ask', text: 'What is open?' });

  assert.equal(answer.ok, true);
  assert.match(answer.text, /tabs/);
  const call = api.calls.find(entry => entry.action === 'ai.generate');
  assert.ok(call, 'the assistant was called through the account');
  assert.match(call.body.systemInstruction.parts[0].text, /https:\/\/example\.com/);
  assert.equal(result.tabs.list().length, 2);
});

test('the AI sidebar refuses politely when signed out', async () => {
  const { ipcMain } = await boot();
  const answer = await ipcMain.invoke('yoph:action', { type: 'ai.ask', text: 'Hello?' });
  assert.equal(answer.ok, false);
  assert.match(answer.message, /Sign in/);
});

test('AI mode opens the full AI page in the current tab', async () => {
  const { ipcMain, chrome, result } = await boot();
  const tabsBefore = result.tabs.list().length;
  const activeId = result.tabs.state().activeId;

  const opened = await ipcMain.invoke('yoph:action', { type: 'ai.open', text: 'What is on this page?' });
  assert.equal(opened.ok, true);
  assert.equal(opened.id, activeId, 'the current tab becomes the AI page');
  assert.equal(result.tabs.list().length, tabsBefore, 'no extra tab is opened');
  assert.equal(result.tabs.state().activeId, activeId);

  await wait(0);
  const active = result.tabs.list().find(tab => tab.id === activeId);
  assert.equal(
    active.url,
    'https://yoph-kill.github.io/yoph-tools/ai.html?ask=What%20is%20on%20this%20page%3F',
  );

  const state = chrome.webContents.sent.filter(message => message.channel === 'yoph:state').at(-1);
  assert.equal(state.payload.layout.sidebar, false, 'the sidebar stays out of the way');

  const empty = await ipcMain.invoke('yoph:action', { type: 'ai.open', text: '   ' });
  assert.equal(empty.ok, false);
});

test('settings set from the chrome reach the window layout', async () => {
  const { ipcMain, chrome } = await boot();
  await ipcMain.invoke('yoph:action', { type: 'settings.set', patch: { bookmarksBar: false } });
  const last = chrome.webContents.sent.filter(message => message.channel === 'yoph:state').at(-1);
  assert.equal(last.payload.settings.bookmarksBar, false);
  assert.equal(last.payload.layout.chromeTop, 80);
});

test('the sidebar shrinks the page, and closing it gives the room back', async () => {
  const { ipcMain, result } = await boot();
  const page = () => result.tabs.view(result.tabs.state().activeId).bounds;
  const before = page();
  await ipcMain.invoke('yoph:action', { type: 'sidebar.set', open: true });
  const after = page();
  assert.equal(after.width, before.width - 360);
  await ipcMain.invoke('yoph:action', { type: 'sidebar.set', open: false });
  assert.equal(page().width, before.width);
});

test('the updater reads the published manifest and offers the newer version', async () => {
  const dir = temp();
  const api = createFakeApi({
    manifest: {
      version: '0.2.0',
      notes: 'Faster start.',
      api: 'https://yoph.example.test/',
      downloads: { win32: 'https://example.test/Yophuim-Setup-0.2.0.exe' },
    },
  });
  const { ipcMain, chrome, electron } = await boot({ dir, fetch: api.fetch });
  await wait(30);

  const checked = await ipcMain.invoke('yoph:action', { type: 'update.check', force: true });
  assert.equal(checked.ok, true);
  assert.equal(checked.available, true);
  assert.equal(checked.version, '0.2.0');

  const last = chrome.webContents.sent.filter(message => message.channel === 'yoph:state').at(-1);
  assert.equal(last.payload.update.available, true);

  const opened = await ipcMain.invoke('yoph:action', { type: 'update.open' });
  assert.equal(opened.ok, true);
  assert.ok(electron.shell.opened.includes('https://example.test/Yophuim-Setup-0.2.0.exe'));
});

test('the updater remembers when it last looked instead of asking on every launch', async () => {
  const dir = temp();
  const api = createFakeApi({ manifest: { version: '0.1.0', downloads: {} } });
  const first = await boot({ dir, fetch: api.fetch });
  await wait(30);
  await first.ipcMain.invoke('yoph:action', { type: 'update.check', force: true });
  const asked = api.urls.filter(url => url.includes('latest.json')).length;
  assert.equal(asked, 2, 'the launch check, then the one asked for');

  const second = await boot({ dir, fetch: api.fetch });
  await wait(30);
  const after = api.urls.filter(url => url.includes('latest.json')).length;
  assert.equal(after, 2, 'the second launch used the copy on disk');
  const cached = await second.ipcMain.invoke('yoph:action', { type: 'update.check' });
  assert.equal(cached.cached, true);
});

test('an update manifest can move the API address', async () => {
  const dir = temp();
  const api = createFakeApi({ manifest: { version: '0.1.0', api: 'https://moved.example.test/' } });
  const { ipcMain } = await boot({ dir, fetch: api.fetch });
  await wait(30);
  await ipcMain.invoke('yoph:action', { type: 'update.check', force: true });
  const state = await ipcMain.invoke('yoph:action', { type: 'account.state' });
  assert.equal(state.ok, true);
});

test('the sidebar keeps a conversation as a .yophchat file the website reads', async () => {
  const dir = temp();
  const api = createFakeApi();
  const store = createSecretStore({ file: path.join(dir, 'account.json'), safeStorage: null });
  store.save({ username: 'ada', token: 'token-1' });

  const { ipcMain } = await boot({ dir, fetch: api.fetch });
  await wait(30);

  const asked = await ipcMain.invoke('yoph:action', { type: 'chats.ask', text: 'Which tab first?' });
  assert.equal(asked.ok, true);
  assert.equal(asked.text, 'You have 1 tabs.');

  const listed = await ipcMain.invoke('yoph:action', { type: 'chats.list' });
  assert.equal(listed.messages.map(message => message.who).join(','), 'me,ai');
  const first = listed.current;
  assert.ok(api.files.some(file => file.path === '/chats' && file.type === 'folder'),
    'the website\'s own chats folder');
  const saved = api.files.find(file => file.path.startsWith('/chats/') && file.type === 'file');
  assert.match(saved.path, /\.yophchat$/);
  assert.equal(JSON.parse(saved.content).messages.length, 2);

  await ipcMain.invoke('yoph:action', { type: 'chats.new' });
  assert.equal((await ipcMain.invoke('yoph:action', { type: 'chats.list' })).current, '');

  const opened = await ipcMain.invoke('yoph:action', { type: 'chats.open', fileId: first });
  assert.equal(opened.ok, true);
  const again = await ipcMain.invoke('yoph:action', { type: 'chats.list' });
  assert.equal(again.current, first);
  assert.equal(again.messages.length, 2);
  assert.equal(again.chats.length, 1);
});

test('a menu is placed inside the window even when it is asked for at the edge', async () => {
  const { ipcMain, win } = await boot();
  const [width] = win.getContentSize();
  const opened = await ipcMain.invoke('yoph:action', {
    type: 'popover.open', kind: 'account', x: width - 4, y: 60, width: 268,
  });
  assert.equal(opened.ok, true);

  const sized = await ipcMain.invoke('yoph:action', { type: 'popover.size', height: 240 });
  assert.equal(sized.ok, true);
  assert.equal(sized.bounds.x, width - 268 - 8);
  assert.ok(sized.bounds.x + sized.bounds.width <= width);

  const state = await ipcMain.invoke('yoph:action', { type: 'popover.state' });
  assert.equal(state.kind, 'account');
  await ipcMain.invoke('yoph:action', { type: 'popover.close' });
  assert.equal(await ipcMain.invoke('yoph:action', { type: 'popover.state' }), null);
});

test('closing the last tab closes the window', async () => {
  const { ipcMain, win, result } = await boot();
  assert.equal(result.tabs.list().length, 1);

  await ipcMain.invoke('yoph:action', { type: 'tab.close', id: result.tabs.list()[0].id });
  assert.equal(result.tabs.list().length, 0);
  assert.equal(win.destroyed, true, 'an empty window does not stay open');
});

test('closing one of two tabs keeps the window open', async () => {
  const { ipcMain, win, result } = await boot();
  await ipcMain.invoke('yoph:action', { type: 'tab.new', url: 'https://example.com' });
  assert.equal(result.tabs.list().length, 2);

  await ipcMain.invoke('yoph:action', { type: 'tab.close', id: result.tabs.state().activeId });
  assert.equal(result.tabs.list().length, 1);
  assert.equal(win.destroyed, false);
});

test('signing in opens the site page once, and a second press reuses it', async () => {
  const { ipcMain, result } = await boot();
  const first = await ipcMain.invoke('yoph:action', { type: 'account.prompt' });
  assert.equal(first.ok, true, 'the sign-in tab opened');

  const signinTabs = () => result.tabs.list().filter(tab => tab.url.endsWith('/yoph-tools/signin.html'));
  assert.equal(signinTabs().length, 1, 'one tab, on the site, where codes and passkeys are asked for');

  const again = await ipcMain.invoke('yoph:action', { type: 'account.prompt' });
  assert.equal(again.id, first.id, 'a second press brings the same tab forward');
  assert.equal(signinTabs().length, 1, 'and does not open another');
});

test('a sign-in on the site signs the browser in, and the session is kept', async () => {
  const dir = temp();
  const api = createFakeApi();
  api.mint('site-token');
  const { electron, ipcMain, win } = await boot({ dir, fetch: api.fetch });
  await ipcMain.invoke('yoph:action', { type: 'tab.new', url: 'https://yoph-kill.github.io/yoph-tools/' });

  const before = await ipcMain.invoke('yoph:action', { type: 'account.state' });
  assert.equal(before.account.signedIn, false, 'nothing is signed in yet');

  await electron.session.defaultSession.cookies.set({
    name: 'yoph.token', value: 'site-token', domain: 'yoph-kill.github.io', path: '/',
  });
  await wait(80);

  const after = await ipcMain.invoke('yoph:action', { type: 'account.state' });
  assert.equal(after.account.signedIn, true, 'the site cookie is the sign-in');
  assert.equal(after.account.username, 'ada');
  assert.ok(
    api.calls.some(call => call.action === 'auth.session' && call.token === 'site-token'),
    'the token was proved before it was kept',
  );
  assert.ok(api.calls.some(call => call.action === 'files.list'), 'and the account copy came down');

  const kept = createSecretStore({ file: path.join(dir, 'account.json'), safeStorage: null }).load();
  assert.equal(kept.token, 'site-token', 'a restart has the session');
  assert.equal(kept.username, 'ada');

  const suite = win.contentView.children
    .map(view => view.webContents)
    .filter(contents => String(contents.getURL()).startsWith('https://yoph-kill.github.io/'));
  assert.equal(suite.length, 1, 'the suite tab that was already open');
  assert.ok(
    suite[0].scripts.some(code => code.includes('site-token')),
    'it was handed the same session, so the suite and the browser agree',
  );
});

test('a token the server refuses leaves the browser as it was', async () => {
  const { electron, ipcMain } = await boot({ fetch: createFakeApi().fetch });
  await electron.session.defaultSession.cookies.set({
    name: 'yoph.token', value: 'stale-token', domain: 'yoph-kill.github.io', path: '/',
  });
  await wait(80);

  const state = await ipcMain.invoke('yoph:action', { type: 'account.state' });
  assert.equal(state.account.signedIn, false, 'a session the server does not know is not a session');
});

test('signing out on the site signs the browser out, cookie and all', async () => {
  const dir = temp();
  const api = createFakeApi();
  const store = createSecretStore({ file: path.join(dir, 'account.json'), safeStorage: null });
  store.save({ username: 'ada', token: 'token-1' });
  const { electron, ipcMain } = await boot({ dir, fetch: api.fetch });
  await wait(80);

  const signedIn = await ipcMain.invoke('yoph:action', { type: 'account.state' });
  assert.equal(signedIn.account.signedIn, true, 'the stored session came back');

  await electron.session.defaultSession.cookies.set({
    name: 'yoph.token', value: 'token-1', domain: 'yoph-kill.github.io', path: '/',
  });
  await wait(80);
  await electron.session.defaultSession.cookies.remove('https://yoph-kill.github.io/', 'yoph.token');
  await wait(80);

  const signedOut = await ipcMain.invoke('yoph:action', { type: 'account.state' });
  assert.equal(signedOut.account.signedIn, false, 'the site ended the session, so this browser did too');

  const left = await electron.session.defaultSession.cookies.get({ name: 'yoph.token' });
  assert.equal(left.length, 0, 'and the cookie is not left to sign it back in');
});

test('signing out in the browser takes the site cookie with it', async () => {
  const dir = temp();
  const api = createFakeApi();
  api.mint('site-token');
  const { electron, ipcMain } = await boot({ dir, fetch: api.fetch });
  await electron.session.defaultSession.cookies.set({
    name: 'yoph.token', value: 'site-token', domain: 'yoph-kill.github.io', path: '/',
  });
  await wait(80);
  assert.equal((await ipcMain.invoke('yoph:action', { type: 'account.state' })).account.signedIn, true);

  const out = await ipcMain.invoke('yoph:action', { type: 'account.signout' });
  assert.equal(out.ok, true);

  const state = await ipcMain.invoke('yoph:action', { type: 'account.state' });
  assert.equal(state.account.signedIn, false);
  const jar = await electron.session.defaultSession.cookies.get({ name: 'yoph.token' });
  assert.equal(jar.length, 0, 'nothing is left for the site to sign it back in with');
});

test('a signed-in browser whose site cookie was never written stays signed in', async () => {
  const dir = temp();
  const api = createFakeApi();
  const store = createSecretStore({ file: path.join(dir, 'account.json'), safeStorage: null });
  store.save({ username: 'ada', token: 'token-1' });
  const { ipcMain } = await boot({ dir, fetch: api.fetch });
  await wait(80);

  const state = await ipcMain.invoke('yoph:action', { type: 'account.state' });
  assert.equal(state.account.signedIn, true, 'no cookie is not a sign-out');
});

test('a bookmark can be edited from its menu, and typing does not shut it', async () => {
  const { ipcMain, win } = await boot();
  const added = await ipcMain.invoke('yoph:action', {
    type: 'bookmark.add', url: 'https://example.com/', title: 'Example',
  });
  const id = added.item.id;

  const opened = await ipcMain.invoke('yoph:action', {
    type: 'popover.open', kind: 'bookmark', id, x: 100, y: 40, width: 320,
  });
  assert.equal(opened.ok, true);
  const state = await ipcMain.invoke('yoph:action', { type: 'popover.state' });
  assert.equal(state.item.id, id, 'the form is given the bookmark it is editing');

  const view = win.contentView.children.at(-1);
  view.webContents.emit('before-input-event', { preventDefault() {} }, { type: 'keyDown', key: 'N' });
  const still = await ipcMain.invoke('yoph:action', { type: 'popover.state' });
  assert.equal(still && still.kind, 'bookmark', 'the first letter of a new name keeps the form open');

  const saved = await ipcMain.invoke('yoph:action', {
    type: 'bookmark.update', id, title: 'Renamed', url: 'https://example.com/',
  });
  assert.equal(saved.ok, true);
  const list = await ipcMain.invoke('yoph:action', { type: 'bookmark.list' });
  assert.equal(list.bookmarks.items.find(item => item.id === id).title, 'Renamed');
});

test('the edit choice on a page bookmark comes back to that page', async () => {
  const { ipcMain, electron } = await boot();
  const added = await ipcMain.invoke('yoph:action', {
    type: 'bookmark.add', url: 'https://example.org/', title: 'Org',
  });
  const id = added.item.id;

  let template = null;
  electron.Menu.buildFromTemplate = items => {
    template = items;
    return { items, popup() {} };
  };
  const page = { sent: [], send(channel, payload) { this.sent.push({ channel, payload }); } };

  const opened = await ipcMain.invoke('yoph:action', { type: 'bookmark.menu', id, from: 'page' }, page);
  assert.equal(opened.ok, true);
  template.find(entry => entry.label === 'Edit…').click();

  assert.deepEqual(page.sent.at(-1), {
    channel: 'yoph:event',
    payload: { type: 'edit-bookmark', id },
  }, 'the page that asked for the menu is the one that gets the edit form');
});

test('widget switches survive a restart', async () => {
  const dir = temp();
  const first = await boot({ dir });
  await first.ipcMain.invoke('yoph:action', { type: 'settings.set', patch: { widgetAudio: false, widgetWeather: false } });
  first.result.win.close();
  await wait(10);

  const second = await boot({ dir });
  const data = await second.ipcMain.invoke('yoph:action', { type: 'page.data' });
  assert.equal(data.settings.widgetAudio, false);
  assert.equal(data.settings.widgetWeather, false);
});

test('incognito reaches the chrome so the new tab and account slot can show a shield', async () => {
  const { ipcMain, chrome } = await boot();
  const opened = await ipcMain.invoke('yoph:action', { type: 'incognito.toggle', on: true });
  assert.equal(opened.ok, true);
  const state = chrome.webContents.sent.filter(message => message.channel === 'yoph:state').at(-1);
  assert.equal(state.payload.incognito, true);
  const data = await ipcMain.invoke('yoph:action', { type: 'page.data' });
  assert.equal(data.incognito, true);
  await ipcMain.invoke('yoph:action', { type: 'incognito.toggle', on: false });
});

test('settings move out of the cache folder on first boot after the fix', async () => {
  const dir = temp();
  const legacy = path.join(dir, 'cache', 'data');
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, 'settings.json'), JSON.stringify({
    version: 1,
    updatedAt: '2026-12-13T00:00:00.000Z',
    data: {
      values: { engine: 'yoph', widgetAudio: false, widgetWeather: false },
      updatedAt: '2026-12-13T00:00:00.000Z',
      keyTimes: { widgetAudio: '2026-12-13T00:00:00.000Z', widgetWeather: '2026-12-13T00:00:00.000Z' },
    },
  }));
  const { ipcMain } = await boot({ dir });
  const data = await ipcMain.invoke('yoph:action', { type: 'page.data' });
  assert.equal(data.settings.widgetAudio, false);
  assert.ok(fs.existsSync(path.join(dir, 'data', 'settings.json')), 'the copy lives outside the cache');
});

/* ------------------------------------------------------------- downloads */

function fakeDownload(over = {}) {
  const item = new EventEmitter();
  Object.assign(item, {
    name: 'report.pdf',
    url: 'https://example.test/report.pdf',
    received: 0,
    total: 0,
    paused: false,
    savePath: '',
    cancelled: false,
    getFilename() { return this.name; },
    getURL() { return this.url; },
    getReceivedBytes() { return this.received; },
    getTotalBytes() { return this.total; },
    getCurrentBytesPerSecond() { return 0; },
    getSavePath() { return this.savePath; },
    isPaused() { return this.paused; },
    pause() { this.paused = true; },
    resume() { this.paused = false; },
    cancel() { this.cancelled = true; this.emit('done', {}, 'cancelled'); },
    ...over,
  });
  return item;
}

test('a page download reaches the toolbar, the menu and the disk', async () => {
  const dir = temp();
  const { ipcMain, chrome, electron } = await boot({ dir });
  const invoke = payload => ipcMain.invoke('yoph:action', payload);
  const ses = electron.session.defaultSession;

  const item = fakeDownload();
  ses.emit('will-download', {}, item);

  let state = (await invoke({ type: 'download.list' }));
  assert.equal(state.ok, true);
  assert.equal(state.items.length, 1);
  assert.equal(state.items[0].name, 'report.pdf');
  assert.equal(state.items[0].state, 'progress');
  assert.equal(state.active, 1);

  item.received = 512;
  item.total = 1024;
  item.emit('updated', {}, 'progressing');
  state = await invoke({ type: 'download.list' });
  assert.equal(state.items[0].percent, 50);

  const paused = await invoke({ type: 'download.pause', id: state.items[0].id });
  assert.equal(paused.items[0].state, 'paused');
  assert.equal(item.paused, true);
  assert.equal(paused.paused, true);
  await invoke({ type: 'download.resume', id: state.items[0].id });
  assert.equal(item.paused, false);

  item.received = 1024;
  item.savePath = path.join(dir, 'report.pdf');
  item.emit('done', {}, 'completed');

  state = await invoke({ type: 'download.list' });
  assert.equal(state.items[0].state, 'completed');
  assert.equal(state.items[0].open, true);
  assert.equal(state.unseen, 1);

  const broadcast = chrome.webContents.sent.filter(message => message.channel === 'yoph:state').at(-1);
  assert.equal(broadcast.payload.downloads.items[0].state, 'completed', 'the chrome is told');

  const opened = await invoke({ type: 'download.open', id: state.items[0].id });
  assert.equal(opened.ok, true);
  assert.ok(electron.shell.openedPaths.includes(path.join(dir, 'report.pdf')), 'open hands the file to the OS');

  const shown = await invoke({ type: 'download.show', id: state.items[0].id });
  assert.equal(shown.ok, true);
  assert.equal(electron.shell.shown, path.join(dir, 'report.pdf'));

  await invoke({ type: 'download.seen' });
  assert.equal((await invoke({ type: 'download.list' })).unseen, 0);

  /* The list is on disk, so the next launch still knows the file. */
  assert.ok(fs.existsSync(path.join(dir, 'downloads.json')));
  const { ipcMain: again } = await boot({ dir });
  const remembered = await again.invoke('yoph:action', { type: 'download.list' });
  assert.equal(remembered.items.length, 1);
  assert.equal(remembered.items[0].name, 'report.pdf');
  assert.equal(remembered.items[0].state, 'completed');
});

test('an update download is started by the app, and tagged as an update', async () => {
  const dir = temp();
  const api = createFakeApi({
    manifest: {
      version: '0.9.0',
      notes: '',
      api: 'https://yoph.example.test/',
      downloads: { win32: 'https://example.test/Yophuim-Setup-0.9.0.exe' },
    },
  });
  const { ipcMain, electron } = await boot({ dir, fetch: api.fetch });
  await wait(30);
  await ipcMain.invoke('yoph:action', { type: 'update.check', force: true });

  const started = await ipcMain.invoke('yoph:action', { type: 'download.update' });
  assert.equal(started.ok, true, started.message);
  assert.equal(started.version, '0.9.0');
  assert.deepEqual(electron.session.defaultSession.downloads, ['https://example.test/Yophuim-Setup-0.9.0.exe']);

  const ses = electron.session.defaultSession;
  const item = fakeDownload({ url: 'https://example.test/Yophuim-Setup-0.9.0.exe', name: 'Yophuim-Setup-0.9.0.exe' });
  ses.emit('will-download', {}, item);
  item.savePath = '/tmp/Yophuim-Setup-0.9.0.exe';
  item.emit('done', {}, 'completed');

  const state = await ipcMain.invoke('yoph:action', { type: 'download.list' });
  assert.equal(state.items[0].kind, 'update');
  assert.equal(state.items[0].install, true, 'a finished installer is an Install button');
});

test('with no update there is nothing to download', async () => {
  const { ipcMain } = await boot();
  const started = await ipcMain.invoke('yoph:action', { type: 'download.update' });
  assert.equal(started.ok, false);
  assert.match(started.message, /no download/i);
});

test('the password vault starts locked, and the page can ask for a sign in', async () => {
  const { ipcMain } = await boot();
  const state = await ipcMain.invoke('yoph:action', { type: 'password.state' });
  assert.equal(state.ok, true);
  assert.equal(state.signedIn, false);
  assert.equal(state.unlocked, false);
  const list = await ipcMain.invoke('yoph:action', { type: 'password.list' });
  assert.equal(list.ok, true);
  assert.deepEqual(list.entries, []);
  const prompt = await ipcMain.invoke('yoph:action', { type: 'account.prompt' });
  assert.equal(prompt.ok, true, 'the sign-in card opened');
});

test('a signed-in account creates a vault and saves a password through IPC', async () => {
  const dir = temp();
  const api = createFakeApi();
  const store = createSecretStore({ file: path.join(dir, 'account.json'), safeStorage: null });
  store.save({ username: 'ada', token: 'token-1' });
  const { ipcMain } = await boot({ dir, fetch: api.fetch });
  await wait(80);

  const state = await ipcMain.invoke('yoph:action', { type: 'password.state' });
  assert.equal(state.signedIn, true);
  assert.equal(state.unlocked, false, 'a new machine has no sealed key');

  const unlock = await ipcMain.invoke('yoph:action', { type: 'password.unlock', password: 'password' });
  assert.equal(unlock.ok, true, JSON.stringify(unlock));

  const save = await ipcMain.invoke('yoph:action', {
    type: 'password.save', origin: 'https://example.com', username: 'ada', password: 'hunter2',
  });
  assert.equal(save.ok, true, JSON.stringify(save));

  const list = await ipcMain.invoke('yoph:action', { type: 'password.list' });
  assert.equal(list.entries.length, 1);
  assert.equal(list.entries[0].origin, 'https://example.com');
  assert.equal(list.entries[0].username, 'ada');

  const reveal = await ipcMain.invoke('yoph:action', { type: 'password.reveal', id: list.entries[0].id });
  assert.equal(reveal.password, 'hunter2');

  const menu = await ipcMain.invoke('yoph:action', {
    type: 'popover.open', kind: 'account', x: 900, y: 60, width: 268,
  });
  assert.equal(menu.ok, true);
  const accountMenu = await ipcMain.invoke('yoph:action', { type: 'popover.state' });
  assert.equal(accountMenu.passwords.signedIn, true);
  assert.equal(accountMenu.passwords.unlocked, true);
  assert.equal('entries' in accountMenu.passwords, false, 'the menu carries no saved sites');
  await ipcMain.invoke('yoph:action', { type: 'popover.close' });

  const locked = await ipcMain.invoke('yoph:action', { type: 'password.lock' });
  assert.equal(locked.ok, true);
  assert.equal((await ipcMain.invoke('yoph:action', { type: 'password.list' })).entries.length, 0);
});

test('a local file or a website cannot use the browser actions', async () => {
  const { ipcMain } = await boot();
  const local = await ipcMain.invoke('yoph:action', { type: 'page.data' }, {
    id: 99, getURL: () => 'file:///home/user/evil.html',
  });
  assert.equal(local.ok, false);
  assert.match(local.message, /cannot use/);

  const web = await ipcMain.invoke('yoph:action', { type: 'page.data' }, {
    id: 98, getURL: () => 'https://example.com/',
  });
  assert.equal(web.ok, false);
  assert.match(web.message, /cannot use/);
});

test('site permissions are listed, saved per site, and answer a prompt', async () => {
  const { ipcMain } = await boot();
  const invoke = payload => ipcMain.invoke('yoph:action', payload);

  const listed = await invoke({ type: 'permission.list' });
  assert.equal(listed.ok, true);
  const suite = listed.sites.find(site => site.origin === 'https://yoph-kill.github.io');
  assert.ok(suite, 'the suite site is in the list');
  assert.equal(suite.permissions.notifications, 'allow', 'its notification default is allow');
  assert.equal(suite.permissions.camera, 'ask');

  const saved = await invoke({
    type: 'permission.set', origin: 'https://example.com', key: 'camera', value: 'allow',
  });
  assert.equal(saved.ok, true);
  const one = await invoke({ type: 'permission.site', origin: 'https://example.com' });
  assert.equal(one.ok, true);
  assert.equal(one.permissions.camera, 'allow');
  assert.equal(one.permissions.microphone, 'ask');

  const badSite = await invoke({
    type: 'permission.set', origin: 'not a site', key: 'camera', value: 'allow',
  });
  assert.equal(badSite.ok, false);
  const badKey = await invoke({
    type: 'permission.set', origin: 'https://example.com', key: 'midi', value: 'allow',
  });
  assert.equal(badKey.ok, false);
  const noPrompt = await invoke({ type: 'permission.answer', choice: 'allow' });
  assert.equal(noPrompt.ok, false, 'there is no prompt to answer');
});

test('bookmarks can be reordered from the bar', async () => {
  const { ipcMain } = await boot();
  const invoke = payload => ipcMain.invoke('yoph:action', payload);
  const one = await invoke({ type: 'bookmark.add', url: 'https://one.test/', title: 'One' });
  await invoke({ type: 'bookmark.add', url: 'https://two.test/', title: 'Two' });
  await invoke({ type: 'bookmark.add', url: 'https://three.test/', title: 'Three' });

  const moved = await invoke({ type: 'bookmark.move', id: one.item.id, index: 2 });
  assert.equal(moved.ok, true);
  const data = await invoke({ type: 'page.data' });
  assert.deepEqual(data.bookmarks.items.map(item => item.title), ['Two', 'Three', 'One']);
});

test('the star adds a bookmark again after the previous one was removed', async () => {
  const { ipcMain, chrome } = await boot();
  const invoke = payload => ipcMain.invoke('yoph:action', payload);
  await invoke({ type: 'nav.go', text: 'https://example.com' });

  await invoke({ type: 'bookmark.toggle', url: 'https://example.com', title: 'Example' });
  const added = chrome.webContents.sent.filter(message => message.channel === 'yoph:state').at(-1).payload;
  const id = added.bookmarks[0].id;
  await invoke({ type: 'bookmark.remove', id });

  const again = await invoke({ type: 'bookmark.toggle', url: 'https://example.com', title: 'Example' });
  assert.equal(again.added, true);
  const last = chrome.webContents.sent.filter(message => message.channel === 'yoph:state').at(-1).payload;
  assert.equal(last.bookmarked, true);
  assert.equal(last.bookmarks.length, 1, 'the tombstone does not hide the new bookmark');
});

test('page translation only runs after the setting is turned on', async () => {
  const translateFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      responseStatus: 200,
      responseData: { translatedText: 'Hello', detectedLanguage: 'fr' },
    }),
  });
  const { ipcMain } = await boot({ translateFetch });
  const invoke = (type, payload = {}) => ipcMain.invoke('yoph:action', { type, ...payload });

  const off = await ipcMain.invoke('yoph:translate-text', { texts: ['Bonjour'], from: 'fr' });
  assert.equal(off.ok, false);

  const changed = await invoke('settings.set', { patch: { translatePages: true } });
  assert.equal(changed.ok, true);
  assert.equal(changed.settings.translatePages, true);

  const on = await ipcMain.invoke('yoph:translate-text', { texts: ['Bonjour'], from: 'fr' });
  assert.equal(on.ok, true);
  assert.deepEqual(on.translations, ['Hello']);
});

test('a saved bookmark favicon survives a restart', async () => {
  const dir = temp();
  const icon = 'data:image/png;base64,' + 'A'.repeat(5000);
  const first = await boot({ dir });
  await first.ipcMain.invoke('yoph:action', {
    type: 'bookmark.add', url: 'https://icon.test/', title: 'Icon', favicon: icon,
  });
  first.result.win.close();
  await wait(10);

  const second = await boot({ dir });
  const data = await second.ipcMain.invoke('yoph:action', { type: 'page.data' });
  assert.equal(data.bookmarks.items[0].favicon, icon);
});

test('the bookmarks page lists live rows and drops a removed one', async () => {
  const { ipcMain } = await boot();
  const invoke = payload => ipcMain.invoke('yoph:action', payload);
  const added = await invoke({ type: 'bookmark.add', url: 'https://page.test/', title: 'Page' });

  const before = await invoke({ type: 'bookmark.list' });
  assert.ok(before.bookmarks.items.some(item => item.id === added.item.id));

  await invoke({ type: 'bookmark.remove', id: added.item.id });
  const after = await invoke({ type: 'bookmark.list' });
  assert.equal(after.bookmarks.items.some(item => item.id === added.item.id), false);
});

/* ---------------------------------------------------- the place of the window */
test('a window opens where it was left, and writes the place when it moves', async () => {
  const dir = temp();
  fs.writeFileSync(path.join(dir, 'window.json'), JSON.stringify({ x: 120, y: 90, width: 1000, height: 700 }));
  const { win } = await boot({ dir });
  assert.deepEqual(win.bounds, { x: 120, y: 90, width: 1000, height: 700 });

  win.bounds = { x: 300, y: 200, width: 900, height: 640 };
  win.emit('move');
  await wait(600);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'window.json'), 'utf8'));
  assert.deepEqual(saved, { x: 300, y: 200, width: 900, height: 640, maximised: false });
});

test('a window left on a monitor that is gone comes back on the screen that is here', async () => {
  const dir = temp();
  fs.writeFileSync(path.join(dir, 'window.json'), JSON.stringify({ x: 3200, y: 400, width: 1000, height: 700 }));
  const { win } = await boot({ dir });
  assert.ok(win.bounds.x >= 0 && win.bounds.x + win.bounds.width <= 1920, `x ${win.bounds.x} is on the screen`);
});

test('a window closed maximised comes back maximised', async () => {
  const dir = temp();
  fs.writeFileSync(path.join(dir, 'window.json'), JSON.stringify({ x: 80, y: 60, width: 900, height: 640, maximised: true }));
  const { win } = await boot({ dir });
  assert.equal(win.maximised, true);
  assert.equal(win.bounds.width, 900, 'the size it returns to is the one it had before');
});

test('the site’s Reduce motion setting reaches the chrome', async () => {
  const dir = temp();
  const { chrome, result, electron } = await boot({ dir });
  const motionOf = () => chrome.webContents.sent.filter(message => message.channel === 'yoph:state').at(-1).payload.motion;
  assert.equal(motionOf(), 'full', 'nothing chosen yet');

  await electron.session.defaultSession.cookies.set({
    url: 'https://yoph-kill.github.io/', name: 'yoph.motion', value: 'reduced', domain: 'yoph-kill.github.io',
  });
  await wait(60);
  assert.equal(motionOf(), 'reduced', 'the site’s switch is obeyed as soon as it changes');

  await electron.session.defaultSession.cookies.set({
    url: 'https://yoph-kill.github.io/', name: 'yoph.motion', value: 'full', domain: 'yoph-kill.github.io',
  });
  await wait(60);
  assert.equal(motionOf(), 'full');
  assert.ok(result.win.shown);
});
