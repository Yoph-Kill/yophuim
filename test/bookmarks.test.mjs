import test from 'node:test';
import assert from 'node:assert/strict';
import * as b from '../src/shared/bookmarks.js';

test('adding the same url twice keeps one bookmark', () => {
  let store = b.empty();
  const first = b.add(store, { url: 'https://example.com', title: 'Example' });
  store = first.store;
  const second = b.add(store, { url: 'https://example.com', title: 'Example again' });
  assert.equal(second.added, false);
  assert.equal(second.store.items.length, 1);
});

test('a title falls back to the address', () => {
  const { item } = b.add(b.empty(), { url: 'https://example.com/a/b', title: '' });
  assert.equal(item.title, 'example.com/a/b');
});

test('only real addresses are kept', () => {
  const { added, item } = b.add(b.empty(), { url: 'javascript:alert(1)' });
  assert.equal(added, false);
  assert.equal(item, null);
});

test('deleting a folder takes what is inside it', () => {
  let store = b.empty();
  const made = b.addFolder(store, { name: 'Work' });
  store = made.store;
  const inner = b.addFolder(store, { name: 'Deep', parent: made.folder.id });
  store = inner.store;
  store = b.add(store, { url: 'https://a.test', folder: inner.folder.id }).store;
  store = b.add(store, { url: 'https://b.test' }).store;
  assert.equal(b.search(store, '').length, 2);
  const after = b.remove(store, made.folder.id);
  assert.equal(b.search(after, '').length, 1);
  assert.equal(b.search(after, '')[0].url, 'https://b.test');
  assert.equal(b.children(after).length, 0);
  /* The delete is a tombstone, so the other machine can learn about it. */
  assert.equal(after.items.filter(item => item.deleted).length, 1);
});

test('the root folder cannot be deleted', () => {
  const store = b.empty();
  assert.deepEqual(b.remove(store, b.ROOT), store);
});

test('search looks at titles and addresses', () => {
  let store = b.empty();
  store = b.add(store, { url: 'https://news.test/story', title: 'A story' }).store;
  store = b.add(store, { url: 'https://other.test', title: 'Nothing' }).store;
  assert.equal(b.search(store, 'story').length, 1);
  assert.equal(b.search(store, 'other.test').length, 1);
  assert.equal(b.search(store, '').length, 2);
});

test('a broken document is repaired, not trusted', () => {
  const store = b.sanitize({
    folders: [{ id: 'f1', name: 'Kept', parent: 'root' }, { id: 'root', name: 'x', parent: null }, null],
    items: [
      { id: 'a', url: 'https://one.test', title: 'One', folder: 'f1' },
      { id: 'b', url: 'https://one.test', title: 'Twin', folder: 'f1' },
      { id: 'c', url: 'not a url', title: 'Bad' },
      { id: 'd', url: 'https://two.test', folder: 'missing-folder' },
    ],
  });
  assert.equal(store.folders.length, 2);
  assert.equal(store.items.length, 2);
  assert.equal(store.items[1].folder, b.ROOT);
  assert.equal(b.sanitize(null).items.length, 0);
});

test('a deleted bookmark can be added back under the same id', () => {
  const added = b.add(b.empty(), { url: 'https://a.test', title: 'A' });
  const removed = b.remove(added.store, added.item.id);
  const again = b.add(removed, { url: 'https://a.test', title: 'A again' });
  assert.equal(again.added, true);
  assert.equal(again.item.id, added.item.id);
  assert.equal(b.search(again.store, '').length, 1);
});

test('old tombstones are dropped, new ones are kept', () => {
  const now = Date.parse('2026-12-10T00:00:00Z');
  const store = b.sanitize({
    items: [
      { id: 'old', url: 'https://old.test', folder: 'root', deleted: true, updatedAt: '2025-01-01T00:00:00Z' },
      { id: 'new', url: 'https://new.test', folder: 'root', deleted: true, updatedAt: '2026-12-01T00:00:00Z' },
    ],
  }, { now });
  assert.deepEqual(store.items.map(item => item.id), ['new']);
});

test('moving and renaming keep the tree sane', () => {
  let store = b.empty();
  const made = b.addFolder(store, { name: 'Reading' });
  store = made.store;
  const added = b.add(store, { url: 'https://a.test', title: 'A' });
  store = b.moveTo(added.store, added.item.id, made.folder.id);
  assert.equal(b.itemsIn(store, made.folder.id).length, 1);
  store = b.renameFolder(store, made.folder.id, 'Later');
  assert.equal(store.folders.find(f => f.id === made.folder.id).name, 'Later');
  assert.equal(b.tree(store).children[0].items.length, 1);
});

test('a bookmark can be given a new name and a new address', () => {
  const added = b.add(b.empty(), { url: 'https://old.test/page', title: 'Old' });
  const store = b.update(added.store, added.item.id, { title: 'New name', url: 'https://new.test/' });
  const item = store.items.find(row => row.id === added.item.id);
  assert.equal(item.title, 'New name');
  assert.equal(item.url, 'https://new.test/');
  assert.equal(store.items.length, 1);
});

test('an address that is not one leaves the old address alone', () => {
  const added = b.add(b.empty(), { url: 'https://keep.test/', title: 'Keep' });
  const store = b.update(added.store, added.item.id, { url: 'javascript:alert(1)' });
  assert.equal(store.items.find(row => row.id === added.item.id).url, 'https://keep.test/');
});

