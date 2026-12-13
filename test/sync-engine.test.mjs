import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAccount } from '../src/main/account.js';
import { createSync } from '../src/main/sync.js';
import { createFakeApi } from './fakes/api.mjs';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yophuim-sync-'));

async function signedIn(api, dir) {
  const account = createAccount({ fetchImpl: api.fetch, store: null });
  const result = await account.signIn('ada', 'password');
  assert.equal(result.ok, true);
  const sync = createSync({ account, dir, now: () => '2026-12-10T12:00:00.000Z', debounceMs: 5 });
  return { account, sync, data: sync.load() };
}

test('the first sync creates the hidden folder and three documents', async () => {
  const api = createFakeApi();
  const { sync, data } = await signedIn(api, temp());
  assert.equal(data.settings.engine, 'yoph');

  const result = await sync.sync();
  assert.equal(result.ok, true);
  assert.ok(api.files.some(file => file.path === '/data' && file.type === 'folder'));
  assert.ok(api.files.some(file => file.path === '/data/yophuim' && file.type === 'folder'));
  assert.deepEqual(
    api.files.filter(file => file.path.startsWith('/data/yophuim/')).map(file => file.name).sort(),
    ['bookmarks.json', 'history.json', 'settings.json'],
  );
});

test('a second sync writes nothing', async () => {
  const api = createFakeApi();
  const { sync } = await signedIn(api, temp());
  await sync.sync();
  const before = api.calls.filter(call => call.action === 'files.put').length;
  const second = await sync.sync();
  const after = api.calls.filter(call => call.action === 'files.put').length;
  assert.equal(second.wrote, 0);
  assert.equal(after, before);
});

test('a bookmark added here reaches the account, and a change there comes back', async () => {
  const api = createFakeApi();
  const { sync } = await signedIn(api, temp());
  await sync.sync();

  sync.setBookmarks({
    folders: [{ id: 'root', name: 'Bookmarks', parent: null }],
    items: [{ id: 'b1', url: 'https://yoph-kill.github.io/yoph-tools/', title: 'Yoph Suite', folder: 'root', updatedAt: '2026-12-10T12:00:00.000Z' }],
  });
  const pushed = await sync.push();
  assert.equal(pushed.ok, true);
  const stored = JSON.parse(api.readRemote('bookmarks.json'));
  assert.equal(stored.data.items[0].title, 'Yoph Suite');

  api.writeRemote('bookmarks.json', JSON.stringify({
    version: 1,
    updatedAt: '2026-12-10T13:00:00.000Z',
    device: 'other',
    data: {
      folders: [{ id: 'root', name: 'Bookmarks', parent: null }],
      items: [
        { id: 'b1', url: 'https://yoph-kill.github.io/yoph-tools/', title: 'Yoph Suite', folder: 'root', updatedAt: '2026-12-10T12:00:00.000Z' },
        { id: 'b2', url: 'https://example.com/', title: 'Example', folder: 'root', updatedAt: '2026-12-10T13:00:00.000Z' },
      ],
    },
  }));

  const pulled = await sync.pull();
  assert.equal(pulled.ok, true);
  assert.equal(pulled.changed, true);
  const local = sync.snapshot().bookmarks;
  assert.deepEqual(local.items.map(item => item.id).sort(), ['b1', 'b2']);

  const settled = await sync.sync();
  assert.equal(settled.ok, true);
  const again = await sync.sync();
  assert.equal(again.wrote, 0);
});

test('a write from another device wins instead of being overwritten', async () => {
  const api = createFakeApi();
  const { sync } = await signedIn(api, temp());
  await sync.sync();

  /* The account moves on after we last read it: the next push must notice
     the revision and merge rather than clobber. */
  const remote = api.writeRemote('settings.json', JSON.stringify({
    version: 1, updatedAt: '2026-12-10T14:00:00.000Z', device: 'other',
    data: { values: { engine: 'bing' }, updatedAt: '2026-12-10T14:00:00.000Z' },
  }));
  assert.ok(remote.rev > 1);

  const result = await sync.push();
  assert.equal(result.ok, true);
  assert.equal(sync.settings().engine, 'bing');
});

test('signing out leaves the local copy in place', async () => {
  const api = createFakeApi();
  const dir = temp();
  const { sync, account } = await signedIn(api, dir);
  await sync.sync();
  await account.signOut();
  const again = await sync.pull();
  assert.equal(again.signedIn, false);
  assert.ok(fs.existsSync(path.join(dir, 'bookmarks.json')));
});

test('widget switches survive a restart and stay in the account document', async () => {
  const api = createFakeApi();
  const dir = temp();
  const { account, sync } = await signedIn(api, dir);
  await sync.sync();
  sync.setSettings({ widgetAudio: false, widgetWeather: false });
  const pushed = await sync.push();
  assert.equal(pushed.ok, true);
  const stored = JSON.parse(api.readRemote('settings.json'));
  assert.equal(stored.data.values.widgetAudio, false);
  assert.ok(stored.data.keyTimes.widgetAudio, 'the choice carries its own stamp');

  const again = createSync({ account, dir, debounceMs: 5 });
  const loaded = again.load();
  assert.equal(loaded.settings.widgetAudio, false);
  assert.equal(loaded.settings.widgetWeather, false);
  await again.sync();
  assert.equal(again.settings().widgetAudio, false);
});

test('an older settings document cannot switch a widget back on', async () => {
  const api = createFakeApi();
  const { sync } = await signedIn(api, temp());
  await sync.sync();
  api.writeRemote('settings.json', JSON.stringify({
    version: 1,
    updatedAt: '2026-12-10T14:00:00.000Z',
    device: 'other',
    data: { values: { widgetAudio: true, widgetWeather: true }, updatedAt: '2026-12-10T14:00:00.000Z' },
  }));
  sync.setSettings({ widgetAudio: false, widgetWeather: false });
  const pushed = await sync.push();
  assert.equal(pushed.ok, true);
  assert.equal(sync.settings().widgetAudio, false);
  assert.equal(sync.settings().widgetWeather, false);
});
