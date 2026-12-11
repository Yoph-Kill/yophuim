import test from 'node:test';
import assert from 'node:assert/strict';
import { compare, parseVersion, platformKey, downloadFor, decision, dueForCheck } from '../src/shared/update.js';

const manifest = {
  version: '0.2.0',
  api: 'https://yoph.yoph-tools.workers.dev/',
  notes: 'Faster start.',
  downloads: {
    win32: 'https://example.test/Yophuim-Setup-0.2.0.exe',
    'darwin-x64': 'https://example.test/Yophuim-0.2.0-x64.dmg',
    'darwin-arm64': 'https://example.test/Yophuim-0.2.0-arm64.dmg',
  },
};

test('versions are compared by number, not by text', () => {
  assert.equal(compare('1.2.0', '1.10.0'), -1);
  assert.equal(compare('0.2.0', '0.2.0'), 0);
  assert.equal(compare('v2.0.1', '2.0.0'), 1);
  assert.equal(compare('2.0.0', '2.0.0-beta.1'), 1);
  assert.equal(compare('2.0.0-beta.1', '2.0.0-beta.2'), -1);
  assert.equal(compare('nonsense', '1.0.0'), 0);
});

test('a version is read, or refused', () => {
  assert.deepEqual(parseVersion('v1.2.3'), { major: 1, minor: 2, patch: 3, pre: '' });
  assert.equal(parseVersion('1.2'), null);
});

test('the right download is picked per platform and chip', () => {
  assert.equal(platformKey('darwin', 'arm64'), 'darwin-arm64');
  assert.equal(platformKey('darwin', 'x64'), 'darwin-x64');
  assert.equal(platformKey('win32', 'x64'), 'win32');
  assert.equal(platformKey('linux', 'x64'), '');
  assert.equal(downloadFor(manifest, 'darwin', 'arm64'), manifest.downloads['darwin-arm64']);
  assert.equal(downloadFor(manifest, 'linux', 'x64'), '');
  assert.equal(downloadFor({ downloads: { win32: 'http://insecure.test/x.exe' } }, 'win32', 'x64'), '');
});

test('an update is offered only when the manifest is newer', () => {
  const newer = decision({ current: '0.1.0', manifest, platform: 'win32', arch: 'x64' });
  assert.equal(newer.available, true);
  assert.equal(newer.version, '0.2.0');
  assert.equal(newer.url, manifest.downloads.win32);
  assert.equal(newer.notes, 'Faster start.');

  assert.equal(decision({ current: '0.2.0', manifest, platform: 'win32', arch: 'x64' }).available, false);
  assert.equal(decision({ current: '0.3.0', manifest, platform: 'win32', arch: 'x64' }).available, false);
  assert.equal(decision({ current: '0.1.0', manifest: null, platform: 'win32', arch: 'x64' }).available, false);
});

test('only an https api address is adopted', () => {
  assert.equal(decision({ current: '0.1.0', manifest, platform: 'win32', arch: 'x64' }).api, manifest.api);
  const bad = decision({ current: '0.1.0', manifest: { ...manifest, api: 'http://plain.test/' }, platform: 'win32', arch: 'x64' });
  assert.equal(bad.api, '');
});

test('a check is due again after the wait', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  assert.equal(dueForCheck('', now), true);
  assert.equal(dueForCheck('2026-12-10T10:00:00Z', now, 6), false);
  assert.equal(dueForCheck('2026-12-10T04:00:00Z', now, 6), true);
});