test('a bookmark keeps the page icon it was given, and nothing stranger', () => {
  const icon = b.add(b.empty(), { url: 'https://icon.test/', title: 'Icon', favicon: 'https://icon.test/favicon.ico' });
  assert.equal(icon.item.favicon, 'https://icon.test/favicon.ico');

  const hostile = b.add(b.empty(), { url: 'https://bad.test/', title: 'Bad', favicon: 'javascript:alert(1)' });
  assert.equal(hostile.item.favicon, '');

  const later = b.update(icon.store, icon.item.id, { favicon: 'data:image/png;base64,AAAA' });
  assert.equal(later.items.find(row => row.id === icon.item.id).favicon, 'data:image/png;base64,AAAA');

  const cleared = b.update(later, icon.item.id, { favicon: '' });
  assert.equal(cleared.items.find(row => row.id === icon.item.id).favicon, '');
});

test('an inline favicon may be larger than a url, up to a limit', () => {
  const small = 'data:image/png;base64,' + 'A'.repeat(5000);
  const kept = b.add(b.empty(), { url: 'https://inline.test/', title: 'Inline', favicon: small });
  assert.equal(kept.item.favicon, small);

  const huge = 'data:image/png;base64,' + 'A'.repeat(b.DATA_ICON_MAX);
  const refused = b.add(b.empty(), { url: 'https://huge.test/', title: 'Huge', favicon: huge });
  assert.equal(refused.item.favicon, '');

  const longUrl = 'https://icon.test/' + 'a'.repeat(b.ICON_MAX);
  const urlRefused = b.add(b.empty(), { url: 'https://long.test/', title: 'Long', favicon: longUrl });
  assert.equal(urlRefused.item.favicon, '');
});

test('an icon that arrives later fills empty bookmarks for that site only', () => {
  let store = b.empty();
  store = b.add(store, { url: 'https://late.test/a', title: 'A' }).store;
  store = b.add(store, { url: 'https://late.test/b', title: 'B' }).store;
  store = b.add(store, { url: 'https://other.test/', title: 'Other' }).store;
  const kept = b.add(store, { url: 'https://late.test/c', title: 'C', favicon: 'https://late.test/c.ico' });
  store = kept.store;

  const filled = b.fillIcons(store, 'https://late.test', 'data:image/png;base64,AAAA');
  assert.equal(filled.items.find(row => row.url === 'https://late.test/a').favicon, 'data:image/png;base64,AAAA');
  assert.equal(filled.items.find(row => row.url === 'https://late.test/b').favicon, 'data:image/png;base64,AAAA');
  assert.equal(filled.items.find(row => row.url === 'https://late.test/c').favicon, 'https://late.test/c.ico');
  assert.equal(filled.items.find(row => row.url === 'https://other.test/').favicon, '');
  assert.equal(b.fillIcons(filled, 'https://late.test', 'data:image/png;base64,AAAA'), filled);
});

test('a bookmark moves to a new position among its siblings', () => {
  let store = b.empty();
  store = b.add(store, { url: 'https://one.test/', title: 'One' }).store;
  store = b.add(store, { url: 'https://two.test/', title: 'Two' }).store;
  store = b.add(store, { url: 'https://three.test/', title: 'Three' }).store;
  const ids = store.items.map(item => item.id);

  const moved = b.move(store, ids[0], 2);
  assert.deepEqual(moved.items.map(item => item.title), ['Two', 'Three', 'One']);
  assert.equal(moved.items.find(item => item.id === ids[0]).updatedAt, moved.items.find(item => item.id === ids[0]).updatedAt);

  const back = b.move(moved, ids[0], 0);
  assert.deepEqual(back.items.map(item => item.title), ['One', 'Two', 'Three']);
  assert.equal(b.move(back, ids[0], 0), back);
  assert.equal(b.move(back, 'missing', 1), back);
});

test('a trailing slash or fragment does not make a second bookmark', () => {
  const first = b.add(b.empty(), { url: 'https://same.test', title: 'Same' });
  const second = b.add(first.store, { url: 'https://same.test/#top', title: 'Same again' });
  assert.equal(second.added, false);
  assert.equal(second.item.id, first.item.id);
  assert.equal(b.sameUrl('https://same.test', 'https://same.test/#top'), true);
  assert.equal(b.sameUrl('https://same.test/?a=1', 'https://same.test/?a=2'), false);
});

test('an account tombstone with no address is still a tombstone', () => {
  const cleaned = b.sanitize({
    items: [{ id: 'gone', deleted: true, deletedAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' }],
  });
  assert.equal(cleaned.items.length, 1);
  assert.equal(cleaned.items[0].id, 'gone');
  assert.equal(cleaned.items[0].deleted, true);
  assert.equal(cleaned.items[0].url, '');
});

test('a repaired document keeps the favicon it was given', () => {
  const icon = 'data:image/png;base64,' + 'A'.repeat(5000);
  const store = b.sanitize({
    items: [{ id: 'a', url: 'https://icon.test/', title: 'Icon', folder: 'root', favicon: icon }],
  });
  assert.equal(store.items[0].favicon, icon);
});
