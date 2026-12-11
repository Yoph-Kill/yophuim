import test from 'node:test';
import assert from 'node:assert/strict';
import { usernameProblem, passwordProblem, userFrom, describe, codeOf, isExpired, initial } from '../src/shared/account.js';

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
    id: '7', username: 'ada', displayName: 'Ada', avatarEmoji: '', avatarColor: '',
  });
  assert.equal(userFrom({}), null);
});

test('failures become one sentence', () => {
  assert.equal(describe({ error: { code: 403, message: 'No.' } }), 'No.');
  assert.equal(describe({ error: 'No.' }), 'No.');
  assert.equal(describe(null, 'fallback'), 'fallback');
  assert.equal(codeOf({ error: { code: 401 } }), 401);
  assert.equal(isExpired({ error: { code: 401 } }), true);
  assert.equal(isExpired({ error: { code: 500 } }), false);
});

test('the avatar letter', () => {
  assert.equal(initial({ displayName: 'ada' }), 'A');
  assert.equal(initial({ username: 'grace' }), 'G');
  assert.equal(initial(null), 'Y');
});
