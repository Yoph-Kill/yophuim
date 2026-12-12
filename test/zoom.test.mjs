import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFakeElectron } from './fakes/electron.mjs';
import { start } from '../src/main/app.js';
import { stepZoom, zoomPercent, isZoomed, ZOOM_MAX, ZOOM_MIN } from '../src/shared/zoom.js';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yophuim-zoom-'));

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
  const page = () => win.contentView.children.at(-1).webContents;
  return { ...fake, dir, result, win, page };
}

const wheel = (page, direction) => page.emit('zoom-changed', {}, direction);

test('the zoom ladder is a browser ladder', () => {
  assert.equal(stepZoom(0, 'in'), 0.5);
  assert.equal(stepZoom(0.5, 'out'), 0);
  assert.equal(stepZoom(0.5, 'reset'), 0);
  assert.equal(stepZoom(0, 'sideways'), 0, 'an unknown direction changes nothing');
  assert.equal(zoomPercent(0), 100);
  assert.equal(zoomPercent(0.5), 110, 'half a level is the ~10% a notch gives');
  assert.equal(zoomPercent(1), 120);
  assert.equal(stepZoom(ZOOM_MAX, 'in'), ZOOM_MAX, 'it stops at the top');
  assert.equal(stepZoom(ZOOM_MIN, 'out'), ZOOM_MIN, 'and at the bottom');
  assert.equal(isZoomed(0), false);
  assert.equal(isZoomed(0.5), true);
});

test('a ctrl+wheel notch zooms the page and the tab remembers it', async () => {
  const { result, page, ipcMain } = await boot();
  const view = page();

  wheel(view, 'in');
  assert.equal(view.zoomLevel, 0.5, 'the page was told to grow');
  const tab = result.tabs.list()[0];
  assert.equal(tab.zoom, 0.5, 'the tab carries the level for the chrome to show');

  wheel(view, 'in');
  wheel(view, 'in');
  assert.equal(view.zoomLevel, 1.5);

  wheel(view, 'out');
  assert.equal(view.zoomLevel, 1, 'a notch the other way comes back down');

  const reset = await ipcMain.invoke('yoph:action', { type: 'zoom', direction: 'reset' });
  assert.equal(reset.percent, 100, 'the chip can put the page back');
  assert.equal(view.zoomLevel, 0);
});

test('a page that loads later keeps the zoom it was given', async () => {
  const { result, page } = await boot();
  const view = page();
  wheel(view, 'in');
  wheel(view, 'in');
  assert.equal(view.zoomLevel, 1);

  /* Chromium keeps zoom per origin, so a fresh document starts at 100% unless
     the tab says otherwise again. */
  view.zoomLevel = 0;
  view.emit('did-finish-load');
  assert.equal(view.zoomLevel, 1, 'the level is applied again after the load');
  assert.equal(result.tabs.list()[0].zoom, 1);
});

test('ctrl and the plus, minus and zero keys zoom without the wheel', async () => {
  const { result, page } = await boot();
  const view = page();
  /* Both modifiers, because the app picks the one its real platform uses:
     Ctrl on Windows and Linux, Cmd on macOS. */
  const press = key => view.emit('before-input-event', { preventDefault() {} }, {
    type: 'keyDown', key, control: true, meta: true, shift: key === '+',
  });

  press('=');
  assert.equal(view.zoomLevel, 0.5, 'ctrl+= grows the page');
  press('+');
  assert.equal(view.zoomLevel, 1, 'and so does the shifted plus');
  press('-');
  assert.equal(view.zoomLevel, 0.5, 'ctrl+- shrinks it');
  press('0');
  assert.equal(view.zoomLevel, 0, 'ctrl+0 goes back to 100%');
  assert.equal(result.tabs.list()[0].zoom, 0);
});

test('each tab keeps its own zoom', async () => {
  const { result, page, ipcMain } = await boot();
  const first = page();
  wheel(first, 'in');

  const second = result.tabs.open('https://example.com/');
  await new Promise(resolve => setTimeout(resolve, 0));
  const secondView = page();
  assert.notEqual(secondView, first);
  assert.equal(secondView.zoomLevel, 0, 'the new tab starts at 100%');

  await ipcMain.invoke('yoph:action', { type: 'tab.activate', id: result.tabs.list()[0].id });
  assert.equal(result.tabs.list().find(tab => tab.id === second).zoom, 0);
  assert.equal(result.tabs.list()[0].zoom, 0.5, 'the first tab still has its own level');
});

test('nothing offers a way back to 100% when the page is already there', () => {
  const html = fs.readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const chip = html.match(/<button[^>]*id="zoom"[^>]*>/);
  assert.ok(chip, 'the toolbar has the chip');
  assert.match(chip[0], /\bhidden\b/, 'and it starts hidden');

  const css = fs.readFileSync(new URL('../src/renderer/chrome.css', import.meta.url), 'utf8');
  assert.match(css, /\.zoom\[hidden\]\s*\{\s*display:\s*none/, 'the attribute beats the chip styling');
  assert.match(css, /\.zoom:empty\s*\{\s*display:\s*none/, 'and a chip with no percentage draws nothing');

  assert.equal(zoomPercent(0), 100, 'a fresh tab is at 100%, so its chip stays away');
});
