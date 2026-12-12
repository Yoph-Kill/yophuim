import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTab, insert, remove, move, step, byNumber, update, describe, resetIds } from '../src/shared/tabs.js';

const tab = (id, extra = {}) => makeTab({ id, url: 'https://' + id + '.test', title: id, ...extra });

test('pinned tabs sit on the left', () => {
  resetIds();
  let tabs = [tab('a'), tab('b')];
  tabs = insert(tabs, tab('pin', { pinned: true }));
  assert.deepEqual(tabs.map(item => item.id), ['pin', 'a', 'b']);
  tabs = insert(tabs, tab('pin2', { pinned: true }));
  assert.deepEqual(tabs.map(item => item.id), ['pin', 'pin2', 'a', 'b']);
});

test('insert honours an index', () => {
  const tabs = insert([tab('a'), tab('c')], tab('b'), { index: 1 });
  assert.deepEqual(tabs.map(item => item.id), ['a', 'b', 'c']);
});

test('closing the active tab picks the one to its right, then the left', () => {
  const tabs = [tab('a'), tab('b'), tab('c')];
  assert.equal(remove(tabs, 'b', 'b').nextActiveId, 'c');
  assert.equal(remove(tabs, 'c', 'c').nextActiveId, 'b');
  assert.equal(remove([tab('only')], 'only', 'only').nextActiveId, null);
});

test('closing a background tab leaves the active one alone', () => {
  const tabs = [tab('a'), tab('b')];
  const result = remove(tabs, 'a', 'b');
  assert.equal(result.nextActiveId, 'b');
  assert.deepEqual(result.tabs.map(item => item.id), ['b']);
});

test('moving a tab lands it where it was dropped', () => {
  const tabs = [tab('a'), tab('b'), tab('c')];
  assert.deepEqual(move(tabs, 'a', 2).map(item => item.id), ['b', 'c', 'a']);
  assert.deepEqual(move(tabs, 'c', 0).map(item => item.id), ['c', 'a', 'b']);
  assert.deepEqual(move(tabs, 'a', 99).map(item => item.id), ['b', 'c', 'a']);
});

test('Ctrl+Tab wraps, Ctrl+9 is the last tab', () => {
  const tabs = [tab('a'), tab('b'), tab('c')];
  assert.equal(step(tabs, 'c', 1), 'a');
  assert.equal(step(tabs, 'a', -1), 'c');
  assert.equal(byNumber(tabs, 1), 'a');
  assert.equal(byNumber(tabs, 9), 'c');
  assert.equal(byNumber(tabs, 5), null);
});

test('update never changes the id', () => {
  const tabs = update([tab('a')], 'a', { id: 'hacked', title: 'New' });
  assert.equal(tabs[0].id, 'a');
  assert.equal(tabs[0].title, 'New');
});

test('describe is what the sidebar is given, with the id the tool reads by', () => {
  const tabs = [tab('a'), tab('b')];
  assert.deepEqual(describe(tabs, 'b'), [
    { id: 'a', title: 'a', url: 'https://a.test', active: false },
    { id: 'b', title: 'b', url: 'https://b.test', active: true },
  ]);
});
