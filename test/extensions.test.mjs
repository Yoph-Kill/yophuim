import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createFakeElectron } from './fakes/electron.mjs';
import { start } from '../src/main/app.js';
import {
  createExtensions,
  crxIconOf,
  extensionIdOf,
  iconFile,
  optionsOf,
  storePage,
} from '../src/main/extensions.js';

/* A real 16px PNG, so an icon read from disk is decoded the way the browser
   would decode it rather than merely counting bytes. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR42mM4IadBEmIY1TCqYfhqAAArUg4Q8CzRtwAAAABJRU5ErkJggg==',
  'base64',
);

const DARK = 'a'.repeat(32);
const UBLOCK = 'b'.repeat(32);

const manifestOf = (name, extra = {}) => ({
  manifest_version: 3,
  name,
  description: `${name} does something useful`,
  version: '1.2.3',
  action: { default_popup: 'popup.html', default_title: name },
  icons: { 16: 'icon16.png', 128: 'icon128.png' },
  ...extra,
});

const extensionOf = (id, name, extra = {}) => ({
  id,
  name,
  manifest: manifestOf(name, extra.manifest),
  version: '1.2.3',
});

/** A session with as much of the extension surface as the module reads. */
function createSession(list = []) {
  const events = new EventEmitter();
  const session = Object.assign(events, {
    loaded: list.map(extension => ({ ...extension })),
    removed: [],
    getAllExtensions() { return this.loaded; },
    async loadExtension(dir) {
      /* The store keeps each version under its id: <extensions>/<id>/<version>_0 */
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
  return session;
}

/** A session that knows nothing about extensions, like the test fake. */
const bareSession = () => Object.assign(new EventEmitter(), { cookies: {} });

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yoph-ext-'));

test('a store link and a bare id both name an extension', () => {
  assert.equal(extensionIdOf(UBLOCK), UBLOCK);
  assert.equal(
    extensionIdOf(`https://chromewebstore.google.com/detail/ublock-origin/${UBLOCK}?hl=en`),
    UBLOCK,
  );
  assert.equal(extensionIdOf(`  ${DARK}  `), DARK);
  assert.equal(extensionIdOf('https://example.com/'), '');
  assert.equal(extensionIdOf(`not-an-id-${'a'.repeat(32)}-at-all`), '');
  assert.equal(extensionIdOf(''), '');
  assert.equal(extensionIdOf(null), '');
});

test('the icon is the largest one the manifest offers', () => {
  assert.equal(iconFile(extensionOf(DARK, 'Dark Reader').manifest), 'icon128.png');
  assert.equal(iconFile({ icons: { 16: 'small.png', 48: 'big.png' } }), 'big.png');
  assert.equal(iconFile({ icons: { 32: '/icon32.png' } }), '/icon32.png', 'the slash is kept as written');
  assert.equal(
    iconFile({ action: { default_icon: 'action.png' } }),
    'action.png',
    'an action icon stands in when the manifest has no icons',
  );
  assert.equal(iconFile({}), '');
  assert.equal(crxIconOf(DARK), `crx://extension-icon/${DARK}/32/2`);
  assert.equal(crxIconOf(''), '');
});

test('an icon the shell can read travels as a data address', () => {
  const userData = tempDir();
  const dir = path.join(userData, 'extensions', DARK, '1.2.3_0');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'icon128.png'), PNG);
  const session = createSession([]);
  session.loaded = [{ ...extensionOf(DARK, 'Dark Reader'), path: dir }];
  const extensions = createExtensions({ session, userData });

  const row = extensions.list()[0];
  assert.match(row.icon, /^data:image\/png;base64,/, 'a page of ours cannot load chrome-extension://');
  assert.deepEqual(Buffer.from(row.icon.split(',')[1], 'base64'), PNG);
  assert.equal(extensions.list()[0].icon, row.icon, 'the file is read once');
});

test('an icon inside the folder but not on disk falls back to the library route', () => {
  const userData = tempDir();
  const dir = path.join(userData, 'extensions', DARK, '1.2.3_0');
  fs.mkdirSync(dir, { recursive: true });
  const session = createSession([]);
  session.loaded = [{ ...extensionOf(DARK, 'Dark Reader'), path: dir }];
  const row = createExtensions({ session, userData }).list()[0];
  assert.equal(row.icon, crxIconOf(DARK), 'the manifest names a file that is not there');
});

test('a manifest that points outside its own folder is not read', () => {
  const userData = tempDir();
  const dir = path.join(userData, 'extensions', DARK, '1.2.3_0');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(userData, 'extensions', 'secret.png'), PNG);
  const session = createSession([]);
  session.loaded = [{
    ...extensionOf(DARK, 'Dark Reader', { manifest: { icons: { 128: '../../secret.png' } } }),
    path: dir,
  }];
  const row = createExtensions({ session, userData }).list()[0];
  assert.equal(row.icon, crxIconOf(DARK), 'nothing above the extension folder is opened');
});

