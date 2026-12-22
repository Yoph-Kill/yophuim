import test from 'node:test';
import assert from 'node:assert/strict';
import { coverTerm, pickArtwork, createCoverArt } from '../src/main/coverart.js';

const row = (extra = {}) => ({
  artistName: 'Daft Punk',
  collectionName: 'Discovery',
  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/x/100x100bb.jpg',
  ...extra,
});

test('a search needs an artist and something to name the record', () => {
  assert.equal(coverTerm({ artist: 'Daft Punk', album: 'Discovery' }), 'Daft Punk Discovery');
  assert.equal(coverTerm({ artist: 'Daft Punk', title: 'Aerodynamic' }), 'Daft Punk Aerodynamic', 'the title stands in when there is no album');
  assert.equal(coverTerm({ album: 'Discovery' }), '', 'no artist, no search');
  assert.equal(coverTerm({ artist: 'Daft Punk' }), '');
  assert.equal(coverTerm(), '');
});

test('the artwork is the one for this artist, at 300px', () => {
  assert.equal(
    pickArtwork({ results: [row()] }, { artist: 'Daft Punk', album: 'Discovery' }),
    'https://is1-ssl.mzstatic.com/image/thumb/x/300x300bb.jpg',
  );
});

test('a result by someone else is not this track’s cover', () => {
  const other = row({ artistName: 'Some Covers Band' });
  assert.equal(pickArtwork({ results: [other] }, { artist: 'Daft Punk' }), '');
  assert.equal(
    pickArtwork({ results: [other, row()] }, { artist: 'Daft Punk' }),
    'https://is1-ssl.mzstatic.com/image/thumb/x/300x300bb.jpg',
    'the matching row further down still counts',
  );
});

test('a result from another album is refused when one was named', () => {
  assert.equal(
    pickArtwork({ results: [row({ collectionName: 'Homework' })] }, { artist: 'Daft Punk', album: 'Discovery' }),
    '',
  );
  assert.equal(pickArtwork({ results: [row()] }, { artist: 'Daft Punk' }), 'https://is1-ssl.mzstatic.com/image/thumb/x/300x300bb.jpg', 'an unnamed album accepts any');
});

test('nonsense answers are answered with nothing, not an exception', () => {
  assert.equal(pickArtwork(null, { artist: 'Daft Punk' }), '');
  assert.equal(pickArtwork({ results: 'no' }, { artist: 'Daft Punk' }), '');
  assert.equal(pickArtwork({ results: [row({ artworkUrl100: 'http://plain.example/x.jpg' })] }, { artist: 'Daft Punk' }), '', 'only https is drawn');
});

test('a found cover is kept, so the four-second poll asks once', async () => {
  let asked = 0;
  const art = createCoverArt({
    fetch: async () => {
      asked += 1;
      return { ok: true, json: async () => ({ results: [row()] }) };
    },
  });
  const info = { artist: 'Daft Punk', album: 'Discovery', title: 'One More Time' };
  assert.equal(art.known(info), '', 'nothing known before the first answer');
  assert.equal(await art.fill(info), 'https://is1-ssl.mzstatic.com/image/thumb/x/300x300bb.jpg');
  assert.equal(art.known(info), 'https://is1-ssl.mzstatic.com/image/thumb/x/300x300bb.jpg');
  await art.fill(info);
  assert.equal(asked, 1, 'the second poll reads the cache');
});

test('two polls in flight do not become two searches', async () => {
  let asked = 0;
  let release;
  const art = createCoverArt({
    fetch: () => {
      asked += 1;
      return new Promise(resolve => { release = () => resolve({ ok: true, json: async () => ({ results: [row()] }) }); });
    },
  });
  const info = { artist: 'Daft Punk', album: 'Discovery' };
  const first = art.fill(info);
  const second = art.fill(info);
  release();
  await Promise.all([first, second]);
  assert.equal(asked, 1);
});

test('an offline machine is not asked again on every poll', async () => {
  let asked = 0;
  let clock = 1_000_000;
  const art = createCoverArt({
    fetch: async () => { asked += 1; throw new Error('offline'); },
    now: () => clock,
  });
  const info = { artist: 'Daft Punk', album: 'Discovery' };
  assert.equal(await art.fill(info), '');
  clock += 60_000;
  assert.equal(await art.fill(info), '');
  assert.equal(asked, 1, 'the miss is remembered for a while');
  clock += 11 * 60 * 1000;
  await art.fill(info);
  assert.equal(asked, 2, 'and tried again after the short wait');
});

test('a track with no artist or album costs no search at all', async () => {
  let asked = 0;
  const art = createCoverArt({ fetch: async () => { asked += 1; return { ok: true, json: async () => ({}) }; } });
  assert.equal(art.known({ title: 'Something' }), '');
  assert.equal(await art.fill({ title: 'Something' }), '');
  assert.equal(asked, 0);
});
