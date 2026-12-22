import test from 'node:test';
import assert from 'node:assert/strict';
import { createAccount } from '../src/main/account.js';
import { createAI } from '../src/main/ai.js';
import { createChats } from '../src/main/chats.js';
import {
  chatRows, chatTitle, isAiChatPath, newChat, parseChat, slug, timeAgo,
} from '../src/shared/aichat.js';
import { createFakeApi } from './fakes/api.mjs';

const TAB = { id: 't1', url: 'https://news.ycombinator.com/', title: 'Hacker News', site: 'news.ycombinator.com' };

/** A tab strip with one real page in it, so the tool has something to read. */
function fakeTabs(pages = { t1: 'Top stories today: a compiler in the browser.' }) {
  const described = [{ id: TAB.id, title: TAB.title, url: TAB.url, active: true }];
  return {
    describe: () => described,
    readText: async id => {
      const text = pages[id];
      if (!text) return { ok: false, message: 'That tab is gone.' };
      return { ok: true, url: TAB.url, title: TAB.title, text };
    },
  };
}

async function signedIn(api, tabs = fakeTabs()) {
  const account = createAccount({ fetchImpl: api.fetch, store: null });
  const result = await account.signIn('ada', 'password');
  assert.equal(result.ok, true);
  const ai = createAI({ account, tabs, userName: () => 'Ada' });
  const chats = createChats({ account, ai, userName: () => 'Ada' });
  return { account, ai, chats };
}

const chatFiles = api => api.files.filter(file => file.path.startsWith('/chats/') && file.type === 'file');

test('a chat lives where the website keeps it, and only there', () => {
  assert.equal(isAiChatPath('/chats/which-tab.yophchat'), true);
  assert.equal(isAiChatPath('/chats/old.json'), true);
  assert.equal(isAiChatPath('/data/chats/ada.yophchat'), false, 'person-to-person chats are another app');
  assert.equal(isAiChatPath('/notes/today.txt'), false);
  assert.equal(slug('  Which tab first? '), 'which-tab-first');
  assert.equal(slug('???'), 'chat');
  assert.equal(chatTitle('  Which   tab first? '), 'Which tab first?');
  assert.equal(chatTitle(''), 'New chat');
  assert.ok(chatTitle('a'.repeat(40) + ' ' + 'b'.repeat(40)).length <= 60);
});

test('a question carries the asker, so the website can draw their face', async () => {
  const api = createFakeApi({
    user: {
      id: 'u1',
      username: 'ada',
      displayName: 'Ada',
      avatar: { color: '#dd7e6b', emoji: '🦊', image: '' },
    },
  });
  const { chats } = await signedIn(api);
  await chats.ask('What is open?');

  const saved = JSON.parse(chatFiles(api)[0].content);
  const sender = saved.messages[0].sender;
  assert.equal(sender.username, 'ada');
  assert.equal(sender.displayName, 'Ada');
  assert.deepEqual(sender.avatar, { color: '#dd7e6b', emoji: '🦊', image: '' });
});

test('the file the website writes is read back into bubbles', () => {
  const chat = parseChat(JSON.stringify({
    id: 'c1',
    title: 'Reading',
    messages: [
      { role: 'user', text: ' What is on this page? ' },
      { role: 'tool', name: 'read_tab', args: { tab: '1' }, result: 'Page: Hacker News' },
      { role: 'model', text: '**Top stories** today.' },
      { role: 'error', text: 'That did not work.' },
    ],
  }));
  assert.deepEqual(chatRows(chat).map(row => row.who), ['me', 'tool', 'ai', 'system']);
  assert.equal(chatRows(chat)[1].name, 'read_tab');
  assert.equal(chatRows(chat)[1].ok, true);
  assert.equal(parseChat('not json', 'f9').id, 'f9', 'a broken file still has an id');
});

test('the first question makes a .yophchat file in /chats, in the site\'s shape', async () => {
  const api = createFakeApi();
  const { chats } = await signedIn(api);

  const result = await chats.ask('Which tab should I read first?');
  assert.equal(result.ok, true);
  assert.equal(result.text, 'You have 1 tabs.');

  const folder = api.files.find(file => file.path === '/chats' && file.type === 'folder');
  assert.ok(folder, 'the website\'s chats folder is used, not a second one');
  const saved = chatFiles(api);
  assert.equal(saved.length, 1);
  assert.match(saved[0].path, /^\/chats\/which-tab-should-i-read-first\.yophchat$/);

  const body = JSON.parse(saved[0].content);
  assert.equal(body.title, 'Which tab should I read first?');
  assert.deepEqual(body.messages.map(row => row.role), ['user', 'model']);
  assert.deepEqual(body.contents.map(turn => turn.role), ['user', 'model']);
  assert.equal(body.messages[1].text, 'You have 1 tabs.');

  assert.equal(chats.state().current, saved[0].id);
  assert.deepEqual(chats.state().messages.map(row => row.who), ['me', 'ai']);
});

