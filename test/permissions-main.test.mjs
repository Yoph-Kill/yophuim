import test from 'node:test';
import assert from 'node:assert/strict';
import { createPermissions } from '../src/main/permissions.js';

function setup() {
  let rows = {};
  let changes = 0;
  const store = createPermissions({
    file: '/tmp/yoph-permissions-test.json',
    load: () => rows,
    save: next => { rows = next; },
    onChange: () => { changes += 1; },
  });
  return { store, rows: () => rows, changes: () => changes };
}

test('a site follows the defaults until it is changed', () => {
  const world = setup();
  assert.equal(world.store.get('https://example.com', 'camera'), 'ask');
  assert.equal(world.store.get('https://suite.yoph-platform.com', 'notifications'), 'allow');
  assert.equal(world.store.get('not a site', 'camera'), 'ask');
});

test('an answer is saved for that site and survives a reload', () => {
  const world = setup();
  const saved = world.store.set('https://example.com', 'camera', 'allow');
  assert.equal(saved.ok, true);
  assert.equal(world.store.get('https://example.com', 'camera'), 'allow');
  assert.equal(world.store.get('https://example.org', 'camera'), 'ask');
  assert.deepEqual(world.rows()['https://example.com'], { camera: 'allow' });

  const again = createPermissions({
    file: '/tmp/yoph-permissions-test.json',
    load: () => world.rows(),
    save: () => {},
  });
  assert.equal(again.get('https://example.com', 'camera'), 'allow');
});

test('a bad site, key or answer is refused without touching the store', () => {
  const world = setup();
  assert.equal(world.store.set('file:///tmp/x', 'camera', 'allow').ok, false);
  assert.equal(world.store.set('https://example.com', 'midi', 'allow').ok, false);
  assert.equal(world.store.set('https://example.com', 'camera', 'yes').ok, false);
  assert.deepEqual(world.rows(), {});
  assert.equal(world.changes(), 0);
});

test('one site carries every permission, and the list adds history', () => {
  const world = setup();
  world.store.set('https://example.com', 'microphone', 'block');
  const one = world.store.site('https://example.com');
  assert.equal(one.ok, true);
  assert.equal(one.permissions.microphone, 'block');
  assert.equal(one.permissions.camera, 'ask');

  const listed = world.store.list(['https://other.example/a/page']);
  assert.equal(listed.ok, true);
  assert.ok(listed.sites.some(site => site.origin === 'https://other.example'));
  assert.ok(listed.sites.some(site => site.origin === 'https://github.com'));
});
