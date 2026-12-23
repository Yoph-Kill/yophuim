import test from 'node:test';
import assert from 'node:assert/strict';
import { envelope, mergeBookmarks, mergeExtensions, mergeHistory, mergeSettings, newer } from '../src/shared/sync.js';

const doc = (data, at) => envelope(data, { at });

test('bookmarks merge by id, newest wins, and a delete stays deleted', () => {
  const local = { folders: [{ id: 'root', name: 'Bookmarks', parent: null }], items: [
    { id: 'a', url: 'https://a.test', title: 'A local', folder: 'root', updatedAt: '2026-01-02T00:00:00Z' },
    { id: 'b', url: 'https://b.test', title: 'B', folder: 'root', updatedAt: '2026-01-01T00:00:00Z' },
  ] };
  const remote = { folders: [{ id: 'root', name: 'Bookmarks', parent: null }], items: [
    { id: 'a', url: 'https://a.test', title: 'A remote', folder: 'root', updatedAt: '2026-01-01T00:00:00Z' },
    { id: 'c', url: 'https://c.test', title: 'C', folder: 'root', updatedAt: '2026-01-03T00:00:00Z' },
    { id: 'b', url: 'https://b.test', title: 'B', folder: 'root', updatedAt: '2026-01-05T00:00:00Z', deleted: true },
  ] };
  const merged = mergeBookmarks(local, remote);
  const shown = merged.store.items.filter(item => !item.deleted);
  assert.deepEqual(shown.map(item => item.id), ['a', 'c']);
  /* The delete is carried as a tombstone so the other machine sees it. */
  assert.equal(merged.store.items.find(item => item.id === 'b').deleted, true);
  assert.equal(merged.store.items[0].title, 'A local');
  assert.equal(merged.changed, true);
});

test('merging the same pair twice changes nothing the second time', () => {
  const local = { folders: [{ id: 'root', name: 'Bookmarks', parent: null }], items: [{ id: 'a', url: 'https://a.test', title: 'A', folder: 'root', updatedAt: '2026-01-02T00:00:00Z' }] };
  const remote = { folders: [{ id: 'root', name: 'Bookmarks', parent: null }], items: [{ id: 'b', url: 'https://b.test', title: 'B', folder: 'root', updatedAt: '2026-01-01T00:00:00Z' }] };
  const once = mergeBookmarks(local, remote);
  const twice = mergeBookmarks(once.store, remote);
  assert.equal(twice.changed, false);
  assert.deepEqual(twice.store, once.store);
});

test('history merge keeps the larger visit count and the later title', () => {
  const local = [{ url: 'https://a.test', title: 'Old', at: '2026-01-01T00:00:00Z', visits: 5 }];
  const remote = [{ url: 'https://a.test', title: 'New', at: '2026-01-02T00:00:00Z', visits: 2 }];
  const merged = mergeHistory(local, remote);
  assert.equal(merged.list.length, 1);
  assert.equal(merged.list[0].visits, 5);
  assert.equal(merged.list[0].title, 'New');
  assert.equal(mergeHistory(merged.list, remote).changed, false);
});

test('history is sorted newest first and capped', () => {
  const local = [
    { url: 'https://a.test', at: '2026-01-01T00:00:00Z', visits: 1 },
    { url: 'https://b.test', at: '2026-01-03T00:00:00Z', visits: 1 },
  ];
  const merged = mergeHistory(local, [], { limit: 1 });
  assert.equal(merged.list.length, 1);
  assert.equal(merged.list[0].url, 'https://b.test');
});

test('settings take the newer side per key', () => {
  const local = { values: { engine: 'google', theme: 'dark' }, updatedAt: '2026-01-02T00:00:00Z' };
  const remote = { values: { engine: 'bing', bookmarksBar: false }, updatedAt: '2026-01-01T00:00:00Z' };
  const merged = mergeSettings(local, remote);
  assert.equal(merged.settings.values.engine, 'google');
  assert.equal(merged.settings.values.theme, 'dark');
  assert.equal(merged.settings.values.bookmarksBar, false);
});

