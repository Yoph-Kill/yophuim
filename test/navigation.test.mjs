import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeElectron } from './fakes/electron.mjs';
import { createTabs } from '../src/main/tabs.js';

function makeTabs() {
  const fake = createFakeElectron();
  const win = new fake.FakeWindow({ width: 1280, height: 800 });
  const tabs = createTabs({ electron: fake.electron, preloadPage: '/tmp/page.cjs', onState: () => {} });
  tabs.attachTo(win);
  return { fake, win, tabs };
}

const event = () => ({ prevented: false, preventDefault() { this.prevented = true; } });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('one of our own pages cannot navigate itself away', () => {
  const { tabs } = makeTabs();
  const id = tabs.open('yoph://newtab');
  const view = tabs.view(id);

  const nav = event();
  view.webContents.emit('will-navigate', nav, 'https://example.com');
  assert.equal(nav.prevented, true, 'a yoph:// page stays where it is');
});

test('a page the tab has been sent to may follow its own links', async () => {
  const { tabs } = makeTabs();
  const id = tabs.open('yoph://newtab');

  /* A page reports its title, url and loading state, and each report replaces
     the tab object in the list. The guard has to read the live tab, not the
     copy the view was made with, or a page that has left yoph:// still looks
     like one of ours and its links go nowhere. */
  await tick();
  tabs.navigate(id, 'https://example.com');
  await tick();
  const view = tabs.view(id);

  const nav = event();
  view.webContents.emit('will-navigate', nav, 'https://www.iana.org/help/example-domains');
  assert.equal(nav.prevented, false, 'a link on a real page opens');
});

test('going back to an internal page restores the guard', async () => {
  const { tabs } = makeTabs();
  const id = tabs.open('https://example.com');
  await tick();
  tabs.navigate(id, 'yoph://settings');

  const nav = event();
  tabs.view(id).webContents.emit('will-navigate', nav, 'https://example.com');
  assert.equal(nav.prevented, true);
});

test('the last tab closing tells the app, so it can close the window', () => {
  const fake = createFakeElectron();
  const win = new fake.FakeWindow();
  let emptied = 0;
  const tabs = createTabs({
    electron: fake.electron,
    preloadPage: '/tmp/page.cjs',
    onState: () => {},
    onEmpty: () => { emptied += 1; },
  });
  tabs.attachTo(win);

  const first = tabs.open('https://example.com');
  const second = tabs.open('https://example.org');
  tabs.close(first);
  assert.equal(emptied, 0, 'one tab left, the window stays');
  tabs.close(second);
  assert.equal(emptied, 1);
});

test('a page icon waits until the load stops and belongs to that address', async () => {
  const { tabs } = makeTabs();
  const id = tabs.open('https://example.com');
  await tick();
  const view = tabs.view(id);
  const icon = () => tabs.state().tabs.find(item => item.id === id).favicon;

  view.webContents.loading = true;
  view.webContents.emit('did-start-loading');
  view.webContents.emit('page-favicon-updated', {}, ['https://example.com/favicon.ico']);
  assert.equal(icon(), '', 'an icon seen while loading is held back');

  view.webContents.loading = false;
  view.webContents.emit('did-stop-loading');
  assert.equal(icon(), 'https://example.com/favicon.ico');

  view.webContents.loading = true;
  view.webContents.emit('did-start-loading');
  assert.equal(icon(), '', 'a reload clears the old icon at once');

  view.webContents.loading = false;
  view.webContents.emit('page-favicon-updated', {}, ['https://example.com/late.ico']);
  assert.equal(icon(), 'https://example.com/late.ico', 'an icon after the load applies at once');

  view.webContents.loading = true;
  view.webContents.emit('did-start-loading');
  view.webContents.emit('page-favicon-updated', {}, ['https://old.test/favicon.ico']);
  view.webContents.url = 'https://new.test/';
  view.webContents.loading = false;
  view.webContents.emit('did-stop-loading');
  assert.equal(icon(), '', 'an icon from the page being left is dropped');
});
