import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultBrowser } from '../src/main/defaultbrowser.js';

function fakeApp({ isDefault = false, register = true } = {}) {
  const calls = [];
  return {
    calls,
    isDefaultProtocolClient: scheme => (calls.push(['is', scheme]), isDefault),
    setAsDefaultProtocolClient: scheme => (calls.push(['set', scheme]), register),
  };
}

test('asking to be the default registers both schemes and opens the system page', async () => {
  const opened = [];
  const app = fakeApp({ isDefault: false });
  const browser = createDefaultBrowser({
    app, shell: { openExternal: async url => opened.push(url) }, platform: 'win32',
  });
  const result = await browser.request();
  assert.equal(result.ok, true);
  assert.equal(result.registered, true);
  assert.equal(result.openedSettings, true);
  assert.deepEqual(app.calls.filter(call => call[0] === 'set'), [['set', 'https'], ['set', 'http']]);
  assert.deepEqual(opened, ['ms-settings:defaultapps']);
});

test('a machine that refuses the registration still gets the settings page', async () => {
  const opened = [];
  const browser = createDefaultBrowser({
    app: fakeApp({ register: false }),
    shell: { openExternal: async url => opened.push(url) },
    platform: 'darwin',
  });
  const result = await browser.request();
  assert.equal(result.registered, false);
  assert.equal(result.openedSettings, true);
  assert.match(opened[0], /^x-apple\.systempreferences:/);
});

test('already being the default does not send anyone to settings', async () => {
  const opened = [];
  const browser = createDefaultBrowser({
    app: fakeApp({ isDefault: true }),
    shell: { openExternal: async url => opened.push(url) },
    platform: 'win32',
  });
  const result = await browser.request();
  assert.equal(result.isDefault, true);
  assert.equal(result.openedSettings, false);
  assert.deepEqual(opened, []);
});

test('Linux has no settings page to open, and says so', async () => {
  const opened = [];
  const browser = createDefaultBrowser({
    app: fakeApp(),
    shell: { openExternal: async url => opened.push(url) },
    platform: 'linux',
  });
  const result = await browser.request();
  assert.equal(result.openedSettings, false);
  assert.deepEqual(opened, []);
});
