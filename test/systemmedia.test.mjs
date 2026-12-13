import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePlayerctl, parseAppleScript, createSystemMedia } from '../src/main/systemmedia.js';

test('playerctl output becomes widget data', () => {
  assert.deepEqual(
    parsePlayerctl('Playing\tSong\tArtist\tAlbum\thttps://art/cover.png\n'),
    { title: 'Song', artist: 'Artist', album: 'Album', art: 'https://art/cover.png', paused: false, source: 'system' },
  );
  assert.equal(parsePlayerctl('Paused\tSong\t\t\t\n').paused, true);
  assert.equal(parsePlayerctl(''), null);
});

test('AppleScript output becomes widget data', () => {
  const row = parseAppleScript('Spotify\tplaying\tSong\tArtist\tAlbum\thttps://art/cover.png\n');
  assert.equal(row.title, 'Song');
  assert.equal(row.artist, 'Artist');
  assert.equal(row.paused, false);
  assert.equal(parseAppleScript(''), null);
});

test('Linux media is read and controlled through playerctl', async () => {
  const calls = [];
  const execute = async (file, args) => {
    calls.push([file, args]);
    if (args[0] === 'metadata') return { stdout: 'Playing\tSong\tArtist\tAlbum\t\n' };
    return { stdout: '' };
  };
  const media = createSystemMedia({ platform: 'linux', execute });
  const info = await media.info();
  assert.equal(info.title, 'Song');
  assert.equal(info.paused, false);
  assert.deepEqual(await media.control('next'), { ok: true });
  assert.deepEqual(calls.at(-1), ['playerctl', ['next']]);
});

test('Windows media JSON becomes widget data', async () => {
  const execute = async () => ({
    stdout: JSON.stringify({ title: 'Song', artist: 'Artist', album: 'Album', art: 'data:image/png;base64,AA==', paused: false, app: 'Spotify.exe' }),
  });
  const media = createSystemMedia({ platform: 'win32', execute });
  const info = await media.info();
  assert.equal(info.title, 'Song');
  assert.equal(info.art, 'data:image/png;base64,AA==');
  assert.equal(info.paused, false);
});

test('the Windows now-playing script runs without a PowerShell error', { skip: process.platform !== 'win32' }, async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { WINDOWS_MEDIA_SCRIPT, windowsMediaArgs } = await import('../src/main/systemmedia.js');
  const { stdout } = await promisify(execFile)('powershell.exe', windowsMediaArgs(WINDOWS_MEDIA_SCRIPT), { timeout: 10000, windowsHide: true });
  const out = stdout.replace(/^\uFEFF/, '').trim();
  assert.ok(!out || out === 'null' || JSON.parse(out));
});
