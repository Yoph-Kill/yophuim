import test from 'node:test';
import assert from 'node:assert/strict';
import { createAccount } from '../src/main/account.js';
import { createAI } from '../src/main/ai.js';
import { createChats, chatName, messageView } from '../src/main/chats.js';
import { createFakeApi } from './fakes/api.mjs';

const TAB = { id: 't1', url: 'https://news.ycombinator.com/', title: 'Hacker News', site: 'news.ycombinator.com' };

async function signedIn(api) {
  const account = createAccount({ fetchImpl: api.fetch, store: null });
  const result = await account.signIn('ada', 'password');
  assert.equal(result.ok, true);
  const ai = createAI({ account, tabs: { describe: () => [TAB] }, userName: () => 'Ada' });
  const chats = createChats({ account, ai, userName: () => 'Ada' });
  return { account, ai, chats };
}

test('a chat is named after its first question', () => {
  assert.equal(chatName('  Which   tab first? '), 'Which tab first?');
  assert.equal(chatName(''), 'New chat');
  const long = chatName('a'.repeat(40) + ' ' + 'b'.repeat(40));
  assert.ok(long.length <= 60);
  assert.ok(!long.endsWith(' '));
});

test('a message row becomes one the sidebar can draw', () => {
  assert.deepEqual(messageView({ id: 'm1', at: 5, kind: 'ai', authorName: 'Yoph AI', text: ' Hi ' }), {
    id: 'm1', at: 5, kind: 'ai', author: 'Yoph AI', who: 'ai', text: 'Hi',
  });
  assert.equal(messageView({ kind: 'system', text: 'gone' }).who, 'system');
  assert.equal(messageView({ text: 'hello' }).who, 'me');
  assert.equal(messageView(null).text, '');
});

test('the first question makes a chat in the chats folder, then keeps both turns', async () => {
  const api = createFakeApi();
  const { chats } = await signedIn(api);

  const result = await chats.ask('Which tab should I read first?');
  assert.equal(result.ok, true);
  assert.equal(result.text, 'You have 1 tabs.');

  const folder = api.files.find(file => file.path === '/data/chats' && file.type === 'folder');
  assert.ok(folder, 'a chats folder is made in the hidden /data tree');
  const saved = api.files.filter(file => file.type === 'file' && file.path.startsWith('/data/chats/'));
  assert.equal(saved.length, 1);

  const body = JSON.parse(saved[0].content);
  assert.equal(body.app, 'yoph-chats');
  assert.equal(body.name, 'Which tab should I read first?');
  assert.deepEqual(body.messages, []);

  const state = chats.state();
  assert.equal(state.current, saved[0].id);
  assert.deepEqual(state.messages.map(message => message.who), ['me', 'ai']);
  assert.equal(state.messages[1].text, 'You have 1 tabs.');
});

test('the second question joins the same chat', async () => {
  const api = createFakeApi();
  const { chats } = await signedIn(api);
  await chats.ask('First?');
  const current = chats.state().current;
  await chats.ask('And then?');
  assert.equal(chats.state().current, current);
  assert.equal(api.files.filter(file => file.path.startsWith('/data/chats/')).length, 1);
  assert.equal(chats.state().messages.length, 4);
});

test('a new chat forgets the old one without deleting it', async () => {
  const api = createFakeApi();
  const { chats } = await signedIn(api);
  await chats.ask('Keep me?');
  const first = chats.state().current;

  chats.start();
  assert.equal(chats.state().current, '');
  assert.deepEqual(chats.state().messages, []);

  const listed = await chats.refresh();
  assert.equal(listed.ok, true);
  assert.equal(chats.state().chats.length, 1);
  assert.equal(chats.state().chats[0].fileId, first);

  await chats.ask('A second chat');
  assert.notEqual(chats.state().current, first);
  assert.equal(api.files.filter(file => file.path.startsWith('/data/chats/')).length, 2);
});

test('an old chat can be opened again, with its messages', async () => {
  const api = createFakeApi();
  const { chats } = await signedIn(api);
  await chats.ask('Remember this?');
  const first = chats.state().current;
  chats.start();
  await chats.ask('Something else');

  const opened = await chats.open(first);
  assert.equal(opened.ok, true);
  assert.equal(chats.state().current, first);
  assert.deepEqual(chats.state().messages.map(message => message.text), ['Remember this?', 'You have 1 tabs.']);
});

test('one question at a time, and nothing when signed out', async () => {
  const api = createFakeApi();
  const { chats } = await signedIn(api);

  const first = chats.ask('Slow one');
  const second = await chats.ask('Too soon');
  assert.equal(second.ok, false);
  assert.match(second.message, /one question at a time/i);
  assert.equal((await first).ok, true);

  const out = await chats.ask('   ');
  assert.equal(out.ok, false);
  assert.match(out.message, /ask something/i);

  const account = createAccount({ fetchImpl: api.fetch, store: null });
  const ai = createAI({ account, tabs: { describe: () => [] }, userName: () => '' });
  const signedOut = createChats({ account, ai });
  const refused = await signedOut.ask('Anyone there?');
  assert.equal(refused.ok, false);
  assert.match(refused.message, /sign in/i);
});

test('a server that is down is reported in one sentence', async () => {
  const api = createFakeApi();
  const { chats } = await signedIn(api);
  api.down = true;

  const result = await chats.ask('Any answer?');
  assert.equal(result.ok, false);
  assert.equal(result.message, 'The server is busy.');
  assert.equal(chats.state().busy, false);
});
