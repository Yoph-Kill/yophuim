import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFakeElectron, createCookieJar } from './fakes/electron.mjs';
import { start } from '../src/main/app.js';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yophuim-cookies-'));

async function boot() {
  const dir = temp();
  const fake = createFakeElectron({ userData: dir });
  const result = await start(fake.electron, {
    userData: dir,
    fetch: () => Promise.reject(new Error('offline')),
    smoke: false,
    platform: 'win32',
    arch: 'x64',
    startedAt: performance.now(),
    smokeDelay: 0,
  });
  const invoke = payload => fake.ipcMain.invoke('yoph:action', payload);
  return { ...fake, result, invoke, jar: fake.electron.session.defaultSession.cookies };
}

const cookie = (name, extra = {}) => ({
  name,
  value: 'v-' + name,
  domain: 'example.com',
  path: '/',
  secure: false,
  httpOnly: false,
  session: true,
  ...extra,
});

test('the cookie page reads what the session holds, sorted by site then name', async () => {
  const { invoke, jar } = await boot();
  await jar.set(cookie('zeta', { domain: 'b.test' }));
  await jar.set(cookie('beta'));
  await jar.set(cookie('alpha'));

  const listed = await invoke({ type: 'cookie.list' });
  assert.equal(listed.ok, true);
  assert.deepEqual(listed.cookies.map(item => `${item.domain}/${item.name}`),
    ['b.test/zeta', 'example.com/alpha', 'example.com/beta']);
  assert.deepEqual(listed.cookies[1], {
    name: 'alpha',
    value: 'v-alpha',
    domain: 'example.com',
    path: '/',
    secure: false,
    httpOnly: false,
    session: true,
    sameSite: '',
    expirationDate: 0,
  });
});

test('one cookie can be removed by the url and name it was stored under', async () => {
  const { invoke, jar } = await boot();
  await jar.set(cookie('keep'));
  await jar.set(cookie('drop'));

  const removed = await invoke({ type: 'cookie.remove', url: 'http://example.com/', name: 'drop' });
  assert.equal(removed.ok, true);

  const left = await invoke({ type: 'cookie.list' });
  assert.deepEqual(left.cookies.map(item => item.name), ['keep']);
});

test('a cookie cannot be removed without an http(s) url and a name', async () => {
  const { invoke, jar } = await boot();
  await jar.set(cookie('keep'));

  const noUrl = await invoke({ type: 'cookie.remove', url: '', name: 'keep' });
  assert.equal(noUrl.ok, false);
  assert.match(noUrl.message, /cannot be removed/);

  const badUrl = await invoke({ type: 'cookie.remove', url: 'file:///etc/passwd', name: 'keep' });
  assert.equal(badUrl.ok, false);

  const noName = await invoke({ type: 'cookie.remove', url: 'http://example.com/', name: '' });
  assert.equal(noName.ok, false);

  const left = await invoke({ type: 'cookie.list' });
  assert.equal(left.cookies.length, 1, 'nothing was removed by a refused call');
});

test('removing all clears the jar and says how many went', async () => {
  const { invoke, jar } = await boot();
  await jar.set(cookie('a'));
  await jar.set(cookie('b', { domain: 'other.test', secure: true }));
  await jar.set(cookie('c', { domain: '.third.test', path: '/deep' }));

  const cleared = await invoke({ type: 'cookie.clear' });
  assert.equal(cleared.ok, true);
  assert.equal(cleared.removed, 3);

  const left = await invoke({ type: 'cookie.list' });
  assert.equal(left.cookies.length, 0);
});

test('a session without a cookie jar reports that instead of throwing', async () => {
  const dir = temp();
  const fake = createFakeElectron({ userData: dir });
  delete fake.electron.session.defaultSession.cookies;
  await start(fake.electron, {
    userData: dir,
    fetch: () => Promise.reject(new Error('offline')),
    smoke: false,
    platform: 'win32',
    arch: 'x64',
    startedAt: performance.now(),
    smokeDelay: 0,
  });
  const listed = await fake.ipcMain.invoke('yoph:action', { type: 'cookie.list' });
  assert.equal(listed.ok, false);
  assert.match(listed.message, /cannot read cookies/);
});

test('the fake jar removes only the named cookie on the matching host', async () => {
  const jar = createCookieJar([cookie('same'), cookie('same', { domain: 'other.test' })]);
  await jar.remove('https://example.com/', 'same');
  assert.deepEqual(jar.jar.map(item => item.domain), ['other.test']);
});
