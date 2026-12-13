import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFakeElectron } from './fakes/electron.mjs';
import { start } from '../src/main/app.js';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yophuim-find-'));

async function boot({ dir = temp(), fetch } = {}) {
  const fake = createFakeElectron({ userData: dir });
  const result = await start(fake.electron, {
    userData: dir,
    fetch,
    smoke: false,
    platform: 'win32',
    arch: 'x64',
    startedAt: performance.now(),
    smokeDelay: 0,
  });
  const win = result.win;
  return { ...fake, dir, result, win, chrome: win.contentView.children[0] };
}

const invoke = (ipcMain, payload) => ipcMain.invoke('yoph:action', payload);
const states = chrome => chrome.webContents.sent.filter(message => message.channel === 'yoph:state').map(message => message.payload);
const lastState = chrome => states(chrome).at(-1);
const events = chrome => chrome.webContents.sent.filter(message => message.channel === 'yoph:event').map(message => message.payload);
/* The shortcut modifier is Control everywhere except macOS, where it is
   Command. The CI matrix runs this file on all three platforms. */
const MOD = process.platform === 'darwin' ? { meta: true } : { control: true };
const key = (view, input) => {
  const event = { prevented: false, preventDefault() { this.prevented = true; } };
  view.webContents.emit('before-input-event', event, { type: 'keyDown', ...input });
  return event;
};

test('Ctrl+F opens the find bar in its own row and focuses the box', async () => {
  const { ipcMain, chrome, result } = await boot();
  const before = result.tabs.activeView().bounds;
  const event = key(result.tabs.activeView(), { key: 'f', ...MOD });

  assert.equal(event.prevented, true, 'the page does not see the shortcut');
  const state = lastState(chrome);
  assert.equal(state.layout.find, true, 'the chrome is told to draw the bar');
  const after = result.tabs.activeView().bounds;
  assert.equal(after.y, state.layout.chromeTop, 'the page starts under every chrome row');
  assert.equal(after.y - before.y, 40, 'the bar takes one row and the page moves down');
  assert.ok(events(chrome).some(message => message.type === 'find-focus'), 'the box is asked to take the caret');
});

test('typing searches the active page and the count comes back', async () => {
  const { ipcMain, chrome, result } = await boot();
  await invoke(ipcMain, { type: 'find.open' });
  await invoke(ipcMain, { type: 'find.query', text: 'needle' });

  const contents = result.tabs.activeView().webContents;
  assert.deepEqual(contents.findCalls.at(-1), {
    text: 'needle',
    options: { forward: true, findNext: false },
  });

  contents.emitFound({ activeMatchOrdinal: 2, matches: 5, finalUpdate: true });
  const answer = events(chrome).filter(message => message.type === 'find-result').at(-1);
  assert.deepEqual(answer, { type: 'find-result', active: 2, matches: 5, final: true });
});

test('Enter and Shift+Enter walk the running search in both directions', async () => {
  const { ipcMain, result } = await boot();
  await invoke(ipcMain, { type: 'find.open' });
  await invoke(ipcMain, { type: 'find.query', text: 'needle' });

  const contents = result.tabs.activeView().webContents;
  await invoke(ipcMain, { type: 'find.next' });
  assert.deepEqual(contents.findCalls.at(-1).options, { forward: true, findNext: true });
  await invoke(ipcMain, { type: 'find.prev' });
  assert.deepEqual(contents.findCalls.at(-1).options, { forward: false, findNext: true });
});

test('an answer for the query that was replaced is ignored', async () => {
  const { ipcMain, chrome, result } = await boot();
  await invoke(ipcMain, { type: 'find.open' });
  await invoke(ipcMain, { type: 'find.query', text: 'nee' });
  await invoke(ipcMain, { type: 'find.query', text: 'needle' });

  const contents = result.tabs.activeView().webContents;
  const seen = () => events(chrome).filter(message => message.type === 'find-result').length;
  const before = seen();
  contents.emitFound({ requestId: 1, activeMatchOrdinal: 1, matches: 9, finalUpdate: true });
  assert.equal(seen(), before, 'the older search does not paint its count');
  contents.emitFound({ requestId: 2, activeMatchOrdinal: 1, matches: 4, finalUpdate: true });
  assert.equal(seen(), before + 1);
  assert.equal(events(chrome).filter(message => message.type === 'find-result').at(-1).matches, 4);
});

test('an empty query stops the search and says 0/0', async () => {
  const { ipcMain, chrome, result } = await boot();
  await invoke(ipcMain, { type: 'find.open' });
  await invoke(ipcMain, { type: 'find.query', text: 'needle' });
  await invoke(ipcMain, { type: 'find.query', text: '' });

  const contents = result.tabs.activeView().webContents;
  assert.equal(contents.stopFindCalls.at(-1), 'clearSelection');
  const answer = events(chrome).filter(message => message.type === 'find-result').at(-1);
  assert.equal(answer.matches, 0);
  assert.equal(answer.active, 0);
});