test('newer picks the later document, and copes with a missing side', () => {
  assert.equal(newer(doc({}, '2026-01-01T00:00:00Z'), doc({}, '2026-01-02T00:00:00Z')), 'remote');
  assert.equal(newer(doc({}, '2026-01-03T00:00:00Z'), doc({}, '2026-01-02T00:00:00Z')), 'local');
  assert.equal(newer(null, doc({})), 'remote');
  assert.equal(newer(doc({}), null), 'local');
});

test('a document without timestamps still merges, and does not grow a stamp', () => {
  const local = { folders: [{ id: 'root', name: 'Bookmarks', parent: null }], items: [{ id: 'a', url: 'https://a.test', title: 'A', folder: 'root' }] };
  const merged = mergeBookmarks(local, { folders: [], items: [] });
  assert.equal(merged.store.items[0].url, 'https://a.test');
  assert.equal(merged.store.items[0].updatedAt, undefined);
  assert.equal(merged.changed, false);
});

test('a widget choice keeps its own timestamp when another setting moves later', () => {
  const local = {
    values: { widgetAudio: false, theme: 'light' },
    updatedAt: '2026-01-01T00:00:00Z',
    keyTimes: { widgetAudio: '2026-01-03T00:00:00Z', theme: '2026-01-01T00:00:00Z' },
  };
  const remote = {
    values: { widgetAudio: true, theme: 'dark' },
    updatedAt: '2026-01-04T00:00:00Z',
  };
  const merged = mergeSettings(local, remote);
  assert.equal(merged.settings.values.widgetAudio, false, 'the later widget choice survives an older document');
  assert.equal(merged.settings.values.theme, 'dark', 'other settings still take the newer document');
});

test('a later icon edit cannot undo a delete, but an explicit add-back can', () => {
  const folders = [{ id: 'root', name: 'Bookmarks', parent: null }];
  const deleted = {
    id: 'b', url: 'https://b.test', title: 'B', folder: 'root',
    deleted: true, deletedAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  };
  const laterEdit = {
    id: 'b', url: 'https://b.test', title: 'B', folder: 'root',
    updatedAt: '2026-01-05T00:00:00Z', favicon: 'data:image/png;base64,AA==',
  };
  assert.equal(mergeBookmarks({ folders, items: [laterEdit] }, { folders, items: [deleted] }).store.items[0].deleted, true);

  const readded = { ...laterEdit, restoredAt: '2026-01-06T00:00:00Z' };
  assert.equal(mergeBookmarks({ folders, items: [readded] }, { folders, items: [deleted] }).store.items[0].deleted, undefined);
});

test('the extension list merges by id, and a delete on one machine reaches the other', () => {
  const local = { items: [
    { id: 'a'.repeat(32), enabled: true, updatedAt: '2026-12-20T10:00:00.000Z' },
    { id: 'b'.repeat(32), enabled: true, updatedAt: '2026-12-20T10:00:00.000Z' },
  ] };
  const remote = { items: [
    { id: 'b'.repeat(32), deleted: true, deletedAt: '2026-12-20T11:00:00.000Z', updatedAt: '2026-12-20T11:00:00.000Z' },
    { id: 'c'.repeat(32), enabled: false, updatedAt: '2026-12-20T12:00:00.000Z' },
  ] };
  const merged = mergeExtensions(local, remote);
  assert.equal(merged.changed, true);
  const byId = Object.fromEntries(merged.store.items.map(row => [row.id, row]));
  assert.equal(byId['a'.repeat(32)].enabled, true, 'a row only one side has survives');
  assert.equal(byId['b'.repeat(32)].deleted, true, 'the tombstone wins over the live row');
  assert.equal(byId['c'.repeat(32)].enabled, false, 'the switch travels with the row');
  assert.equal(mergeExtensions(merged.store, remote).changed, false, 'merging the same pair twice changes nothing');
});

test('the switch of an extension follows the newest row', () => {
  const id = 'a'.repeat(32);
  const local = { items: [{ id, enabled: false, updatedAt: '2026-12-20T10:00:00.000Z' }] };
  const remote = { items: [{ id, enabled: true, updatedAt: '2026-12-20T11:00:00.000Z' }] };
  assert.equal(mergeExtensions(local, remote).store.items[0].enabled, true);
  assert.equal(mergeExtensions(remote, local).store.items[0].enabled, true, 'the older row loses either way round');
});