test('the options page is where the manifest says, if it says', () => {
  assert.equal(optionsOf({ options_page: 'options.html' }), 'options.html');
  assert.equal(optionsOf({ options_ui: { page: 'ui/options.html' } }), 'ui/options.html');
  assert.equal(optionsOf({ options_page: 'options.html', options_ui: { page: 'ui/options.html' } }), 'options.html');
  assert.equal(optionsOf({}), '');
});

test('the store page of an extension is the store page', () => {
  assert.equal(storePage(UBLOCK), `https://chromewebstore.google.com/detail/${UBLOCK}`);
});

test('the list says what is installed, and every extension has nothing pinned at first', () => {
  const userData = tempDir();
  const extensions = createExtensions({
    session: createSession([extensionOf(UBLOCK, 'uBlock Origin'), extensionOf(DARK, 'Dark Reader')]),
    userData,
  });
  const rows = extensions.list();
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => row.name).sort(), ['Dark Reader', 'uBlock Origin']);
  const row = rows.find(item => item.id === DARK);
  assert.equal(row.pinned, false);
  assert.equal(row.action, true, 'an action in the manifest is a button');
  assert.equal(row.options, '', 'no options page in this manifest');
  assert.equal(row.icon, crxIconOf(DARK), 'no folder on disk, so the library draws it');
  assert.equal(row.store, storePage(DARK));
});

test('pinning holds the pin on disk, and the pinned one leads the list', () => {
  const userData = tempDir();
  const session = createSession([extensionOf(UBLOCK, 'uBlock Origin'), extensionOf(DARK, 'Dark Reader')]);
  const extensions = createExtensions({ session, userData });

  assert.deepEqual(extensions.pin(DARK), { ok: true, pinned: true });
  assert.deepEqual(extensions.list().map(row => row.id), [DARK, UBLOCK], 'the pinned one is first');

  const saved = JSON.parse(fs.readFileSync(path.join(userData, 'extensions.json'), 'utf8'));
  assert.deepEqual(saved.pinned, [DARK]);

  const again = createExtensions({ session, userData });
  assert.equal(again.list().find(row => row.id === DARK).pinned, true, 'a restart remembers');

  assert.deepEqual(again.pin(DARK, false), { ok: true, pinned: false });
  assert.deepEqual(again.list().map(row => row.id).sort(), [DARK, UBLOCK].sort());
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(userData, 'extensions.json'), 'utf8')).pinned, []);
});

test('a pin follows the order it was made in', () => {
  const userData = tempDir();
  const extensions = createExtensions({
    session: createSession([extensionOf(UBLOCK, 'uBlock Origin'), extensionOf(DARK, 'Dark Reader')]),
    userData,
  });
  extensions.pin(UBLOCK);
  extensions.pin(DARK);
  assert.deepEqual(extensions.list().map(row => row.id), [UBLOCK, DARK], 'first pinned, first drawn');
});

