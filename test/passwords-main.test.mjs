import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPasswords } from '../src/main/passwords.js';

function fakeAccount() {
  let vault = null;
  let rows = [];
  let next = 1;
  const calls = [];
  return {
    calls,
    get vault() { return vault; },
    get rows() { return rows; },
    async call(action, body = {}) {
      calls.push({ action, body });
      if (action === 'passwords.get') return { ok: true, json: { vault } };
      if (action === 'passwords.saveVault') {
        if (vault && body.replace !== true) {
          return { ok: false, json: { error: { code: 409, message: 'A password vault already exists for this account.' } } };
        }
        vault = { salt: body.salt, iterations: body.iterations, iv: body.iv, wrappedKey: body.wrappedKey };
        return { ok: true, json: { ok: true } };
      }
      if (action === 'passwords.list') {
        return { ok: true, json: { entries: rows.map(row => ({ ...row })) } };
      }
      if (action === 'passwords.save') {
        if (!vault) return { ok: false, json: { error: { code: 409, message: 'Unlock your password vault first.' } } };
        const found = rows.find(row => row.origin === body.origin);
        if (found) {
          found.iv = body.iv;
          found.cipher = body.cipher;
          found.updatedAt = new Date().toISOString();
          return { ok: true, json: { entry: { id: found.id, origin: found.origin } } };
        }
        const id = 'pw_' + (next++);
        rows.push({ id, origin: body.origin, iv: body.iv, cipher: body.cipher, updatedAt: new Date().toISOString() });
        return { ok: true, json: { entry: { id, origin: body.origin } } };
      }
      if (action === 'passwords.remove') {
        const before = rows.length;
        rows = rows.filter(row => row.id !== body.id);
        if (rows.length === before) return { ok: false, json: { error: { code: 404, message: 'That saved password is gone.' } } };
        return { ok: true, json: { ok: true } };
      }
      if (action === 'passwords.reset') {
        vault = null;
        rows = [];
        return { ok: true, json: { ok: true } };
      }
      return { ok: false, json: { error: { code: 404, message: 'No such action.' } } };
    },
  };
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoph-passwords-'));
  const account = fakeAccount();
  const prompts = [];
  const changes = [];
  const make = () => createPasswords({
    account,
    file: path.join(dir, 'vault.json'),
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: text => Buffer.from('sealed:' + text, 'utf8'),
      decryptString: buffer => buffer.toString('utf8').replace(/^sealed:/, ''),
    },
    onPrompt: prompt => prompts.push(prompt),
    onChange: state => changes.push(state),
    now: () => '2026-12-14T00:00:00.000Z',
  });
  return { dir, account, prompts, changes, make, passwords: make() };
}

test('a vault is created once, unlocked with the account password, and locks again', async () => {
  const world = setup();
  const passwords = world.passwords;
  passwords.setSession(true, 'ada');

  assert.equal(passwords.status().signedIn, true);
  assert.equal(passwords.status().unlocked, false);
  assert.equal(passwords.status().hasVault, false);

  const created = await passwords.unlock('correct horse battery staple');
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.equal(passwords.status().unlocked, true);
  assert.equal(passwords.status().hasVault, true);
  assert.equal(world.account.vault.iterations, 600000);

  const locked = passwords.lock();
  assert.equal(locked.ok, true);
  assert.equal(passwords.status().unlocked, false);
  assert.equal(passwords.lookup('https://example.com'), null);

  const wrong = await passwords.unlock('not the password');
  assert.equal(wrong.ok, false);
  assert.match(wrong.message, /did not unlock/);

  const again = await passwords.unlock('correct horse battery staple');
  assert.equal(again.ok, true);
});

