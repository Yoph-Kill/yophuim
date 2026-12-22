import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PERMISSIONS, PERMISSION_KEYS, permissionValue, defaultPermission, sitePermissions,
  permissionSites, permissionKeysFor, permissionSummary,
} from '../src/shared/permissions.js';

test('every managed permission has a key and a label', () => {
  assert.equal(PERMISSIONS.length, 6);
  assert.deepEqual(PERMISSION_KEYS, ['camera', 'microphone', 'geolocation', 'notifications', 'clipboard', 'fullscreen']);
  for (const row of PERMISSIONS) {
    assert.ok(row.key);
    assert.ok(row.label);
  }
});

test('an unknown answer is not accepted, and a missing one asks', () => {
  assert.equal(permissionValue('allow'), 'allow');
  assert.equal(permissionValue('block'), 'block');
  assert.equal(permissionValue('ask'), 'ask');
  assert.equal(permissionValue('yes'), 'ask');
  assert.equal(permissionValue('', 'allow'), 'allow');
});

test('the default sites have reasonable answers, and an unknown site asks', () => {
  assert.equal(defaultPermission('https://suite.yoph-platform.com', 'notifications'), 'allow');
  assert.equal(defaultPermission('https://suite.yoph-platform.com', 'geolocation'), 'block');
  assert.equal(defaultPermission('https://github.com', 'camera'), 'block');
  assert.equal(defaultPermission('https://example.com', 'camera'), 'ask');
  assert.equal(defaultPermission('https://example.com', 'fullscreen'), 'allow');
  assert.equal(defaultPermission('not a site', 'camera'), 'ask');
});

test('a saved answer wins over the default for that site only', () => {
  const one = sitePermissions('https://example.com', { camera: 'allow', geolocation: 'block' });
  assert.equal(one.origin, 'https://example.com');
  assert.equal(one.label, 'example.com');
  assert.equal(one.permissions.camera, 'allow');
  assert.equal(one.permissions.geolocation, 'block');
  assert.equal(one.permissions.microphone, 'ask');
  assert.equal(sitePermissions('file:///tmp/x'), null);
});

test('the site list includes defaults, saved sites and history, without duplicates', () => {
  const sites = permissionSites(
    { 'https://www.example.com/': { camera: 'allow' } },
    ['https://example.com/a/page', 'https://suite.yoph-platform.com/'],
  );
  const byOrigin = Object.fromEntries(sites.map(site => [site.origin, site]));
  assert.equal(byOrigin['https://www.example.com'].permissions.camera, 'allow');
  assert.ok(byOrigin['https://example.com'], 'history adds the origin');
  assert.ok(byOrigin['https://github.com'], 'a default site is always listed');
  assert.equal(sites.filter(site => site.origin === 'https://example.com').length, 1);
  assert.deepEqual(
    sites.map(site => site.origin).slice().sort(),
    [...new Set(sites.map(site => site.origin))].sort(),
    'one card per site',
  );
});

test('Electron permission names map to the rows people manage', () => {
  assert.deepEqual(permissionKeysFor('geolocation'), ['geolocation']);
  assert.deepEqual(permissionKeysFor('notifications'), ['notifications']);
  assert.deepEqual(permissionKeysFor('clipboard-read'), ['clipboard']);
  assert.deepEqual(permissionKeysFor('fullscreen'), ['fullscreen']);
  assert.deepEqual(permissionKeysFor('media', { mediaTypes: ['audio'] }), ['microphone']);
  assert.deepEqual(permissionKeysFor('media', { mediaTypes: ['video'] }), ['camera']);
  assert.deepEqual(permissionKeysFor('media', { mediaTypes: ['audio', 'video'] }), ['camera', 'microphone']);
  assert.deepEqual(permissionKeysFor('media'), ['camera', 'microphone']);
  assert.deepEqual(permissionKeysFor('midi'), []);
});

test('a prompt lists the permissions in a sentence', () => {
  assert.equal(permissionSummary(['camera']), 'Camera');
  assert.equal(permissionSummary(['camera', 'microphone']), 'Camera and Microphone');
  assert.equal(permissionSummary(['camera', 'microphone', 'geolocation']), 'Camera, Microphone and Location');
  assert.equal(permissionSummary([]), '');
});