test('an extension that is not installed cannot be pinned', () => {
  const extensions = createExtensions({ session: createSession([]), userData: tempDir() });
  const result = extensions.pin(DARK);
  assert.equal(result.ok, false);
  assert.match(result.message, /not installed/);
});

test('a pin file full of rubbish is treated as no pins', () => {
  const userData = tempDir();
  fs.writeFileSync(path.join(userData, 'extensions.json'), '{ not json');
  const extensions = createExtensions({ session: createSession([extensionOf(DARK, 'Dark Reader')]), userData });
  assert.equal(extensions.list()[0].pinned, false);
});

test('every change of the extension list is announced', () => {
  const userData = tempDir();
  let told = 0;
  const extensions = createExtensions({
    session: createSession([extensionOf(DARK, 'Dark Reader')]),
    userData,
    onState: () => { told += 1; },
  });
  extensions.pin(DARK);
  assert.equal(told, 1, 'a pin repaints the chrome');
});

test('installing asks the store, and a store that refuses says why', async () => {
  const userData = tempDir();
  const session = createSession([]);
  const asked = [];
  const store = {
    async installExtension(id, options) {
      asked.push({ id, folder: options.extensionsPath, session: options.session });
      if (id === DARK) throw new Error('This item is not available in your country.');
      return extensionOf(id, 'uBlock Origin');
    },
  };
  const extensions = createExtensions({ session, userData, store });

  const ok = await extensions.install(`https://chromewebstore.google.com/detail/x/${UBLOCK}`);
  assert.equal(ok.ok, true);
  assert.equal(ok.id, UBLOCK);
  assert.equal(ok.extension.name, 'uBlock Origin');
  assert.equal(asked[0].id, UBLOCK);
  assert.equal(asked[0].folder, path.join(userData, 'extensions'));

  const refused = await extensions.install(DARK);
  assert.equal(refused.ok, false);
  assert.match(refused.message, /not available in your country/);

  const junk = await extensions.install('https://example.com/extension');
  assert.equal(junk.ok, false);
  assert.match(junk.message, /not a Chrome Web Store link/);
  assert.equal(asked.length, 2, 'junk never reaches the store');
});

test('removing takes the folder, the pin and the extension with it', async () => {
  const userData = tempDir();
  const session = createSession([extensionOf(DARK, 'Dark Reader')]);
  const folder = path.join(userData, 'extensions', DARK);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'manifest.json'), '{}');

  const removed = [];
  /* The real uninstaller takes the extension out of the session; this one has
     to do the same or the second remove would still find it. */
  const store = { async uninstallExtension(id) { removed.push(id); session.removeExtension(id); } };
  const extensions = createExtensions({ session, userData, store });
  extensions.pin(DARK);

  const result = await extensions.remove(DARK);
  assert.equal(result.ok, true);
  assert.deepEqual(removed, [DARK]);
  assert.equal(fs.existsSync(folder), false, 'the unpacked copy is gone too');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(userData, 'extensions.json'), 'utf8')).pinned, []);

  const missing = await extensions.remove(DARK);
  assert.equal(missing.ok, false);
});

/** The folder the store leaves behind: <userData>/extensions/<id>/<version>_0 */
function installedFolder(userData, id, name = 'Dark Reader') {
  const dir = path.join(userData, 'extensions', id, '1.2.3_0');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifestOf(name)));
  return dir;
}

const saved = userData => JSON.parse(fs.readFileSync(path.join(userData, 'extensions.json'), 'utf8'));