test('a saved password is encrypted, found by origin, and never listed in the clear', async () => {
  const world = setup();
  const passwords = world.passwords;
  passwords.setSession(true, 'ada');
  await passwords.unlock('correct horse battery staple');

  const saved = await passwords.save({
    origin: 'https://example.com/login?next=/home', username: 'ada@example.com', password: 'hunter2',
  });
  assert.equal(saved.ok, false, 'a path is refused, not silently stripped');

  const good = await passwords.save({
    origin: 'https://example.com', username: 'ada@example.com', password: 'hunter2',
  });
  assert.equal(good.ok, true, JSON.stringify(good));
  assert.equal(world.account.rows[0].cipher.includes('hunter2'), false, 'the row is ciphertext');
  assert.equal(world.account.rows[0].cipher.includes('ada@example.com'), false, 'and holds no username');

  const bare = await passwords.save({ origin: 'example.org', username: 'ada', password: 'barepass' });
  assert.equal(bare.ok, true, 'a typed host gets https://');
  assert.deepEqual(passwords.lookup('https://example.org'), { username: 'ada', password: 'barepass' });

  const listed = passwords.list();
  assert.equal(listed.length, 2);
  assert.equal(listed.some(entry => entry.username === 'ada@example.com'), true);
  assert.equal(listed.some(entry => entry.username === 'ada'), true);
  assert.equal(listed.some(entry => 'password' in entry), false, 'the list carries no plaintext');

  assert.deepEqual(passwords.lookup('https://example.com'), {
    username: 'ada@example.com', password: 'hunter2',
  });
  assert.equal(passwords.lookup('https://other.example'), null);
  const hunter = listed.find(entry => entry.username === 'ada@example.com');
  assert.deepEqual(passwords.reveal(hunter.id), { ok: true, password: 'hunter2' });

  const empty = await passwords.save({ origin: 'https://example.com', username: 'ada', password: '' });
  assert.equal(empty.ok, false);
  assert.match(empty.message, /empty/);

  const removed = await passwords.remove(hunter.id);
  assert.equal(removed.ok, true);
  assert.equal(passwords.list().length, 1);
  const other = await passwords.remove(listed.find(entry => entry.username === 'ada').id);
  assert.equal(other.ok, true);
  assert.equal(passwords.list().length, 0);
  assert.equal(passwords.lookup('https://example.com'), null);
});

