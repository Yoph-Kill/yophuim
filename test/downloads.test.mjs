import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MAX_ROWS, addRow, clearFinished, detailText, fromDisk, markSeen, patchRow,
  percentOf, removeRow, sizeText, speedText, summary, toDisk, unseenCount, viewRows,
} from '../src/shared/downloads.js';
import { createDownloads } from '../src/main/downloads.js';

const row = (over = {}) => ({
  id: 'd1', name: 'report.pdf', url: 'https://example.test/report.pdf', path: '',
  state: 'progress', received: 0, total: 0, rate: 0, kind: 'file',
  startedAt: 0, endedAt: 0, seen: false, ...over,
});

test('a size reads the way a browser writes it', () => {
  assert.equal(sizeText(0), '');
  assert.equal(sizeText(512), '512 B');
  assert.equal(sizeText(1536), '1.50 KB');
  assert.equal(sizeText(12 * 1024 * 1024), '12.0 MB');
  assert.equal(sizeText(240 * 1024 * 1024), '240 MB');
  assert.equal(speedText(2.5 * 1024 * 1024), '2.50 MB/s');
  assert.equal(speedText(0), '');
});

test('a percent is a number, and -1 when nobody said how big the file is', () => {
  assert.equal(percentOf(row({ received: 25, total: 100 })), 25);
  assert.equal(percentOf(row({ received: 200, total: 100 })), 100);
  assert.equal(percentOf(row({ received: 3, total: 0 })), -1);
});

test('the line under a name says what happened', () => {
  assert.equal(detailText(row({ received: 1024, total: 2048, rate: 1024 })), '1.00 KB of 2.00 KB · 1.00 KB/s');
  assert.equal(detailText(row({ received: 1024 })), '1.00 KB');
  assert.equal(detailText(row({ state: 'paused', received: 10, total: 20 })), 'Paused · 10 B of 20 B');
  assert.equal(detailText(row({ state: 'paused' })), 'Paused');
  assert.equal(detailText(row({ state: 'completed', total: 4096 })), '4.00 KB');
  assert.equal(detailText(row({ state: 'completed' })), 'Done');
  assert.match(detailText(row({ state: 'failed' })), /Failed/);
  assert.match(detailText(row({ state: 'interrupted' })), /Interrupted/);
  assert.equal(detailText(row({ state: 'cancelled' })), 'Cancelled');
});

test('a row only offers the buttons that can work', () => {
  const [running] = viewRows([row({ received: 5, total: 10 })]);
  assert.deepEqual(
    [running.pause, running.resume, running.cancel, running.retry, running.remove, running.open, running.install],
    [true, false, true, false, false, false, false],
  );

  const [paused] = viewRows([row({ state: 'paused' })]);
  assert.deepEqual([paused.pause, paused.resume, paused.cancel, paused.remove], [false, true, true, false]);

  const [done] = viewRows([row({ state: 'completed', path: '/home/me/Downloads/report.pdf', received: 10, total: 10 })]);
  assert.deepEqual([done.open, done.install, done.remove, done.cancel, done.retry], [true, false, true, false, false]);
  assert.equal(done.percent, 100);

  const [update] = viewRows([row({ state: 'completed', kind: 'update', path: '/tmp/Yophuim-Setup-0.7.0.exe' })]);
  assert.equal(update.install, true, 'a finished installer offers Install');

  const [failed] = viewRows([row({ state: 'failed' })]);
  assert.deepEqual([failed.retry, failed.remove, failed.open], [true, true, false]);

  const [noUrl] = viewRows([row({ state: 'failed', url: '' })]);
  assert.equal(noUrl.retry, false, 'nothing to retry without an address');
});

test('the list is capped, and a moving file is never the row that goes', () => {
  let rows = [row({ id: 'active' })];
  for (let index = 0; index < MAX_ROWS + 5; index += 1) {
    rows = addRow(rows, row({ id: 'done' + index, state: 'completed' }));
  }
  assert.equal(rows.length, MAX_ROWS);
  assert.ok(rows.some(item => item.id === 'active'));
  assert.equal(rows[0].id, 'done' + (MAX_ROWS + 4));
});

