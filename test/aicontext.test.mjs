import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRequest, tabDigest, readAnswer, readError, readCalls, resolveTab, systemPrompt, toolTurns,
  cleanText, label, MODEL, TAB_TOOL,
} from '../src/shared/aicontext.js';

const tabs = [
  { title: 'Yoph Suite', url: 'https://yoph-kill.github.io/yoph-tools/', active: false },
  { title: 'Docs', url: 'https://example.com/docs', active: true },
];

test('the digest lists titles, addresses and which tab is on screen', () => {
  const text = tabDigest(tabs);
  assert.match(text, /1\. Yoph Suite/);
  assert.match(text, /\[reading now\]/);
  assert.match(text, /https:\/\/example\.com\/docs/);
});

test('an empty strip says so instead of going blank', () => {
  assert.equal(tabDigest([]), 'No tabs are open.');
});

test('long titles are trimmed and whitespace is flattened', () => {
  const text = tabDigest([{ title: 'a'.repeat(300) + '\n\n b', url: 'https://x.test' }]);
  assert.ok(text.split('\n')[0].length < 120);
});

test('the prompt says plainly that a page is read on request', () => {
  const text = systemPrompt(tabs, { userName: 'Ada', now: '2026-12-10T09:00:00Z' });
  assert.match(text, /read_tab/);
  assert.match(text, /markup and scripts removed/);
  assert.match(text, /Ada/);
  assert.match(text, /2026-12-10/);
  assert.doesNotMatch(text, /cannot see what is inside/);
});

test('the tool is offered to the model, with one argument', () => {
  const request = buildRequest({ question: 'What is on this page?', tabs });
  assert.deepEqual(request.body.tools[0].functionDeclarations[0].name, 'read_tab');
  assert.deepEqual(TAB_TOOL.parameters.required, ['tab']);
  assert.equal(request.body.toolConfig.functionCallingConfig.mode, 'AUTO');
});

test('a function call is read out of an answer, and echoed back with its result', () => {
  const answer = {
    candidates: [{
      content: {
        role: 'model',
        parts: [{ functionCall: { name: 'read_tab', args: { tab: '2' } } }],
      },
    }],
  };
  assert.deepEqual(readCalls(answer), [{ name: 'read_tab', args: { tab: '2' } }]);
  assert.equal(readAnswer(answer), '');
  const turns = toolTurns(answer, [{ name: 'read_tab', result: 'Page: Docs' }]);
  assert.equal(turns[0].role, 'model');
  assert.deepEqual(turns[0].parts[0].functionCall, { name: 'read_tab', args: { tab: '2' } });
  assert.equal(turns[1].role, 'user');
  assert.deepEqual(turns[1].parts[0].functionResponse, {
    name: 'read_tab', response: { result: 'Page: Docs' },
  });
});

test('a tab is found by number, by title or by address', () => {
  assert.equal(resolveTab(tabs, '2').url, 'https://example.com/docs');
  assert.equal(resolveTab(tabs, 'docs').url, 'https://example.com/docs');
  assert.equal(resolveTab(tabs, 'yoph-tools').title, 'Yoph Suite');
  assert.equal(resolveTab(tabs, '9'), null);
  assert.equal(resolveTab(tabs, 'nowhere'), null);
  assert.equal(resolveTab([], '1'), null);
});

test('page text is tidied and capped', () => {
  assert.equal(cleanText('a  \r\n\r\n\r\n\r\nb'), 'a\n\nb');
  const long = cleanText('word '.repeat(6000), 100);
  assert.ok(long.length <= 101);
  assert.ok(long.endsWith('…'));
});

test('a request is a Gemini body with the tabs in the system instruction', () => {
  const request = buildRequest({ question: 'What is this page?', tabs, userName: 'Ada' });
  assert.equal(request.model, MODEL);
  assert.match(request.body.systemInstruction.parts[0].text, /Open tabs/);
  assert.equal(request.body.contents.at(-1).role, 'user');
  assert.equal(request.body.contents.at(-1).parts[0].text, 'What is this page?');
  assert.ok(request.body.generationConfig.maxOutputTokens > 0);
});

test('earlier turns travel with the question, newest last', () => {
  const request = buildRequest({
    question: 'And the second one?',
    tabs,
    history: [{ role: 'user', text: 'What is open?' }, { role: 'model', text: 'Two pages.' }],
  });
  assert.equal(request.body.contents.length, 3);
  assert.equal(request.body.contents[1].role, 'model');
});

test('an empty question is refused before a call is made', () => {
  assert.throws(() => buildRequest({ question: '   ', tabs }), /Ask something first/);
});

test('the answer is the text of every part', () => {
  assert.equal(readAnswer({ candidates: [{ content: { parts: [{ text: 'One ' }, { text: 'two' }] } }] }), 'One two');
  assert.equal(readAnswer({}), '');
  assert.equal(readAnswer(null), '');
});

test('an error is read from the shape the API uses', () => {
  assert.equal(readError({ error: { code: 429, message: 'Too many today.' } }), 'Too many today.');
  assert.equal(readError({ error: 'plain' }), 'plain');
  assert.equal(readError({}), '');
});

test('the chip counts tabs', () => {
  assert.equal(label([]), 'No tabs open');
  assert.equal(label([tabs[0]]), '1 tab open');
  assert.equal(label(tabs), '2 tabs open');
});
