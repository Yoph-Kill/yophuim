import test from 'node:test';
import assert from 'node:assert/strict';
import * as h from '../src/shared/history.js';

test('a second visit bumps the row instead of adding one', () => {
  let list = h.record([], { url: 'https://a.test', title: 'A', at: '2026-01-01T10:00:00Z' });
  list = h.record(list, { url: 'https://a.test', title: 'A again', at: '2026-01-01T11:00:00Z' });
  assert.equal(list.length, 1);
  assert.equal(list[0].visits, 2);
  assert.equal(list[0].title, 'A again');
});

test('the newest visit is first', () => {
  let list = h.record([], { url: 'https://a.test', title: 'A', at: '2026-01-01T10:00:00Z' });
  list = h.record(list, { url: 'https://b.test', title: 'B', at: '2026-01-01T11:00:00Z' });
  assert.equal(list[0].url, 'https://b.test');
});

test('internal pages are never recorded', () => {
  assert.equal(h.record([], { url: 'yoph://settings' }).length, 0);
});

test('a fragment does not make a second row', () => {
  let list = h.record([], { url: 'https://a.test/page' });
  list = h.record(list, { url: 'https://a.test/page#part' });
  assert.equal(list.length, 1);
});

test('the list is capped', () => {
  let list = [];
  for (let i = 0; i < 30; i += 1) list = h.record(list, { url: 'https://' + i + '.test' }, { limit: 10 });
  assert.equal(list.length, 10);
});

test('top sites counts visits per host', () => {
  let list = [];
  list = h.record(list, { url: 'https://news.test/a' });
  list = h.record(list, { url: 'https://news.test/b' });
  list = h.record(list, { url: 'https://other.test/' });
  const top = h.topSites(list, 2);
  assert.equal(top[0].host, 'news.test');
  assert.equal(top.length, 2);
});

test('suggestions prefer bookmarks, then history, then substrings', () => {
  const history = [
    { url: 'https://example.com/docs', title: 'Docs', visits: 4, at: '2026-01-01T00:00:00Z' },
    { url: 'https://blog.test/example', title: 'An example post', visits: 1, at: '2026-01-01T00:00:00Z' },
  ];
  const bookmarks = [{ url: 'https://example.com', title: 'Example' }];
  const items = h.suggest(history, bookmarks, 'exa');
  assert.equal(items[0].kind, 'bookmark');
  assert.ok(items.some(item => item.kind === 'history'));
  assert.equal(h.suggest(history, bookmarks, '').length, 0);
});

test('removing and clearing', () => {
  const list = h.record([], { url: 'https://a.test' });
  assert.equal(h.remove(list, 'https://a.test').length, 0);
  assert.equal(h.clear().length, 0);
});
