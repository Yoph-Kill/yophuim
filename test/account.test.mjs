import test from 'node:test';
import assert from 'node:assert/strict';
import {
  usernameProblem, passwordProblem, userFrom, describe, codeOf, isExpired, initial, avatarLetter, avatarFileId,
} from '../src/shared/account.js';
import { createAccount } from '../src/main/account.js';
import { createFakeApi } from './fakes/api.mjs';

test('usernames are checked before a round trip', () => {
  assert.match(usernameProblem('ab'), /at least 3/);
  assert.match(usernameProblem('has space'), /letters, numbers/);
  assert.match(usernameProblem('a'.repeat(33)), /32/);
  assert.equal(usernameProblem('ada.lovelace'), '');
});

test('passwords have a floor', () => {
  assert.match(passwordProblem('short'), /8/);
  assert.equal(passwordProblem('long enough'), '');
});

test('a user is read from either spelling', () => {
  assert.deepEqual(userFrom({ user: { id: 7, username: 'ada', display_name: 'Ada' } }), {
    id: '7', username: 'ada', displayName: 'Ada', avatarEmoji: '', avatarColor: '', avatarImage: '',
  });
  assert.equal(userFrom({}), null);
});

test('the picture the account already has reaches the chip', () => {
  const user = userFrom({
    user: {
      id: 'u1', username: 'ada', displayName: 'Ada',
      avatar: { color: '#dd7e6b', emoji: '🦊', image: 'data:image/webp;base64,AAA' },
    },
  });
  assert.equal(user.avatarEmoji, '🦊');
  assert.equal(user.avatarColor, '#dd7e6b');
  assert.equal(user.avatarImage, 'data:image/webp;base64,AAA');
});

test('a profile picture stored as a file is read for the menu', async () => {
  const api = createFakeApi({
    user: {
      id: 'u1', username: 'ada', displayName: 'Ada',
      avatar: { color: '#dd7e6b', emoji: '🦊', image: 'file:f_avatar' },
    },
  });
  api.files.push({ id: 'f_avatar', content: 'data:image/webp;base64,AAA' });
  const account = createAccount({ fetchImpl: api.fetch, store: null });
  const result = await account.signIn('ada', 'password');

  assert.equal(result.ok, true);
  assert.equal(account.state().user.avatarImage, 'file:f_avatar', 'the account keeps the reference');
  assert.equal(account.state().user.avatarPicture, 'data:image/webp;base64,AAA', 'the menu gets pixels');
});

test('a file reference is not mistaken for an address', () => {
  assert.equal(avatarFileId('file:f_abc123'), 'f_abc123');
  assert.equal(avatarFileId('file:not-a-file'), '');
  assert.equal(avatarFileId('data:image/webp;base64,AAA'), '');
  assert.equal(avatarFileId(''), '');
});

test('failures become one sentence', () => {
  assert.equal(describe({ error: { code: 403, message: 'No.' } }), 'No.');
  assert.equal(describe({ error: 'No.' }), 'No.');
  assert.equal(describe(null, 'fallback'), 'fallback');
  assert.equal(codeOf({ error: { code: 401 } }), 401);
  assert.equal(isExpired({ error: { code: 401 } }), true);
  assert.equal(isExpired({ error: { code: 500 } }), false);
});

test('a session made elsewhere is proved, then kept', async () => {
  const api = createFakeApi();
  api.mint('site-token');
  const store = {
    saved: null,
    save(value) { this.saved = value; },
    clear() { this.saved = null; },
    load() { return this.saved; },
    mode: () => 'local',
  };
  const account = createAccount({ fetchImpl: api.fetch, store });

  const result = await account.adopt('site-token');
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(account.state().signedIn, true);
  assert.equal(account.token, 'site-token');
  assert.deepEqual(store.saved, { username: 'ada', token: 'site-token' });
});

test('a session the server does not know is refused, and nothing is kept', async () => {
  const api = createFakeApi();
  const store = {
    saved: null,
    save(value) { this.saved = value; },
    clear() { this.saved = null; },
    load() { return this.saved; },
    mode: () => 'local',
  };
  const account = createAccount({ fetchImpl: api.fetch, store });

  const result = await account.adopt('made-up');
  assert.equal(result.ok, false);
  assert.match(result.message, /session/i, 'the server\'s own sentence reaches the person');
  assert.equal(account.state().signedIn, false);
  assert.equal(store.saved, null);
  assert.equal((await account.adopt('')).ok, false, 'an empty token is not a session');
});

test('the avatar letter, and a question mark when signed out', () => {
  assert.equal(initial({ displayName: 'ada' }), 'A');
  assert.equal(initial({ username: 'grace' }), 'G');
  assert.equal(initial(null), '?', 'the chip asks rather than claiming a Y');
  assert.equal(avatarLetter({ displayName: 'ada', avatarEmoji: '🦊' }), '🦊');
  assert.equal(avatarLetter({ displayName: 'ada', avatarEmoji: '?' }), 'A', 'the API\'s default ? is not an emoji');
  assert.equal(avatarLetter({ displayName: 'ada' }), 'A');
});
