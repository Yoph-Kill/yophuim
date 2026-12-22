import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFakeElectron } from './fakes/electron.mjs';
import { start } from '../src/main/app.js';

/* A Windows checkout has CRLF in it, and a regex written against one line
   ending must not pass here and fail there. */
const source = name => fs.readFileSync(new URL(`../src/renderer/${name}`, import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n');
const chrome = source('chrome.js');
const chromeCss = source('chrome.css');
const tokensCss = source('tokens.css');

test('a double click on empty strip space maximises, and on a tab it does not', () => {
  assert.match(chrome, /\$\('strip'\)\.addEventListener\('dblclick'/, 'the strip listens');
  assert.match(chrome, /closest\('\.tab, button'\)/, 'a tab or a button keeps the click');
  assert.match(chrome, /invoke\('window\.maximise'\)/, 'and the window toggles');
});

test('a new tab fades in and the rest of the strip slides, not fades', () => {
  assert.match(chromeCss, /@keyframes tab-in \{[^}]*opacity: 0/, 'the new tab starts invisible');
  assert.match(chromeCss, /\.tab\.enter \{ animation: tab-in/, 'and is the only thing that uses it');
  assert.match(chrome, /const fresh = first === undefined \|\| Date\.now\(\) - first < TAB_ENTER_MS/, 'only a tab that has just appeared');
  assert.match(chrome, /settle\(host, '\.tab', from\)/, 'the tabs that moved slide');
});

test('a dropped tab slides back into its place instead of jumping', () => {
  assert.match(chrome, /const was = node\.getBoundingClientRect\(\);[\s\S]{0,600}if \(moved\) \{\s*slideFrom\(node, was\);/, 'the tab slides from where the pointer let it go');
  assert.match(chrome, /function slideFrom\(node, was\) \{[\s\S]{0,400}translate\(\$\{dx\}px, \$\{dy\}px\)/, 'both axes, so a bookmark dropped a row down still travels');
  assert.match(chrome, /const from = leftsOf\(host, '\.tab'\);/, 'a rebuild measures the strip as it is, mid-slide included');
  assert.match(chrome, /const was = node\.getBoundingClientRect\(\);\s*bookmarkDrag = null;[\s\S]{0,400}slideFrom\(node, was\);/, 'the bar does the same');
});

test('menus, the sidebar and the toast arrive rather than appear', () => {
  assert.match(source('popover.css'), /@keyframes pop-in \{[^}]*translateY\(-6px\)/, 'the menu unfolds from the top');
  assert.match(source('popover.js'), /data\.openedAt !== paintedAt\) \{\s*paintedAt = data\.openedAt;\s*entering = true;/, 'a fresh opening is the only thing that animates');
  assert.match(source('popover.js'), /permissionPrompt\(root\);[\s\S]{0,220}classList\.add\('enter'\)/, 'and the class lands after the painter that sets the card’s own');
  assert.match(chromeCss, /@keyframes side-in/, 'the sidebar slides in');
  assert.match(chromeCss, /@keyframes toast-in/, 'the toast rises');
});

test('Reduce motion turns every one of them off', () => {
  assert.match(tokensCss, /html\[data-motion="reduced"\] \*,[\s\S]{0,240}animation-duration: 0\.001ms !important/, 'one rule covers every animation');
  assert.match(tokensCss, /@media \(prefers-reduced-motion: reduce\)/, 'and the desktop setting counts even before the shell answers');
  assert.match(chrome, /const motionReduced = \(\) => document\.documentElement\.dataset\.motion === 'reduced'/, 'the script agrees with the stylesheet');
  assert.match(chrome, /if \(!from \|\| from\.size === 0 \|\| motionReduced\(\)\) return;/, 'no slide at all');
  assert.match(chrome, /function flip\(nodes\) \{\n  if \(motionReduced\(\)\) return \(\) => \{\};/, 'and none while dragging');
});

/* The window controls are reached through the same action the toolbar button
   uses, so the toggle is worth proving at the shell as well as in the strip. */
async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yophuim-motion-'));
  const fake = createFakeElectron({ userData: dir });
  const result = await start(fake.electron, {
    userData: dir,
    fetch: () => Promise.reject(new Error('offline')),
    smoke: false,
    platform: 'win32',
    arch: 'x64',
    startedAt: performance.now(),
    smokeDelay: 0,
  });
  return { ...fake, result, dir };
}

test('the maximise action toggles the window and says which way it went', async () => {
  const { ipcMain, result } = await boot();
  const first = await ipcMain.invoke('yoph:action', { type: 'window.maximise' });
  assert.equal(first.maximised, true);
  assert.equal(result.win.maximised, true);
  const second = await ipcMain.invoke('yoph:action', { type: 'window.maximise' });
  assert.equal(second.maximised, false);
  assert.equal(result.win.maximised, false);
});
