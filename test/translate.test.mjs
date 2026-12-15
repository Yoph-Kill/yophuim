import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createTranslator } from '../src/main/translate.js';

const reply = (json, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => json });

test('page text is translated in one batch and keeps the line order', async () => {
  const urls = [];
  const translator = createTranslator({
    delayMs: 0,
    fetchImpl: async url => {
      urls.push(String(url));
      return reply({
        responseStatus: 200,
        responseData: { translatedText: 'Hello\nGood morning', detectedLanguage: 'fr' },
      });
    },
  });
  const result = await translator.translate(['Bonjour', 'Salut'], { from: 'Autodetect', to: 'en' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.translations, ['Hello', 'Good morning']);
  assert.equal(result.detected, 'fr');
  assert.equal(urls.length, 1);
  assert.match(urls[0], /langpair=Autodetect%7Cen/);
});

test('an English page is left alone when the service detects English', async () => {
  const translator = createTranslator({
    delayMs: 0,
    fetchImpl: async () => reply({
      responseStatus: 200,
      responseData: { translatedText: 'Hello', detectedLanguage: 'en-GB' },
    }),
  });
  const result = await translator.translate(['Hello'], { from: 'Autodetect', to: 'en' });
  assert.equal(result.ok, true);
  assert.equal(result.english, true);
});

test('a MyMemory quota answer falls back to the Google endpoint', async () => {
  const urls = [];
  const translator = createTranslator({
    delayMs: 0,
    fetchImpl: async url => {
      urls.push(String(url));
      if (String(url).includes('mymemory')) {
        return reply({
          responseStatus: 429,
          responseData: { translatedText: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS' },
        });
      }
      return reply([[['Hello', 'Bonjour', null, null, 10]], null, 'fr']);
    },
  });
  const result = await translator.translate(['Bonjour'], { from: 'Autodetect', to: 'en' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.translations, ['Hello']);
  assert.equal(urls.length, 2);
  assert.match(urls[1], /translate\.googleapis\.com/);
});

test('a joined answer is retried one item at a time instead of misplacing words', async () => {
  const calls = [];
  const translator = createTranslator({
    delayMs: 0,
    fetchImpl: async url => {
      calls.push(String(url));
      const query = new URL(String(url)).searchParams.get('q');
      if (query === 'Bonjour\nSalut') {
        return reply({ responseStatus: 200, responseData: { translatedText: 'Hello, hi', detectedLanguage: 'fr' } });
      }
      const translated = query === 'Bonjour' ? 'Hello' : 'Hi';
      return reply({ responseStatus: 200, responseData: { translatedText: translated, detectedLanguage: 'fr' } });
    },
  });
  const result = await translator.translate(['Bonjour', 'Salut'], { from: 'fr', to: 'en' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.translations, ['Hello', 'Hi']);
  assert.equal(calls.length, 3);
});

test('a page with no words asks nobody', async () => {
  let called = false;
  const translator = createTranslator({ delayMs: 0, fetchImpl: async () => { called = true; return reply({}); } });
  const result = await translator.translate(['', '   '], { from: 'Autodetect', to: 'en' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.translations, ['', '']);
  assert.equal(called, false);
});

test('the page observer keeps running while a translation batch is in flight', () => {
  const page = fs.readFileSync(new URL('../src/preload/page.cjs', import.meta.url), 'utf8')
    .replace(/\r\n/g, '\n');
  assert.match(page, /watch\(\);\n    schedule\(120\)/, 'observation starts before the first batch');
  assert.match(page, /attributeFilter: ATTRS/, 'label and placeholder changes are seen');
  assert.match(page, /stored\.translated/, 'text rewritten by the page is translated again');
  assert.match(page, /entries\.more/, 'a page longer than one batch keeps going');
  assert.match(page, /if \(dirty && retries === 0\) schedule\(0\)/);
});
