import test from 'node:test';
import assert from 'node:assert/strict';
import { onSite, tokenFromCookies, sessionChange } from '../src/shared/session.js';

const cookie = (value, domain = 'yoph-kill.github.io') => ({ name: 'yoph.token', value, domain });

test('the token is read from the site cookie, wherever the site sets it', () => {
  assert.equal(tokenFromCookies([cookie('abc')]), 'abc');
  assert.equal(tokenFromCookies([cookie('abc', '.yoph-kill.github.io')]), 'abc');
  assert.equal(tokenFromCookies([cookie('a%20b')]), 'a b', 'a value the browser encoded is decoded');
  assert.equal(tokenFromCookies([cookie('not%zz')]), 'not%zz', 'and a value it did not is left alone');
  assert.equal(tokenFromCookies([cookie('  abc  ')]), 'abc');
  assert.equal(tokenFromCookies([]), '');
  assert.equal(tokenFromCookies(null), '');
});

test('a cookie from another host is not the site session', () => {
  assert.equal(onSite('yoph-kill.github.io'), true);
  assert.equal(onSite('.yoph-kill.github.io'), true);
  assert.equal(onSite('notyoph-kill.github.io'), false, 'the dot is what makes it a subdomain');
  assert.equal(onSite('example.com'), false);
  assert.equal(onSite(''), false);
  assert.equal(tokenFromCookies([cookie('abc', 'evil.example')]), '');
});

test('another cookie with a familiar name is ignored', () => {
  assert.equal(tokenFromCookies([{ name: 'token', value: 'abc', domain: 'yoph-kill.github.io' }]), '');
});

test('a token the browser does not have is adopted', () => {
  assert.deepEqual(sessionChange({ cookieToken: 'b', currentToken: 'a', signedIn: true }), { action: 'adopt', token: 'b' });
  assert.deepEqual(sessionChange({ cookieToken: 'a', currentToken: '', signedIn: false }), { action: 'adopt', token: 'a' });
});

test('a cookie that agrees with the browser changes nothing', () => {
  assert.deepEqual(sessionChange({ cookieToken: 'a', currentToken: 'a', signedIn: true }), { action: 'none' });
});

test('a gone cookie signs a signed-in browser out, and a signed-out one alone', () => {
  assert.deepEqual(sessionChange({ cookieToken: '', currentToken: 'a', signedIn: true }), { action: 'leave' });
  assert.deepEqual(sessionChange({ cookieToken: '', currentToken: '', signedIn: false }), { action: 'none' });
  assert.deepEqual(sessionChange(), { action: 'none' }, 'no cookie, no session, no work');
});