test('a submitted login is offered after the page moves on, and only saved on yes', async () => {
  const world = setup();
  const passwords = world.passwords;
  passwords.setSession(true, 'ada');
  await passwords.unlock('correct horse battery staple');

  const first = passwords.capture({
    tabId: 'tab-1', origin: 'https://example.com', username: 'ada@example.com', password: 'hunter2',
  });
  assert.equal(first.ok, true);
  assert.equal(first.mode, 'save');

  passwords.navigate('tab-1');
  assert.equal(world.prompts.length, 1, 'the prompt appears when the page moves on');
  assert.equal(world.prompts[0].mode, 'save');
  assert.equal(world.prompts[0].origin, 'https://example.com');
  assert.equal(world.prompts[0].password, 'hunter2');

  const saved = await passwords.confirm('save', { username: 'ada@example.com', password: 'hunter2' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(passwords.list().length, 1);

  /* The same login says nothing. A changed password is an update. */
  const same = passwords.capture({
    tabId: 'tab-1', origin: 'https://example.com', username: 'ada@example.com', password: 'hunter2',
  });
  assert.equal(same.ok, false);
  assert.equal(same.unchanged, true);

  const changed = passwords.capture({
    tabId: 'tab-2', origin: 'https://example.com', username: 'ada@example.com', password: 'newpass',
  });
  assert.equal(changed.ok, true);
  assert.equal(changed.mode, 'update');
  passwords.navigate('tab-2');
  assert.equal(world.prompts.length, 2);
  assert.equal(world.prompts[1].mode, 'update');

  const cancelled = await passwords.confirm('cancel');
  assert.equal(cancelled.saved, false);
  assert.deepEqual(passwords.lookup('https://example.com'), {
    username: 'ada@example.com', password: 'hunter2',
  }, 'cancel keeps the old password');

  passwords.capture({
    tabId: 'tab-2', origin: 'https://example.com', username: 'ada@example.com', password: 'newpass',
  });
  const updated = await passwords.confirm('save', { username: 'ada@example.com', password: 'newpass' });
  assert.equal(updated.ok, true, JSON.stringify(updated));
  assert.deepEqual(passwords.lookup('https://example.com'), {
    username: 'ada@example.com', password: 'newpass',
  });
  assert.equal(passwords.list().length, 1, 'an update keeps one row');
});

test('a sealed key makes a restart quiet, and a lock or sign out clears it', async () => {
  const world = setup();
  const first = world.passwords;
  first.setSession(true, 'ada');
  await first.unlock('correct horse battery staple');
  await first.save({ origin: 'https://example.com', username: 'ada', password: 'hunter2' });

  const second = world.make();
  second.setSession(true, 'ada');
  const restored = await second.restore();
  assert.equal(restored.ok, true, 'the sealed key is enough on this machine');
  assert.equal(second.list().length, 1);
  assert.deepEqual(second.lookup('https://example.com'), { username: 'ada', password: 'hunter2' });

  second.lock();
  const third = world.make();
  third.setSession(true, 'ada');
  assert.equal((await third.restore()).ok, false, 'a lock removes the sealed key');
  assert.equal(third.status().unlocked, false);

  /* A different account must not inherit the first account's key. */
  const fourth = world.make();
  fourth.setSession(true, 'grace');
  assert.equal((await fourth.restore()).ok, false);
});

test('incognito turns the vault off and back on without losing the key', async () => {
  const world = setup();
  const passwords = world.passwords;
  passwords.setSession(true, 'ada');
  await passwords.unlock('correct horse battery staple');
  await passwords.save({ origin: 'https://example.com', username: 'ada', password: 'hunter2' });

  await passwords.setEnabled(false);
  assert.equal(passwords.status().enabled, false);
  assert.equal(passwords.lookup('https://example.com'), null);
  assert.equal(passwords.capture({ tabId: 't', origin: 'https://example.com', username: 'ada', password: 'x' }).ok, false);

  await passwords.setEnabled(true);
  assert.equal(passwords.status().unlocked, true);
  assert.deepEqual(passwords.lookup('https://example.com'), { username: 'ada', password: 'hunter2' });
});

test('resetting a forgotten vault deletes the old entries and starts a new key', async () => {
  const world = setup();
  const passwords = world.passwords;
  passwords.setSession(true, 'ada');
  await passwords.unlock('old password');
  await passwords.save({ origin: 'https://example.com', username: 'ada', password: 'hunter2' });
  assert.equal(passwords.list().length, 1);

  const reset = await passwords.resetVault('new password');
  assert.equal(reset.ok, true, JSON.stringify(reset));
  assert.deepEqual(
    world.account.calls.find(call => call.action === 'passwords.reset').body,
    { password: 'new password' },
    'the account password goes with the reset',
  );
  assert.equal(passwords.list().length, 0, 'the old entries are gone');
  assert.equal(world.account.rows.length, 0);
  assert.equal(passwords.status().unlocked, true);

  const saved = await passwords.save({ origin: 'https://example.org', username: 'ada', password: 'newpass' });
  assert.equal(saved.ok, true);
  assert.deepEqual(passwords.lookup('https://example.org'), { username: 'ada', password: 'newpass' });
});

test('a vault reset on another device locks this machine instead of using a stale key', async () => {
  const world = setup();
  const first = world.passwords;
  first.setSession(true, 'ada');
  await first.unlock('correct horse battery staple');
  await first.save({ origin: 'https://example.com', username: 'ada', password: 'hunter2' });

  const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoph-passwords-other-'));
  const other = createPasswords({
    account: world.account,
    file: path.join(otherDir, 'vault.json'),
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: text => Buffer.from('sealed:' + text, 'utf8'),
      decryptString: buffer => buffer.toString('utf8').replace(/^sealed:/, ''),
    },
  });
  other.setSession(true, 'ada');
  const opened = await other.unlock('correct horse battery staple');
  assert.equal(opened.ok, true);
  const reset = await other.resetVault('correct horse battery staple');
  assert.equal(reset.ok, true, JSON.stringify(reset));

  const third = world.make();
  third.setSession(true, 'ada');
  const restored = await third.restore();
  assert.equal(restored.ok, false, 'the sealed key belongs to the old vault');
  assert.equal(third.status().unlocked, false);
  assert.equal(third.status().hasVault, true, 'the fresh vault is known but locked');

  const again = await third.unlock('correct horse battery staple');
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(third.list().length, 0, 'the reset really removed the old entry');
});

test('without an OS keyring the vault key is not written beside the vault', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoph-passwords-nokeyring-'));
  const account = fakeAccount();
  const file = path.join(dir, 'vault.json');
  const safeStorage = { isEncryptionAvailable: () => false };
  const first = createPasswords({ account, file, safeStorage });
  first.setSession(true, 'ada');
  const unlocked = await first.unlock('correct horse battery staple');
  assert.equal(unlocked.ok, true, JSON.stringify(unlocked));
  assert.equal(fs.existsSync(file), false, 'no sealed key without a keyring');
  assert.equal(fs.existsSync(file + '.key'), false, 'no fallback key either');

  const second = createPasswords({ account, file, safeStorage });
  second.setSession(true, 'ada');
  const restored = await second.restore();
  assert.equal(restored.ok, false, 'a restart asks for the account password');
  assert.equal(second.status().unlocked, false);
});