test('closing clears the highlights and gives the page its room back', async () => {
  const { ipcMain, chrome, result } = await boot();
  await invoke(ipcMain, { type: 'find.open' });
  await invoke(ipcMain, { type: 'find.query', text: 'needle' });
  const closed = await invoke(ipcMain, { type: 'find.close' });

  assert.equal(closed.ok, true);
  const contents = result.tabs.activeView().webContents;
  assert.equal(contents.stopFindCalls.at(-1), 'clearSelection');
  const state = lastState(chrome);
  assert.equal(state.layout.find, false);
  assert.equal(result.tabs.activeView().bounds.y, state.layout.chromeTop, 'the page fills the window again');
  assert.ok(events(chrome).some(message => message.type === 'find-closed'));
});

test('switching tabs searches the new page and resets the count', async () => {
  const { ipcMain, chrome, result } = await boot();
  await invoke(ipcMain, { type: 'find.open' });
  await invoke(ipcMain, { type: 'find.query', text: 'needle' });
  const first = result.tabs.activeView().webContents;
  assert.equal(first.findCalls.length, 1);

  await invoke(ipcMain, { type: 'tab.new', url: 'https://example.com' });
  const second = result.tabs.activeView().webContents;
  assert.notEqual(second, first, 'a new tab is active');
  assert.deepEqual(second.findCalls.at(-1), {
    text: 'needle',
    options: { forward: true, findNext: false },
  }, 'the query follows the tab');

  const reset = events(chrome).filter(message => message.type === 'find-result' && message.matches === 0).at(-1);
  assert.ok(reset, 'the old count is not left on screen');
});

test('Escape closes the find bar before the sidebar, and then the sidebar', async () => {
  const { ipcMain, chrome, result } = await boot();
  await invoke(ipcMain, { type: 'sidebar.set', open: true });
  await invoke(ipcMain, { type: 'find.open' });

  const first = key(result.tabs.activeView(), { key: 'Escape' });
  assert.equal(first.prevented, true);
  let state = lastState(chrome);
  assert.equal(state.layout.find, false, 'the nearer thing closes first');
  assert.equal(state.layout.sidebar, true, 'the sidebar is still open');

  const second = key(result.tabs.activeView(), { key: 'Escape' });
  assert.equal(second.prevented, true);
  state = lastState(chrome);
  assert.equal(state.layout.sidebar, false);
});

test('a page that is still loading is searched once it has arrived', async () => {
  const { ipcMain, result } = await boot();
  await invoke(ipcMain, { type: 'find.open' });
  await invoke(ipcMain, { type: 'find.query', text: 'needle' });

  const view = result.tabs.activeView();
  const before = view.webContents.findCalls.length;
  view.webContents.emit('did-start-loading');
  view.webContents.emit('did-navigate', {}, 'https://example.com/next');
  assert.equal(view.webContents.findCalls.length, before, 'nothing is searched while the page is moving');

  view.webContents.emit('did-stop-loading');
  assert.deepEqual(view.webContents.findCalls.at(-1), {
    text: 'needle',
    options: { forward: true, findNext: false },
  }, 'the query runs against the page that arrived');
});

test('the chrome has a find row, and its handlers cover the keys and the count', () => {
  const html = fs.readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  for (const id of ['find', 'find-input', 'find-count', 'find-prev', 'find-next', 'find-close']) {
    assert.ok(html.includes(`id="${id}"`), `the find bar has ${id}`);
  }
  assert.ok(html.indexOf('id="find"') > html.indexOf('id="toolbar"'), 'the bar sits under the toolbar');

  const chrome = fs.readFileSync(new URL('../src/renderer/chrome.js', import.meta.url), 'utf8');
  assert.match(chrome, /invoke\('find\.query', \{ text: event\.target\.value \}\)/);
  assert.match(chrome, /event\.shiftKey \? 'find\.prev' : 'find\.next'/);
  assert.match(chrome, /invoke\('find\.close'\)/);
  assert.match(chrome, /event\.type === 'find-result'\) paintFindCount\(event\)/);
  assert.match(chrome, /count\.textContent = matches \? `\$\{active\}\/\$\{matches\}` : '0\/0'/);

  const css = fs.readFileSync(new URL('../src/renderer/chrome.css', import.meta.url), 'utf8');
  assert.match(css, /\.find \{[^}]*height: var\(--find-h\)/, 'the bar is as tall as the row the app reserves');
  assert.match(css, /\.find-box input \{[^}]*user-select: text/, 'the query can be selected');
  assert.match(css, /top: calc\(var\(--strip-h\) \+ var\(--bar-h\) \+ var\(--bookmarks-h\) \+ var\(--find-h\)\)/,
    'the sidebar clears the find row too');
});