test('a question about a page reads the tab first, and the file records the call', async () => {
  const api = createFakeApi();
  const { chats } = await signedIn(api);

  const result = await chats.ask('What does this page say?');
  assert.equal(result.ok, true);
  assert.match(result.text, /a compiler in the browser/);

  const saved = chatFiles(api);
  assert.equal(saved.length, 1);
  const body = JSON.parse(saved[0].content);
  assert.deepEqual(body.messages.map(row => row.role), ['user', 'tool', 'model']);
  assert.equal(body.messages[1].name, 'read_tab');
  assert.match(body.messages[1].result, /Hacker News/);
  assert.equal(chats.state().messages[1].who, 'tool');
});

test('the second question joins the same chat, and the file is rewritten in place', async () => {
  const api = createFakeApi();
  const { chats } = await signedIn(api);
  await chats.ask('First?');
  const current = chats.state().current;
  await chats.ask('And then?');

  assert.equal(chats.state().current, current);
  assert.equal(chatFiles(api).length, 1);
  assert.equal(chats.state().messages.length, 4);
  const body = JSON.parse(chatFiles(api)[0].content);
  assert.equal(body.messages.length, 4);
  assert.deepEqual(body.contents.map(turn => turn.role), ['user', 'model', 'user', 'model']);
});

test('a new chat is a draft until it has a question', async () => {
  const api = createFakeApi();
  const { chats } = await signedIn(api);
  await chats.ask('Keep me?');
  const first = chats.state().current;

  chats.start();
  assert.equal(chats.state().current, '');
  assert.deepEqual(chats.state().messages, []);
  assert.equal(chatFiles(api).length, 1, 'starting a chat writes nothing');

  const listed = await chats.refresh();
  assert.equal(listed.ok, true);
  assert.equal(chats.state().chats.length, 1);
  assert.equal(chats.state().chats[0].fileId, first);

  await chats.ask('A second chat');
  assert.notEqual(chats.state().current, first);
  assert.equal(chatFiles(api).length, 2);
});

test('an old chat opens with its messages, tools and all', async () => {
  const api = createFakeApi();
  const { chats } = await signedIn(api);
  await chats.ask('Remember this?');
  const first = chats.state().current;
  chats.start();
  await chats.ask('Something else');

  const opened = await chats.open(first);
  assert.equal(opened.ok, true);
  assert.equal(chats.state().current, first);
  assert.deepEqual(chats.state().messages.map(row => row.text), ['Remember this?', 'You have 1 tabs.']);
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
  const ai = createAI({ account, tabs: fakeTabs(), userName: () => '' });
  const out2 = createChats({ account, ai });
  const refused = await out2.ask('Hello?');
  assert.equal(refused.ok, false);
  assert.match(refused.message, /sign in/i);
});

test('a failed answer is kept as an error row and says why', async () => {
  const api = createFakeApi();
  const { chats } = await signedIn(api);
  api.down = true;
  const result = await chats.ask('Anyone there?');
  assert.equal(result.ok, false);
  assert.match(result.message, /busy/i);
  api.down = false;
  await chats.ask('Back again?');
  assert.equal(chatFiles(api).length, 1);
});

test('a draft made by hand keeps the id the site would give it', () => {
  const chat = newChat({ at: 1700000000000 });
  assert.match(chat.id, /^chat-/);
  assert.equal(chat.messages.length, 0);
  assert.equal(chat.title, 'New chat');
});

test('a second chat with the same title gets its own file, and the first is left alone', async () => {
  const api = createFakeApi();
  const { chats } = await signedIn(api);

  await chats.ask('Which tab first?');
  const first = chatFiles(api).map(file => file.path).sort();
  const firstBody = chatFiles(api)[0].content;

  await chats.start();
  await chats.ask('Which tab first?');

  const paths = chatFiles(api).map(file => file.path).sort();
  assert.equal(paths.length, 2, 'two questions, two files');
  assert.deepEqual(paths, ['/chats/which-tab-first-2.yophchat', '/chats/which-tab-first.yophchat']);
  assert.equal(chatFiles(api).find(file => file.path === '/chats/which-tab-first.yophchat').content, firstBody,
    'the first chat was not written over');
  assert.deepEqual(first, ['/chats/which-tab-first.yophchat']);
});

test('incognito chats stay in memory and never reach the account', async () => {
  const api = createFakeApi();
  const { chats } = await signedIn(api);
  chats.setEphemeral(true);
  const result = await chats.ask('What is open?');
  assert.equal(result.ok, true);
  assert.equal(chatFiles(api).length, 0, 'nothing is written to /chats');
  assert.equal(chats.state().chats.length, 0, 'earlier chats are not listed');
});

test('a conversation says how long ago it was touched', () => {
  const at = 1_700_000_000_000;
  const minute = 60_000;
  assert.equal(timeAgo(at, at + 30_000), 'just now');
  assert.equal(timeAgo(at, at + 5 * minute), '5 min ago');
  assert.equal(timeAgo(at, at + 3 * 60 * minute), '3 h ago');
  assert.equal(timeAgo(at, at + 26 * 60 * minute), 'yesterday');
  assert.equal(timeAgo(at, at + 4 * 24 * 60 * minute), '4 days ago');
  assert.equal(timeAgo(0, at), '', 'a chat with no time says nothing rather than 19676 days');
  assert.equal(timeAgo(at, at - minute), '', 'a clock that ran backwards says nothing');
});
