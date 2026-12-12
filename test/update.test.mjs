import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assetFor, compare, decision, decisionFromRelease, downloadFor, dueForCheck,
  newestRelease, parseVersion, platformKey,
} from '../src/shared/update.js';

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

/* ------------------------------------------------------------- releases */

const release = (version, extra = {}) => ({
  tag_name: `v${version}`,
  name: `Yophuim ${version}`,
  body: `What changed in ${version}.`,
  draft: false,
  prerelease: false,
  assets: [
    { name: `Yophuim-Setup-${version}.exe`, browser_download_url: `https://example.test/${version}/Yophuim-Setup-${version}.exe` },
    { name: `Yophuim-Setup-${version}.exe.blockmap`, browser_download_url: `https://example.test/${version}/x.blockmap` },
    { name: `Yophuim-${version}-x64.dmg`, browser_download_url: `https://example.test/${version}/Yophuim-${version}-x64.dmg` },
    { name: `Yophuim-${version}-arm64.dmg`, browser_download_url: `https://example.test/${version}/Yophuim-${version}-arm64.dmg` },
  ],
  ...extra,
});

test('the newest release wins by version, and drafts and pre-releases are not releases', () => {
  const list = [
    release('0.2.0'),
    release('0.10.0'),
    release('0.9.0'),
    release('0.11.0', { draft: true }),
    release('0.12.0', { prerelease: true }),
    { tag_name: 'nightly' },
  ];
  assert.equal(newestRelease(list).version, '0.10.0');
  assert.equal(newestRelease([]), null);
  assert.equal(newestRelease(null), null);
});

test('the installer is picked from the names the release workflow writes', () => {
  const entry = { version: '0.4.0', release: release('0.4.0') };
  assert.equal(assetFor(entry.release, 'win32', 'x64', '0.4.0'), 'https://example.test/0.4.0/Yophuim-Setup-0.4.0.exe');
  assert.equal(assetFor(entry.release, 'darwin', 'arm64', '0.4.0'), 'https://example.test/0.4.0/Yophuim-0.4.0-arm64.dmg');
  assert.equal(assetFor(entry.release, 'darwin', 'x64', '0.4.0'), 'https://example.test/0.4.0/Yophuim-0.4.0-x64.dmg');
  assert.equal(assetFor(entry.release, 'linux', 'x64', '0.4.0'), '', 'no installer, no guess');

  /* A build still running: the tag is there, the file is not. */
  const building = { tag_name: 'v0.5.0', body: 'soon', assets: [] };
  assert.equal(assetFor(building, 'win32', 'x64', '0.5.0'), '');
});

test('a release becomes the update, notes and all', () => {
  const entry = newestRelease([release('0.3.0'), release('0.4.0')]);
  const found = decisionFromRelease({ current: '0.3.0', entry, platform: 'win32', arch: 'x64' });
  assert.equal(found.available, true);
  assert.equal(found.version, '0.4.0');
  assert.equal(found.notes, 'What changed in 0.4.0.');
  assert.match(found.url, /Yophuim-Setup-0\.4\.0\.exe$/);
  assert.equal(found.api, '', 'the release does not carry the backend address');

  assert.equal(decisionFromRelease({ current: '0.4.0', entry, platform: 'win32', arch: 'x64' }).available, false);
  assert.equal(decisionFromRelease({ current: '0.3.0', entry: null, platform: 'win32', arch: 'x64' }).available, false);
});
