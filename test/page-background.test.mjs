import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFakeElectron } from './fakes/electron.mjs';
import { start } from '../src/main/app.js';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yophuim-bg-'));

async function boot({ dark = false } = {}) {
  const dir = temp();
  const fake = createFakeElectron({ userData: dir });
  fake.electron.nativeTheme.shouldUseDarkColors = dark;
  const result = await start(fake.electron, {
    userData: dir,
    platform: 'win32',
    arch: 'x64',
    startedAt: performance.now(),
    smoke: false,
    smokeDelay: 0,
  });
  const view = id => result.tabs.view(id);
  const first = result.tabs.list()[0].id;
  return { ...fake, result, view, first };
}

test('a page is painted in the shell colour before it has drawn', async () => {
  const { view, first } = await boot();
  assert.equal(view(first).background, '#f7f8f9', 'light until the person says otherwise');
});

test('a dark desktop paints the page dark from the first frame', async () => {
  const { view, first } = await boot({ dark: true });
  assert.equal(view(first).background, '#131314');
});

test('choosing dark repaints the open pages and the next one', async () => {
  const { result, ipcMain, view, first } = await boot();
  const set = await ipcMain.invoke('yoph:action', { type: 'settings.set', patch: { theme: 'dark' } });
  assert.equal(set.ok, true);

  assert.equal(view(first).background, '#131314', 'the page already open is repainted');
  const opened = result.tabs.open('https://example.com/');
  assert.equal(view(opened).background, '#131314', 'and a new tab starts dark');

  await ipcMain.invoke('yoph:action', { type: 'settings.set', patch: { theme: 'light' } });
  assert.equal(view(opened).background, '#f7f8f9', 'going back to light repaints both');
  assert.equal(view(first).background, '#f7f8f9');
});

test('a desktop that turns dark under a system setting turns the pages too', async () => {
  const { electron, result, view, first } = await boot();
  assert.equal(electron.nativeTheme.themeSource, 'system', 'the default follows the desktop');

  electron.nativeTheme.shouldUseDarkColors = true;
  for (const listener of electron.nativeTheme.listeners) listener();

  assert.equal(view(first).background, '#131314');
  assert.equal(result.tabs.list().length, 1, 'and nothing else changes');
});