test('clear leaves the files that are still moving', () => {
  const rows = [row({ id: 'a' }), row({ id: 'b', state: 'paused' }), row({ id: 'c', state: 'completed' })];
  assert.deepEqual(clearFinished(rows).map(item => item.id), ['a', 'b']);
});

test('only a finished file the person has not seen is news', () => {
  const rows = [
    row({ id: 'a', state: 'completed' }),
    row({ id: 'b', state: 'failed' }),
    row({ id: 'c', state: 'completed', seen: true }),
    row({ id: 'd', state: 'cancelled' }),
    row({ id: 'e' }),
  ];
  assert.equal(unseenCount(rows), 2);
  assert.equal(unseenCount(markSeen(rows)), 0);
  assert.equal(markSeen(rows)[0].seen, true);
});

test('a patch touches one row and leaves the others', () => {
  const rows = [row({ id: 'a' }), row({ id: 'b' })];
  const next = patchRow(rows, 'b', { state: 'completed', path: '/x' });
  assert.equal(next[1].state, 'completed');
  assert.equal(next[1].path, '/x');
  assert.equal(next[0].state, 'progress');
  assert.deepEqual(removeRow(rows, 'a').map(item => item.id), ['b']);
});

test('the disk copy is plain, and a moving file comes back interrupted', () => {
  const rows = [
    row({ id: 'a', received: 5, total: 10, rate: 99, startedAt: 5 }),
    row({ id: 'b', state: 'completed', path: '/x', total: 10, endedAt: 9 }),
  ];
  const disk = toDisk(rows);
  assert.deepEqual(Object.keys(disk[0]).sort(), [
    'endedAt', 'id', 'kind', 'name', 'path', 'received', 'seen', 'state', 'total', 'url',
  ]);
  assert.equal(disk[0].state, 'interrupted');
  assert.equal(disk[0].rate, undefined);

  const back = fromDisk(disk);
  assert.equal(back[0].state, 'interrupted');
  assert.equal(back[1].state, 'completed');
  assert.equal(back[1].path, '/x');
  assert.deepEqual(fromDisk(null), []);
  assert.deepEqual(fromDisk([{ id: '' }, null, { id: 'x', state: 'nonsense' }]).map(item => item.state), ['failed']);
});

test('the summary is what the badge and the menu read', () => {
  const rows = [
    row({ id: 'a', received: 30, total: 100 }),
    row({ id: 'b', state: 'paused', received: 10, total: 100 }),
    row({ id: 'c', state: 'completed' }),
  ];
  const view = summary(rows);
  assert.equal(view.active, 2);
  assert.equal(view.unseen, 1);
  assert.equal(view.progress, 30);
  assert.equal(view.paused, false);
  assert.equal(view.items.length, 3);
  assert.equal(summary([row({ id: 'b', state: 'paused' })]).paused, true);
  assert.equal(summary([]).active, 0);
  assert.equal(summary([row({ kind: 'update' })]).update, true);
});

/* ------------------------------------------------------- the store itself */

function fakeItem(over = {}) {
  const item = new EventEmitter();
  Object.assign(item, {
    name: 'report.pdf',
    url: 'https://example.test/report.pdf',
    received: 0,
    total: 0,
    rate: 0,
    paused: false,
    savePath: '',
    cancelled: false,
    setSavePath(target) { this.savePath = target; },
    getFilename() { return this.name; },
    getURL() { return this.url; },
    getReceivedBytes() { return this.received; },
    getTotalBytes() { return this.total; },
    getCurrentBytesPerSecond() { return this.rate; },
    getSavePath() { return this.savePath; },
    isPaused() { return this.paused; },
    pause() { this.paused = true; },
    resume() { this.paused = false; },
    cancel() { this.cancelled = true; this.emit('done', {}, 'cancelled'); },
    ...over,
  });
  return item;
}