test('switching an extension off unloads it, keeps its folder and stays off', async () => {
  const userData = tempDir();
  const dir = installedFolder(userData, DARK);
  const session = createSession([{ ...extensionOf(DARK, 'Dark Reader'), path: dir }]);
  const extensions = createExtensions({ session, userData });
  assert.equal(extensions.list()[0].enabled, true);

  const off = await extensions.setEnabled(DARK, false);
  assert.equal(off.ok, true);
  assert.deepEqual(session.removed, [DARK], 'the session lets go of it, so no background page runs');

  const row = extensions.list().find(item => item.id === DARK);
  assert.ok(row, 'it is still installed, so it is still in the list');
  assert.equal(row.enabled, false);
  assert.equal(row.name, 'Dark Reader', 'the row is read from the manifest in its folder');
  assert.equal(fs.existsSync(dir), true, 'switching off is not removing');
  assert.deepEqual(saved(userData).disabled, [DARK], 'the switch survives a restart');

  const on = await extensions.setEnabled(DARK, true);
  assert.equal(on.ok, true);
  assert.equal(extensions.list().find(item => item.id === DARK).enabled, true);
  assert.deepEqual(saved(userData).disabled, []);
});

test('a delete leaves a tombstone, and the row travels as one', async () => {
  const userData = tempDir();
  installedFolder(userData, DARK);
  const session = createSession([{ ...extensionOf(DARK, 'Dark Reader'), path: path.join(userData, 'extensions', DARK, '1.2.3_0') }]);
  const store = { async uninstallExtension(id) { session.removeExtension(id); } };
  const extensions = createExtensions({ session, userData, store });

  await extensions.remove(DARK);
  assert.equal(fs.existsSync(path.join(userData, 'extensions', DARK)), false);
  const doc = extensions.syncDoc();
  assert.deepEqual(doc.items.map(row => row.id), [DARK]);
  assert.equal(doc.items[0].deleted, true, 'a remove is a record the account can pass on');
  assert.ok(doc.items[0].deletedAt);
  assert.equal(doc.items[0].enabled, undefined, 'a tombstone says nothing about a switch');
});

test('the account list installs, switches and removes here, and says so once', async () => {
  const userData = tempDir();
  const session = createSession([]);
  const asked = [];
  const store = {
    async installExtension(id) {
      asked.push(id);
      const dir = installedFolder(userData, id, 'uBlock Origin');
      session.loaded.push({ ...extensionOf(id, 'uBlock Origin'), path: dir });
      return extensionOf(id, 'uBlock Origin');
    },
  };
  const told = [];
  const extensions = createExtensions({ session, userData, store, onState: info => told.push(info) });

  const applied = await extensions.applyRemote([{ id: UBLOCK, enabled: true, updatedAt: '2026-12-20T10:00:00.000Z' }]);
  assert.equal(applied.ok, true);
  assert.equal(applied.changed, true);
  assert.deepEqual(asked, [UBLOCK], 'an extension the account has and this machine does not is installed');
  assert.equal(extensions.list().find(row => row.id === UBLOCK).enabled, true);
  assert.equal(told.slice(0, -1).every(info => info.applying === true), true, 'the shell stays quiet while it arrives');

  await extensions.applyRemote([{ id: UBLOCK, enabled: false, updatedAt: '2026-12-20T11:00:00.000Z' }]);
  assert.equal(extensions.list().find(row => row.id === UBLOCK).enabled, false, 'the switch follows the account');

  const dropped = await extensions.applyRemote([{ id: UBLOCK, deleted: true, deletedAt: '2026-12-20T12:00:00.000Z', updatedAt: '2026-12-20T12:00:00.000Z' }]);
  assert.equal(dropped.changed, true);
  assert.equal(fs.existsSync(path.join(userData, 'extensions', UBLOCK)), false, 'a delete on the account takes it away here');
  assert.deepEqual(extensions.list(), []);
  assert.equal(told.at(-1).applying, false, 'the last word is for the shell, not the account');
});

test('a list that arrives with nothing new is applied without a second write', async () => {
  const userData = tempDir();
  const dir = installedFolder(userData, DARK);
  const session = createSession([{ ...extensionOf(DARK, 'Dark Reader'), path: dir }]);
  const extensions = createExtensions({ session, userData });
  const rows = extensions.syncDoc().items;

  const first = await extensions.applyRemote(rows);
  assert.equal(first.ok, true);
  assert.equal(first.changed, false, 'the same list twice is not a change');
  assert.equal(fs.existsSync(dir), true);
});

