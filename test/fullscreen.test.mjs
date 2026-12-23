import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFakeElectron } from './fakes/electron.mjs';
import { start } from '../src/main/app.js';
import { isFullscreenKey, chromeHiddenFor } from '../src/shared/fullscreen.js';
import { SIDEBAR_WIDTH } from '../src/main/app.js';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yophuim-fullscreen-'));

async function boot() {
  const dir = temp();
  const fake = createFakeElectron({ userData: dir });
  const result = await start(fake.electron, {
    userData: dir,
    platform: 'win32',
    arch: 'x64',
    startedAt: performance.now(),
    smoke: false,
    smokeDelay: 0,
  });
  const win = result.win;
  /* The chrome is the first view the window was given; tabs land on top. */
  const chrome = win.contentView.children[0];
  const page = () => win.contentView.children.at(-1);
  /* The toolbar's height depends on what is switched on: the bookmarks bar is
     on by default, the find bar is not. */
  const top = page().bounds.y;
  const press = (input) => page().webContents.emit('before-input-event', { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } }, { type: 'keyDown', ...input });
  return { ...fake, dir, result, win, chrome, page, press, top };
}

test('F11 is the full screen key, and a Mac also answers Ctrl+Cmd+F', () => {
  assert.equal(isFullscreenKey({ type: 'keyDown', key: 'F11' }, 'win32'), true);
  assert.equal(isFullscreenKey({ type: 'keyDown', key: 'F11' }, 'linux'), true);
  assert.equal(isFullscreenKey({ type: 'keyDown', key: 'F11' }, 'darwin'), true);
  assert.equal(isFullscreenKey({ type: 'keyDown', key: 'f11' }, 'darwin'), true);

  assert.equal(isFullscreenKey({ type: 'keyDown', key: 'f', control: true, meta: true }, 'darwin'), true);
  assert.equal(isFullscreenKey({ type: 'keyDown', key: 'f', control: true, meta: true }, 'win32'), false,
    'Ctrl+Cmd+F is a Mac shortcut, not a Windows one');
  assert.equal(isFullscreenKey({ type: 'keyDown', key: 'f', control: true }, 'win32'), false);
  assert.equal(isFullscreenKey({ type: 'keyDown', key: 'f', meta: true }, 'darwin'), false);

  assert.equal(isFullscreenKey({ type: 'keyUp', key: 'F11' }, 'win32'), false, 'letting go is not a press');
  assert.equal(isFullscreenKey({ type: 'keyDown', key: 'F1' }, 'win32'), false);
  assert.equal(isFullscreenKey(null, 'win32'), false);
});

test('the chrome is hidden by either kind of full screen', () => {
  assert.equal(chromeHiddenFor({ windowFullscreen: true, pageFullscreen: false }), true);
  assert.equal(chromeHiddenFor({ windowFullscreen: false, pageFullscreen: true }), true);
  assert.equal(chromeHiddenFor({ windowFullscreen: false, pageFullscreen: false }), false);
  assert.equal(chromeHiddenFor(), false);
});

test('fn and F11 fill the screen with the page and hold the chrome back', async () => {
  const { win, chrome, page, press, top } = await boot();
  assert.equal(chrome.visible, true, 'the toolbar is there to begin with');
  assert.ok(top > 0, 'and it takes the top of the window');

  press({ key: 'F11' });
  assert.equal(win.isFullScreen(), true, 'the window takes the screen');
  assert.equal(chrome.visible, false, 'and the toolbar goes with it');
  assert.equal(page().bounds.y, 0, 'the page starts at the top edge');
  assert.equal(page().bounds.height, win.getContentSize()[1], 'and reaches the bottom');

  press({ key: 'F11' });
  assert.equal(win.isFullScreen(), false);
  assert.equal(chrome.visible, true, 'the toolbar comes back');
  assert.equal(page().bounds.y, top);
});

test('a page that takes the screen takes the toolbar with it', async () => {
  const { win, chrome, page, top } = await boot();
  page().webContents.emit('enter-html-full-screen');
  assert.equal(chrome.visible, false, 'a video gets the whole screen');
  assert.equal(page().bounds.y, 0);

  page().webContents.emit('leave-html-full-screen');
  assert.equal(chrome.visible, true, 'and the toolbar returns when it lets go');
  assert.equal(page().bounds.y, top);
  assert.equal(win.isFullScreen(), false);
});

test('F11 belongs to the app while a page holds the screen', async () => {
  const { win, chrome, page, press } = await boot();
  page().webContents.emit('enter-html-full-screen');
  const before = win.isFullScreen();

  press({ key: 'F11' });
  assert.equal(win.isFullScreen(), before, 'the page decides when it is done, not the key');
  assert.equal(chrome.visible, false);
});

test('the green button fills the screen too, and the chrome follows the window', async () => {
  const { win, chrome, page, top } = await boot();
  win.setFullScreen(true);
  assert.equal(chrome.visible, false, 'however the screen was filled');
  assert.equal(page().bounds.y, 0);

  win.setFullScreen(false);
  assert.equal(chrome.visible, true);
  assert.equal(page().bounds.y, top);
});

test('the sidebar keeps its width until the screen is filled', async () => {
  const { win, chrome, page, ipcMain, press } = await boot();
  await ipcMain.invoke('yoph:action', { type: 'sidebar.set', open: true });
  const width = win.getContentSize()[0];
  assert.equal(page().bounds.width, width - SIDEBAR_WIDTH);

  press({ key: 'F11' });
  assert.equal(chrome.visible, false);
  assert.equal(page().bounds.width, width, 'the page gets the sidebar’s space as well');
});

test('opening the sidebar brings the chrome back', async () => {
  const { win, chrome, page, ipcMain, press } = await boot();
  press({ key: 'F11' });
  assert.equal(chrome.visible, false);

  await ipcMain.invoke('yoph:action', { type: 'sidebar.set', open: true });
  assert.equal(win.isFullScreen(), false, 'a panel drawn in a hidden chrome would be a key that did nothing');
  assert.equal(chrome.visible, true);
  assert.equal(page().bounds.width, win.getContentSize()[0] - SIDEBAR_WIDTH);
});

test('a full screen window is not remembered as a screen-sized window', async () => {
  const { win, press, dir, result } = await boot();
  const before = win.getBounds();
  press({ key: 'F11' });
  win.bounds = { ...before, width: 2560, height: 1440 };
  win.emit('resize');
  await new Promise(resolve => setTimeout(resolve, 500));

  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'window.json'), 'utf8'));
  assert.equal(result.win.getContentSize()[0], 2560);
  assert.equal(saved.width, before.width, 'the size to return to, not the screen');
  assert.equal(saved.height, before.height);
});

test('the address bar brings the chrome back too', async () => {
  const { win, chrome, press } = await boot();
  press({ key: 'F11' });
  assert.equal(chrome.visible, false);

  press({ key: 'l', control: true, meta: true });
  assert.equal(win.isFullScreen(), false, 'Ctrl+L has an address bar to put a caret in');
  assert.equal(chrome.visible, true);
});