function fakeSession() {
  const ses = new EventEmitter();
  ses.started = [];
  ses.downloadURL = url => {
    ses.started.push(url);
    const item = fakeItem({ url });
    queueMicrotask(() => ses.emit('will-download', {}, item));
    return item;
  };
  return ses;
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function makeStore(over = {}) {
  const ses = over.session || fakeSession();
  const saved = [];
  const events = [];
  const shell = {
    opened: [],
    async openPath(target) { this.opened.push(target); return ''; },
    showItemInFolder(target) { this.shown = target; },
  };
  const store = createDownloads({
    session: ses,
    shell,
    save: rows => saved.push(rows),
    load: () => over.load || [],
    onEvent: event => events.push(event),
    kindOf: url => (url.includes('Yophuim-Setup') ? 'update' : 'file'),
    folder: () => '/home/me/Downloads',
    ...over.store,
  });
  return { store, ses, saved, events, shell };
}

test('a download that starts becomes a row that moves', async () => {
  const { store, ses, saved, events } = makeStore();
  store.start('https://example.test/report.pdf');
  await wait(0);

  const [row1] = store.state().items;
  assert.equal(row1.name, 'report.pdf');
  assert.equal(row1.state, 'progress');
  assert.equal(store.state().active, 1);
  assert.equal(events[0].type, 'download-start');

  assert.equal(saved.length > 0, true, 'the new row is written to disk');
  assert.equal(store.list()[0].state, 'progress');
});

test('progress, pause, resume and a finished file', async () => {
  const ses = fakeSession();
  const { store } = makeStore({ session: ses });
  const item = fakeItem();
  ses.emit('will-download', {}, item);
  const id = store.list()[0].id;

  item.received = 512;
  item.total = 1024;
  item.rate = 256;
  item.emit('updated', {}, 'progressing');
  let view = store.state().items[0];
  assert.equal(view.percent, 50);
  assert.match(view.detail, /512 B of 1.00 KB · 256 B\/s/);

  store.pause(id);
  assert.equal(store.list()[0].state, 'paused');
  assert.equal(store.state().items[0].resume, true);
  store.resume(id);
  assert.equal(store.list()[0].state, 'progress');

  item.received = 1024;
  item.savePath = '/home/me/Downloads/report.pdf';
  item.emit('done', {}, 'completed');
  view = store.state().items[0];
  assert.equal(view.state, 'completed');
  assert.equal(view.open, true);
  assert.equal(view.detail, '1.00 KB');
  assert.equal(store.state().unseen, 1);

  const opened = await store.open(id);
  assert.equal(opened.ok, true);
  assert.equal(store.show(id).ok, true);
});

test('a cancelled file is not news, and removing it forgets it', () => {
  const ses = fakeSession();
  const { store } = makeStore({ session: ses });
  const item = fakeItem();
  ses.emit('will-download', {}, item);
  const id = store.list()[0].id;

  store.cancel(id);
  assert.equal(item.cancelled, true);
  assert.equal(store.list()[0].state, 'cancelled');
  assert.equal(store.state().unseen, 0);

  store.remove(id);
  assert.equal(store.list().length, 0);
  assert.equal(store.state().items.length, 0);
});

test('an interrupted file offers a retry that starts again', async () => {
  const ses = fakeSession();
  const { store } = makeStore({ session: ses });
  const item = fakeItem();
  ses.emit('will-download', {}, item);
  const id = store.list()[0].id;
  item.emit('done', {}, 'interrupted');

  const view = store.state().items[0];
  assert.equal(view.state, 'interrupted');
  assert.equal(view.retry, true);
  assert.equal(view.open, false);

  const retried = store.retry(id);
  assert.equal(retried.ok, true);
  await wait(0);
  assert.equal(ses.started.length, 1);
  assert.equal(store.list().length, 1, 'the old row is replaced, not doubled');
  assert.notEqual(store.list()[0].id, id);
});

test('an update download is tagged as one, and offers Install when it lands', async () => {
  const ses = fakeSession();
  const { store } = makeStore({ session: ses });
  store.start('https://github.test/Yophuim-Setup-0.7.0.exe');
  await wait(0);
  const first = store.list()[0];
  assert.equal(first.kind, 'update');
  assert.equal(store.state().update, true);

  const live = fakeItem({ url: 'https://github.test/Yophuim-Setup-0.7.0.exe', name: 'Yophuim-Setup-0.7.0.exe' });
  ses.emit('will-download', {}, live);
  live.savePath = '/tmp/Yophuim-Setup-0.7.0.exe';
  live.emit('done', {}, 'completed');
  const installer = store.state().items.find(entry => entry.install);
  assert.ok(installer, 'the installer row offers Install');
});

test('clear all keeps the moving file, and seen silences the badge', () => {
  const ses = fakeSession();
  const { store } = makeStore({ session: ses });
  const moving = fakeItem({ name: 'big.iso' });
  ses.emit('will-download', {}, moving);
  const done = fakeItem({ name: 'small.txt' });
  ses.emit('will-download', {}, done);
  done.emit('done', {}, 'completed');

  assert.equal(store.state().unseen, 1);
  store.seen();
  assert.equal(store.state().unseen, 0);

  store.clear();
  assert.deepEqual(store.list().map(row => row.name), ['big.iso']);
});

test('a saved list comes back, and the moving file is interrupted', () => {
  const saved = [
    { id: 'd1', name: 'a.txt', url: 'https://x.test/a.txt', state: 'progress', received: 1, total: 4 },
    { id: 'd2', name: 'b.txt', url: 'https://x.test/b.txt', state: 'completed', path: '/b', total: 9 },
  ];
  const { store } = makeStore({ load: saved });
  assert.equal(store.list().length, 2);
  assert.equal(store.list()[0].state, 'interrupted');
  assert.equal(store.list()[1].state, 'completed');
});

test('a download only starts for https, and only once', async () => {
  const ses = fakeSession();
  const { store } = makeStore({ session: ses });
  assert.equal(store.start('http://plain.test/x.exe').ok, false);
  assert.equal(store.start('javascript:alert(1)').ok, false);
  assert.equal(ses.started.length, 0);

  store.start('https://example.test/x.exe');
  await wait(0);
  store.track(ses);
  assert.equal(store.list().length, 1, 'attaching twice does not double the rows');
});

test('an incognito download never reaches the normal profile list', async () => {
  const normal = fakeSession();
  const secret = fakeSession();
  const { store, saved } = makeStore({ session: normal });
  store.track(secret, { private: true });

  const item = secret.downloadURL('https://example.test/secret.pdf');
  item.name = 'secret.pdf';
  await wait(0);
  const normalItem = normal.downloadURL('https://example.test/report.pdf');
  normalItem.name = 'report.pdf';
  await wait(0);
  store.flush();

  assert.equal(store.list().some(row => row.name === 'secret.pdf'), true, 'listed while incognito lasts');
  assert.equal(saved.flat().some(row => row.name === 'secret.pdf'), false, 'never written to disk');
  assert.equal(saved.flat().some(row => row.name === 'report.pdf'), true, 'the normal file is written');

  store.forgetPrivate();
  assert.equal(store.list().some(row => row.name === 'secret.pdf'), false, 'leaving incognito forgets it');
  assert.equal(item.cancelled, true, 'a file still moving is stopped');
  assert.equal(store.list().some(row => row.name === 'report.pdf'), true);
});

test('a download is given a path in the downloads folder, so no dialog opens', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoph-downloads-'));
  const ses = fakeSession();
  const { store } = makeStore({ session: ses, store: { folder: () => dir } });
  const item = fakeItem();
  ses.emit('will-download', {}, item);
  assert.equal(item.savePath, path.join(dir, 'report.pdf'));
  assert.equal(store.list()[0].name, 'report.pdf');
  fs.rmSync(dir, { recursive: true, force: true });
});
