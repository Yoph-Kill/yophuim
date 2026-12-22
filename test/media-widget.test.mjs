import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFakeElectron } from './fakes/electron.mjs';
import { start } from '../src/main/app.js';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yophuim-media-'));

/** The app with a system player that reports `track`, so the widget has
    something to draw without a page playing anything. */
async function boot(track, coverArt) {
  const dir = temp();
  const fake = createFakeElectron({ userData: dir });
  const result = await start(fake.electron, {
    userData: dir,
    fetch: async () => { throw new Error('offline'); },
    systemMedia: { info: async () => track, control: async () => ({ ok: true }) },
    coverArt,
    platform: 'win32',
    arch: 'x64',
    startedAt: performance.now(),
    smokeDelay: 0,
  });
  const data = () => fake.ipcMain.invoke('yoph:action', { type: 'page.data' });
  return { result, data };
}

const TRACK = { title: 'One More Time', artist: 'Daft Punk', album: 'Discovery', paused: false, source: 'system' };

test('the widget shows the cover it already knows', async () => {
  const { data } = await boot(TRACK, { known: () => 'https://art/300x300bb.jpg', fill: async () => '' });
  const page = await data();
  assert.equal(page.widgets.audio.title, 'One More Time');
  assert.equal(page.widgets.audio.art, 'https://art/300x300bb.jpg');
});

test('a cover that has to be looked up arrives on a later poll, not this one', async () => {
  let lookups = 0;
  const { data } = await boot(TRACK, {
    known: () => '',
    fill: async () => { lookups += 1; return 'https://art/300x300bb.jpg'; },
  });
  const first = await data();
  assert.equal(first.widgets.audio.art, undefined, 'the page is not made to wait for a search');
  assert.equal(lookups, 1, 'and the search is started');
});

test('a track that came with its own picture is left alone', async () => {
  let lookups = 0;
  const { data } = await boot(
    { ...TRACK, art: 'data:image/png;base64,AA==' },
    { known: () => '', fill: async () => { lookups += 1; return 'https://art/x.jpg'; } },
  );
  const page = await data();
  assert.equal(page.widgets.audio.art, 'data:image/png;base64,AA==');
  assert.equal(lookups, 0, 'no search for a cover that is already there');
});

test('nothing playing is still nothing playing', async () => {
  const { data } = await boot(null, { known: () => 'https://art/x.jpg', fill: async () => '' });
  const page = await data();
  assert.equal(page.widgets.audio, null);
});
