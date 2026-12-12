import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { compare, decision, downloadFor } from '../src/shared/update.js';

const root = path.resolve(import.meta.dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'desktop', 'latest.json'), 'utf8'));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

test('the fallback manifest never claims to be newer than the app', () => {
  /* Releases drive updates now, so this file may lag behind a release. It must
     not run ahead: an install would be sent to a version that does not exist. */
  assert.ok(compare(manifest.version, pkg.version) <= 0, 'desktop/latest.json is ahead of package.json');
  assert.ok(manifest.notes && manifest.notes.length > 10, 'the notes are read by people');
  assert.match(manifest.api, /^https:\/\//);
});

test('every platform the app ships to has a download', () => {
  for (const [platform, arch] of [['win32', 'x64'], ['win32', 'arm64'], ['darwin', 'x64'], ['darwin', 'arm64']]) {
    const url = downloadFor(manifest, platform, arch);
    assert.match(url, /^https:\/\//, `${platform}/${arch} has no download`);
  }
});

test('a build older than the manifest is offered the update', () => {
  const older = '0.0.1';
  const result = decision({ current: older, manifest, platform: 'win32', arch: 'x64' });
  assert.equal(result.available, true);
  assert.equal(result.version, manifest.version);
  assert.equal(decision({ current: manifest.version, manifest, platform: 'win32', arch: 'x64' }).available, false);
});