test('the Options button opens the extension page in a tab', () => {
  const opened = [];
  const extensions = createExtensions({
    session: createSession([
      extensionOf(DARK, 'Dark Reader', { manifest: { options_page: 'options.html' } }),
      extensionOf(UBLOCK, 'uBlock Origin'),
    ]),
    userData: tempDir(),
    hooks: { openTab: url => opened.push(url) },
  });
  const result = extensions.options(DARK);
  assert.equal(result.ok, true);
  assert.deepEqual(opened, [`chrome-extension://${DARK}/options.html`]);

  const none = extensions.options(UBLOCK);
  assert.equal(none.ok, false);
  assert.match(none.message, /no settings page/);
});

test('a shell without the extension APIs still lists nothing and starts nothing', async () => {
  const extensions = createExtensions({ session: bareSession(), userData: tempDir() });
  assert.equal(extensions.available(), false);
  assert.equal(await extensions.start(), false);
  assert.deepEqual(extensions.list(), []);
  const install = await extensions.install(UBLOCK);
  assert.equal(install.ok, false);
  assert.match(install.message, /cannot run extensions/);
  extensions.tabOpened({ id: 1 });
  extensions.pin(DARK);
});

test('with an engine, the store is set up once and the tabs are handed over', async () => {
  const userData = tempDir();
  const session = createSession([extensionOf(DARK, 'Dark Reader')]);
  const calls = [];
  const added = [];
  let engineOptions = null;

  class FakeEngine extends EventEmitter {
    static handleCRXProtocol(ses) { calls.push(['crx', ses]); }
    constructor(options) { super(); engineOptions = options; calls.push(['engine', options.session]); }
    addTab(contents, win) { added.push(['add', contents.id, win]); }
    selectTab(contents) { added.push(['select', contents.id]); }
    removeTab(contents) { added.push(['remove', contents.id]); }
  }
  const store = {
    async installChromeWebStore(options) { calls.push(['store', options.extensionsPath, options.session, options.autoUpdate]); },
  };

  const extensions = createExtensions({
    session,
    userData,
    engine: { ElectronChromeExtensions: FakeEngine },
    store,
  });
  assert.equal(await extensions.start(), true);
  assert.equal(await extensions.start(), true, 'starting twice is still one engine');
  assert.equal(calls.filter(call => call[0] === 'engine').length, 1);
  assert.equal(calls.filter(call => call[0] === 'crx').length, 1);
  const storeCall = calls.find(call => call[0] === 'store');
  assert.equal(storeCall[1], path.join(userData, 'extensions'));
  assert.equal(storeCall[3], true, 'the store checks itself for newer versions');

  /* chrome.tabs.create reaches the tab code through the hooks the app gives. */
  const opened = [];
  engineOptions.createTab({ url: 'https://example.com/' });
  assert.equal(engineOptions.session, session);

  /* The tabs already open are attached, and the ones that come later too. */
  extensions.tabOpened({ id: 7 });
  extensions.tabSelected({ id: 7 });
  extensions.tabRemoved({ id: 7 });
  assert.deepEqual(added, [['add', 7, null], ['select', 7], ['remove', 7]]);
  assert.deepEqual(opened, []);

  /* A private tab runs on a session of its own, and its address is not the
     engine's to see. */
  const privateSession = createSession([]);
  extensions.tabOpened({ id: 8, session: privateSession });
  extensions.tabSelected({ id: 8, session: privateSession });
  extensions.tabOpened({ id: 9, session });
  assert.deepEqual(added.slice(3), [['add', 9, null]]);
});

