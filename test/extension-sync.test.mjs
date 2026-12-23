import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createAccount } from '../src/main/account.js';
import { createSync } from '../src/main/sync.js';
import { createExtensions } from '../src/main/extensions.js';
import { createFakeApi } from './fakes/api.mjs';

/* The two halves of the account sync, put together the way the app does it:
   the sync engine keeps the list, the extension module installs, switches and
   removes. The store is the one thing that cannot be real here — a download
   needs the Chrome Web Store — so it writes the folder the store would write
   and hands the extension back. */

const DARK = 'a'.repeat(32);
const UBLOCK = 'b'.repeat(32);
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yophuim-extsync-'));

const manifestOf = (name, id) => ({
  manifest_version: 3,
  name,
  version: '1.2.3',
  key: id,
  action: { default_popup: 'popup.html' },
  icons: { 128: 'icon128.png' },
});

function createSession() {
  const events = new EventEmitter();
  return Object.assign(events, {
    loaded: [],
    removed: [],
    getAllExtensions() { return this.loaded; },
    async loadExtension(dir) {
      const id = path.basename(path.dirname(dir));
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
      const extension = { id, name: manifest.name, version: manifest.version, manifest, path: dir };
      this.loaded.push(extension);
      events.emit('extension-loaded', {}, extension);
      return extension;
    },
    removeExtension(id) {
      this.removed.push(id);
      this.loaded = this.loaded.filter(extension => extension.id !== id);
      events.emit('extension-unloaded', {}, { id });
    },
  });
}

function installedFolder(userData, id, name) {
  const dir = path.join(userData, 'extensions', id, '1.2.3_0');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifestOf(name, id)));
  return dir;
}

async function signedIn(api, dir) {
  const account = createAccount({ fetchImpl: api.fetch, store: null });
  const result = await account.signIn('ada', 'password');
  assert.equal(result.ok, true);
  const sync = createSync({ account, dir, debounceMs: 5 });
  sync.load();
  /* The documents the app always has, empty: this test is about extensions. */
  sync.setBookmarks({ folders: [{ id: 'root', name: 'Bookmarks', parent: null }], items: [] });
  sync.setHistory({ items: [] });
  sync.setSettings({});
  return sync;
}

test('signing in installs the extensions the account has, and switches them the way it says', async () => {
  const api = createFakeApi();
  const dir = temp();
  const session = createSession();
  const asked = [];
  const store = {
    async installExtension(id) {
      asked.push(id);
      const folder = installedFolder(dir, id, 'uBlock Origin');
      session.loaded.push({ id, name: 'uBlock Origin', version: '1.2.3', manifest: manifestOf('uBlock Origin', id), path: folder });
      return session.loaded.at(-1);
    },
  };
  const extensions = createExtensions({ session, userData: dir, store });
  const sync = await signedIn(api, dir);
  await sync.sync();

  /* The account, as another machine left it: one extension this one does not
     have, and one that is switched off. */
  api.writeRemote('extensions-sync.json', JSON.stringify({
    version: 1,
    updatedAt: '2026-12-20T10:00:00.000Z',
    data: {
      items: [
        { id: UBLOCK, enabled: true, updatedAt: '2026-12-20T10:00:00.000Z' },
        { id: DARK, enabled: false, updatedAt: '2026-12-20T10:00:00.000Z' },
      ],
    },
  }));
  const pulled = await sync.pull();
  assert.equal(pulled.ok, true);

  await extensions.applyRemote(sync.snapshot().extensions);
  assert.deepEqual(asked, [UBLOCK, DARK], 'both rows were installed here');
  const list = extensions.list();
  assert.equal(list.find(row => row.id === UBLOCK).enabled, true);
  assert.equal(list.find(row => row.id === DARK).enabled, false, 'the switch arrives with the row');
  assert.deepEqual(session.removed, [DARK], 'a switched-off extension is not loaded into the session');
});

test('a delete here reaches the account, and a second device takes it away', async () => {
  const api = createFakeApi();
  const dir = temp();
  const session = createSession();
  const folder = installedFolder(dir, DARK, 'Dark Reader');
  session.loaded.push({ id: DARK, name: 'Dark Reader', version: '1.2.3', manifest: manifestOf('Dark Reader', DARK), path: folder });
  const store = {
    async uninstallExtension(id) {
      session.removeExtension(id);
      fs.rmSync(path.join(dir, 'extensions', id), { recursive: true, force: true });
    },
  };
  const extensions = createExtensions({ session, userData: dir, store });
  const sync = await signedIn(api, dir);
  await sync.sync();

  sync.setExtensions(extensions.syncDoc().items);
  await sync.push();
  assert.deepEqual(JSON.parse(api.readRemote('extensions-sync.json')).data.items.map(row => row.id), [DARK]);

  await extensions.remove(DARK);
  sync.setExtensions(extensions.syncDoc().items);
  await sync.push();

  const stored = JSON.parse(api.readRemote('extensions-sync.json')).data.items;
  assert.equal(stored.length, 1);
  assert.equal(stored[0].id, DARK);
  assert.equal(stored[0].deleted, true, 'the account keeps the tombstone, so every device sees the delete');

  /* The other device pulls: its own row for the same extension is gone. */
  const other = temp();
  installedFolder(other, DARK, 'Dark Reader');
  const sync2 = await signedIn(api, other);
  const pulled = await sync2.pull();
  assert.equal(pulled.ok, true);
  const row = sync2.snapshot().extensions.find(item => item.id === DARK);
  assert.equal(row.deleted, true);
});
