import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createUpdater } from '../src/main/update.js';
import { MANIFEST_URL, RELEASES_URL } from '../src/shared/update.js';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yophuim-update-'));

const release = (version, { assets = true, ...extra } = {}) => ({
  tag_name: `v${version}`,
  body: `What changed in ${version}.`,
  draft: false,
  prerelease: false,
  assets: assets
    ? [
      { name: `Yophuim-Setup-${version}.exe`, browser_download_url: `https://example.test/${version}/Yophuim-Setup-${version}.exe` },
      { name: `Yophuim-${version}-x64.dmg`, browser_download_url: `https://example.test/${version}/Yophuim-${version}-x64.dmg` },
      { name: `Yophuim-${version}-arm64.dmg`, browser_download_url: `https://example.test/${version}/Yophuim-${version}-arm64.dmg` },
    ]
    : [],
  ...extra,
});

const manifest = (version, api = 'https://yoph.yoph-tools.workers.dev/') => ({
  version,
  api,
  notes: `Manifest notes for ${version}.`,
  downloads: {
    win32: `https://example.test/${version}/Yophuim-Setup-${version}.exe`,
    'darwin-x64': `https://example.test/${version}/Yophuim-${version}-x64.dmg`,
    'darwin-arm64': `https://example.test/${version}/Yophuim-${version}-arm64.dmg`,
  },
});

/** A fetch that answers per URL, and remembers what was asked. */
function serve({ releases, manifest: doc, fail = {} }) {
  const asked = [];
  const fetchImpl = async url => {
    asked.push(url);
    const failure = fail[url.includes('/releases') ? 'releases' : 'manifest'];
    if (failure) return { ok: false, status: failure, json: async () => ({}) };
    const body = url.includes('/releases') ? releases : doc;
    return { ok: true, status: 200, json: async () => body };
  };
  return { fetchImpl, asked };
}

const shell = { opened: [], openExternal(url) { this.opened.push(url); return Promise.resolve(); } };

function updater({ dir = temp(), current = '0.3.0', fetchImpl, platform = 'win32', arch = 'x64', now } = {}) {
  return createUpdater({ dir, current, fetchImpl, shell, platform, arch, ...(now ? { now } : {}) });
}

test('a published release is the update, and the manifest still says where the backend is', async () => {
  const { fetchImpl, asked } = serve({ releases: [release('0.3.0'), release('0.4.0')], manifest: manifest('0.3.0') });
  const update = updater({ fetchImpl });

  const result = await update.check({ force: true });
  assert.equal(result.ok, true);
  assert.equal(result.available, true);
  assert.equal(result.version, '0.4.0', 'the release wins over the manifest');
  assert.equal(result.notes, 'What changed in 0.4.0.');
  assert.match(result.url, /Yophuim-Setup-0\.4\.0\.exe$/);
  assert.equal(result.api, 'https://yoph.yoph-tools.workers.dev/', 'the API address still comes from the manifest');
  assert.equal(asked.length, 2, 'both sources are read, once each');

  const opened = await update.open();
  assert.equal(opened.ok, true);
  assert.match(shell.opened.at(-1), /0\.4\.0/);
});

test('the newest release is offered even when the manifest is older', async () => {
  const { fetchImpl } = serve({ releases: [release('0.4.0'), release('0.5.0')], manifest: manifest('0.4.0') });
  const result = await updater({ fetchImpl }).check({ force: true });
  assert.equal(result.version, '0.5.0');
});

test('no release list still means an update, from the manifest', async () => {
  const { fetchImpl } = serve({ releases: null, manifest: manifest('0.4.0'), fail: { releases: 403 } });
  const result = await updater({ fetchImpl }).check({ force: true });
  assert.equal(result.ok, true, 'a rate-limited GitHub is not a broken updater');
  assert.equal(result.version, '0.4.0');
  assert.equal(result.api, 'https://yoph.yoph-tools.workers.dev/');
});

test('a release whose installers are still building is not offered yet', async () => {
  const { fetchImpl } = serve({ releases: [release('0.4.0', { assets: false })], manifest: manifest('0.3.0') });
  const result = await updater({ fetchImpl }).check({ force: true });
  assert.equal(result.available, false, 'the tag is there, the download is not');
  assert.equal(result.version, '0.3.0', 'so the manifest still speaks');
});

test('both sources down is an error with a reason, not a crash', async () => {
  const { fetchImpl } = serve({ releases: null, manifest: null, fail: { releases: 500, manifest: 500 } });
  const result = await updater({ fetchImpl }).check({ force: true });
  assert.equal(result.ok, false);
  assert.match(result.message, /500/);
  assert.equal(result.available, false);
});

test('a check inside the wait is answered from memory, without a request', async () => {
  const { fetchImpl, asked } = serve({ releases: [release('0.4.0')], manifest: manifest('0.4.0') });
  const update = updater({ fetchImpl });
  await update.check({ force: true });
  const count = asked.length;

  const again = await update.check();
  assert.equal(again.cached, true);
  assert.equal(asked.length, count, 'no second request');
  assert.equal(again.version, '0.4.0', 'and it still knows the answer');
});

test('the answer survives a restart, so an offline launch is not blind', async () => {
  const dir = temp();
  const first = serve({ releases: [release('0.4.0')], manifest: manifest('0.4.0') });
  await updater({ dir, fetchImpl: first.fetchImpl }).check({ force: true });

  const offline = async () => { throw new Error('no network'); };
  const restarted = updater({ dir, fetchImpl: offline });
  const state = restarted.state();
  assert.equal(state.version, '0.4.0', 'the release it saw last time is remembered');
  assert.equal(state.available, true);
  assert.equal(state.api, 'https://yoph.yoph-tools.workers.dev/');
  assert.ok(fs.existsSync(path.join(dir, 'update.json')));

  const checked = await restarted.check();
  assert.equal(checked.cached, true, 'and it does not ask again straight away');
});

test('a draft or a pre-release never becomes the update', async () => {
  const { fetchImpl } = serve({
    releases: [release('0.4.0'), release('0.5.0', { draft: true }), release('0.6.0', { prerelease: true })],
    manifest: manifest('0.3.0'),
  });
  const result = await updater({ fetchImpl }).check({ force: true });
  assert.equal(result.version, '0.4.0');
});

test('the two addresses are the published ones', () => {
  assert.equal(RELEASES_URL, 'https://api.github.com/repos/Yoph-Kill/yophuim/releases?per_page=20');
  assert.equal(MANIFEST_URL, 'https://yoph-kill.github.io/yophuim/desktop/latest.json');
});