test('the engine is not told to close a page that has already gone', async () => {
  let engineOptions = null;
  class FakeEngine extends EventEmitter {
    static handleCRXProtocol() {}
    constructor(options) { super(); engineOptions = options; }
    addTab() {}
    selectTab() {}
    removeTab() {}
  }
  const closed = [];
  const activated = [];
  const extensions = createExtensions({
    session: createSession([]),
    userData: tempDir(),
    engine: { ElectronChromeExtensions: FakeEngine },
    store: { async installChromeWebStore() {} },
    hooks: {
      closeTab: contents => closed.push(contents.id),
      selectTab: contents => activated.push(contents.id),
    },
  });
  assert.equal(await extensions.start(), true);

  /* A page that is on its way out: the engine reports the same tab twice, once
     while it is open and once as it is destroyed during a quit. */
  const page = (id, gone = false) => ({ id, isDestroyed: () => gone });

  engineOptions.removeTab(page(1, true));
  engineOptions.selectTab(page(1, true));
  assert.deepEqual(closed, [], 'closing a closed tab would re-enter the teardown');
  assert.deepEqual(activated, []);

  engineOptions.removeTab(page(2));
  engineOptions.selectTab(page(2));
  assert.deepEqual(closed, [2]);
  assert.deepEqual(activated, [2]);
});

test('an engine that cannot load is not fatal, and says nothing it cannot back up', async () => {
  const extensions = createExtensions({
    session: createSession([]),
    userData: tempDir(),
    engine: { get ElectronChromeExtensions() { throw new Error('no extensions here'); } },
    store: {},
  });
  assert.equal(await extensions.start(), false);
  assert.match(extensions.problem(), /no extensions here/);
  assert.deepEqual(extensions.list(), [], 'the rest of the app carries on');
});

test('chrome.tabs.create opens a tab in this window and hands the pair back', async () => {
  const session = createSession([]);
  let engineOptions = null;
  const opened = [];
  class FakeEngine extends EventEmitter {
    static handleCRXProtocol() {}
    constructor(options) { super(); engineOptions = options; }
    addTab() {}
    selectTab() {}
    removeTab() {}
  }
  const extensions = createExtensions({
    session,
    userData: tempDir(),
    engine: { ElectronChromeExtensions: FakeEngine },
    store: { async installChromeWebStore() {} },
    hooks: {
      openTab: url => {
        opened.push(url);
        return { contents: { id: 42 }, window: { id: 'win' } };
      },
      window: () => ({ id: 'win' }),
    },
  });
  await extensions.start();
  const pair = await engineOptions.createTab({ url: 'https://example.com/' });
  assert.deepEqual(opened, ['https://example.com/']);
  assert.deepEqual(pair, [{ id: 42 }, { id: 'win' }]);
});

/* --------------------------------------------------------------- in the app */

/** The app, booted with a session that claims to have extensions in it. The
    libraries themselves do not run here (they need Electron), so the engine
    fails to load - which the app is built to survive, and which leaves the
    list, the pins and the menus to be tested on their own. */
async function bootWithExtensions(list) {
  const dir = tempDir();
  const fake = createFakeElectron({ userData: dir });
  const session = fake.electron.session.defaultSession;
  session.loadExtension = async () => {};
  session.getAllExtensions = () => list;
  session.removeExtension = () => {};
  const menus = [];
  fake.electron.Menu.buildFromTemplate = items => {
    menus.push(items);
    return { items, popup() {} };
  };
  const result = await start(fake.electron, {
    userData: dir,
    fetch: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    platform: 'win32',
    arch: 'x64',
    startedAt: performance.now(),
    smokeDelay: 0,
  });
  const invoke = payload => fake.ipcMain.invoke('yoph:action', payload);
  return { ...fake, dir, result, invoke, menus, menusOf: () => menus };
}

const chromeStates = chromeView => chromeView.webContents.sent
  .filter(entry => entry.channel === 'yoph:state')
  .map(entry => entry.payload);

/** Everything the menu card was told to draw; it is the last child view. */
const popoverPayloads = app => app.result.win.contentView.children
  .at(-1).webContents.sent
  .filter(entry => entry.payload && entry.payload.type === 'popover')
  .map(entry => entry.payload.payload);

