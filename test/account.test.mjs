import test from 'node:test';
import assert from 'node:assert/strict';
import {
  usernameProblem, passwordProblem, userFrom, describe, codeOf, isExpired, initial, avatarLetter,
} from '../src/shared/account.js';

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

test('failures become one sentence', () => {
  assert.equal(describe({ error: { code: 403, message: 'No.' } }), 'No.');
  assert.equal(describe({ error: 'No.' }), 'No.');
  assert.equal(describe(null, 'fallback'), 'fallback');
  assert.equal(codeOf({ error: { code: 401 } }), 401);
  assert.equal(isExpired({ error: { code: 401 } }), true);
  assert.equal(isExpired({ error: { code: 500 } }), false);
});

test('the avatar letter, and a question mark when signed out', () => {
  assert.equal(initial({ displayName: 'ada' }), 'A');
  assert.equal(initial({ username: 'grace' }), 'G');
  assert.equal(initial(null), '?', 'the chip asks rather than claiming a Y');
  assert.equal(avatarLetter({ displayName: 'ada', avatarEmoji: '🦊' }), '🦊');
  assert.equal(avatarLetter({ displayName: 'ada', avatarEmoji: '?' }), 'A', 'the API\'s default ? is not an emoji');
  assert.equal(avatarLetter({ displayName: 'ada' }), 'A');
});
