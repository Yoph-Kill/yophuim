import test from 'node:test';
import assert from 'node:assert/strict';
import { toUrl, looksLikeHost, displayUrl, isInternal, internalName, searchUrl, PAGES } from '../src/shared/url.js';

test('a bare domain becomes https', () => {
  assert.deepEqual(toUrl('example.com'), { kind: 'url', url: 'https://example.com' });
  assert.equal(toUrl('yoph-kill.github.io/yoph-tools/').url, 'https://yoph-kill.github.io/yoph-tools/');
});

test('localhost and bare IPs stay on http', () => {
  assert.equal(toUrl('localhost:3000').url, 'http://localhost:3000');
  assert.equal(toUrl('192.168.1.4/admin').url, 'http://192.168.1.4/admin');
});

test('words become a search on Yoph Search', () => {
  const decision = toUrl('best coffee near me');
  assert.equal(decision.kind, 'search');
  assert.equal(decision.url, searchUrl('best coffee near me'));
  assert.ok(decision.url.startsWith('https://yoph-kill.github.io/yoph-search/?q='));
});

test('the default engine is Yoph Search', () => {
  assert.equal(toUrl('coral reefs').url, 'https://yoph-kill.github.io/yoph-search/?q=coral%20reefs');
});

test('the engine can be changed, and is encoded', () => {
  assert.equal(toUrl('a & b', { engine: 'google' }).url, 'https://www.google.com/search?q=a%20%26%20b');
});

test('a known scheme is left alone, an unknown one is searched', () => {
  assert.deepEqual(toUrl('https://example.com/x'), { kind: 'url', url: 'https://example.com/x' });
  assert.deepEqual(toUrl('yoph://settings'), { kind: 'url', url: 'yoph://settings' });
  assert.equal(toUrl('mailto:ada@example.com').kind, 'search');
});

test('empty input opens the new tab page', () => {
  assert.deepEqual(toUrl('   '), { kind: 'empty', url: PAGES.newtab });
});

test('a word with a full stop is a host only when the ending looks like one', () => {
  assert.equal(looksLikeHost('read.me'), true);
  assert.equal(looksLikeHost('hello.world'), true);
  assert.equal(looksLikeHost('one.two.three.four'), true);
  assert.equal(looksLikeHost('etc.etc.etc.etc'), true);
  assert.equal(looksLikeHost('3.14'), false);
  assert.equal(looksLikeHost('hello there.com'), false);
});

test('what the address bar shows is shorter than the url', () => {
  assert.equal(displayUrl('https://www.example.com/'), 'example.com');
  assert.equal(displayUrl('https://example.com/a/b?c=1'), 'example.com/a/b?c=1');
  assert.equal(displayUrl('yoph://newtab'), '');
  assert.equal(displayUrl('yoph://settings'), 'yoph://settings');
});

test('internal pages are recognised by name', () => {
  assert.equal(isInternal('yoph://history'), true);
  assert.equal(isInternal('https://example.com'), false);
  assert.equal(internalName('yoph://settings/advanced'), 'settings');
  assert.equal(internalName('yoph://nonsense'), '');
});