test('the chrome is told what is installed, with every extension unpinned at first', async () => {
  const app = await bootWithExtensions([extensionOf(DARK, 'Dark Reader')]);
  const states = chromeStates(app.result.win.contentView.children[0]);
  const last = states[states.length - 1];
  assert.ok(Array.isArray(last.extensions), 'the state carries the extension list');
  assert.equal(last.extensions.length, 1);
  assert.equal(last.extensions[0].name, 'Dark Reader');
  assert.equal(last.extensions[0].pinned, false);
});

test('the chrome can list and pin, and a pin comes back in the next state', async () => {
  const app = await bootWithExtensions([extensionOf(DARK, 'Dark Reader')]);
  const listed = await app.invoke({ type: 'extension.list' });
  assert.equal(listed.ok, true);
  assert.equal(listed.extensions.length, 1);
  assert.equal(listed.available, true);

  const pinned = await app.invoke({ type: 'extension.pin', id: DARK, pinned: true });
  assert.equal(pinned.ok, true);
  assert.equal(pinned.pinned, true);
  const saved = JSON.parse(fs.readFileSync(path.join(app.dir, 'extensions.json'), 'utf8'));
  assert.deepEqual(saved.pinned, [DARK]);

  const states = chromeStates(app.result.win.contentView.children[0]);
  assert.equal(states[states.length - 1].extensions[0].pinned, true, 'the toolbar hears about it');
});

test('the three dots hand the same card the row menu, and the list comes back', async () => {
  const app = await bootWithExtensions([
    extensionOf(DARK, 'Dark Reader', { manifest: { options_page: 'options.html' } }),
    extensionOf(UBLOCK, 'uBlock Origin'),
  ]);
  await app.invoke({ type: 'popover.open', kind: 'extensions', x: 24, y: 24, width: 340 });

  const opened = await app.invoke({ type: 'extension.menu', id: DARK });
  assert.equal(opened.ok, true);
  const sheet = popoverPayloads(app).at(-1);
  assert.equal(sheet.kind, 'extension-actions', 'the card is redrawn as the row menu');
  assert.equal(sheet.row.id, DARK);
  assert.equal(sheet.row.name, 'Dark Reader');
  assert.equal(sheet.row.version, '1.2.3');
  assert.equal(sheet.row.pinned, false, 'nothing is pinned yet');
  assert.equal(sheet.row.options, 'options.html');

  await app.invoke({ type: 'extension.menu', id: UBLOCK });
  assert.equal(popoverPayloads(app).at(-1).row.options, '', 'no options page, no Options');

  const back = await app.invoke({ type: 'extension.panel' });
  assert.equal(back.ok, true);
  const list = popoverPayloads(app).at(-1);
  assert.equal(list.kind, 'extensions');
  assert.equal(list.installed.length, 2, 'the list again, as it is now');

  const missing = await app.invoke({ type: 'extension.menu', id: 'x'.repeat(32) });
  assert.equal(missing.ok, false);
});

test('removing an extension asks first, and a refusal keeps it', async () => {
  const app = await bootWithExtensions([extensionOf(DARK, 'Dark Reader')]);
  const asked = [];
  app.electron.dialog = {
    showMessageBox: async (_win, options) => { asked.push(options.message); return { response: 1 }; },
  };
  const refused = await app.invoke({ type: 'extension.remove', id: DARK });
  assert.equal(refused.ok, false);
  assert.equal(refused.cancelled, true);
  assert.deepEqual(asked, ['Remove "Dark Reader"?']);
  assert.equal((await app.invoke({ type: 'extension.list' })).extensions.length, 1, 'still here');
});

test('the store opens in a tab, and an install with no store to ask says so', async () => {
  const app = await bootWithExtensions([]);
  const store = await app.invoke({ type: 'extension.store' });
  assert.equal(store.ok, true);
  const opened = app.result.tabs.list().find(tab => String(tab.url).startsWith('https://chromewebstore.google.com/'));
  assert.ok(opened, 'the store is a page in this browser, not a window somewhere else');

  const refused = await app.invoke({ type: 'extension.install', id: 'nonsense' });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /not a Chrome Web Store link/);
});
