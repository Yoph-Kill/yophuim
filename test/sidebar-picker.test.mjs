import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

/* The renderer is a plain script with no exports, so its rules are held here
   the way the other chrome tests hold them: the shape of the code is the
   contract, and the behaviours it names are checked in the app. */
const source = name => fs.readFileSync(new URL(`../src/renderer/${name}`, import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n');
const chrome = source('chrome.js');
const chromeCss = source('chrome.css');
const html = source('index.html');

test('the chats button fills the sidebar with the list instead of opening a menu', () => {
  assert.ok(!/popoverAt\('chats'/.test(chrome), 'no menu for conversations any more');
  assert.match(chrome, /\$\('chat-pick'\)\.addEventListener\('click', \(\) => \{[\s\S]{0,260}openPicker\(\)/, 'the button opens the list');
  assert.match(chrome, /function openPicker\(\) \{\s*pickerOpen = true;/, 'the sidebar switches to the list');
  assert.match(chrome, /function paintSide\(\) \{\s*if \(pickerOpen\) renderPicker\(\);\s*else renderThread\(\);/, 'the list takes the thread’s place rather than sitting over it');
});

test('a conversation row opens that chat and puts the list away', () => {
  assert.match(chrome, /await invoke\('chats\.open', \{ fileId: chat\.fileId \}\);\s*closePicker\(\);/, 'picking one opens it');
  assert.match(chrome, /await invoke\('chats\.new'\);\s*closePicker\(\);/, 'and so does New chat');
  assert.match(chrome, /chat\.fileId === current \? ' picked' : ''/, 'the open conversation is marked');
});

test('the list is refreshed from the account when it is opened', () => {
  assert.match(chrome, /const info = await invoke\('chats\.list'\);/);
  assert.match(chrome, /if \(info && Array\.isArray\(info\.chats\)\) \{\s*pickerChats = info\.chats;/, 'and replaces the rows on screen');
  assert.match(chrome, /'Sign in to see your chats\.'/, 'signed out, the list says so rather than looking empty');
});

test('the list is a page of the sidebar, so it has a way back', () => {
  assert.match(chrome, /setIcon\(\$\('chat-pick'\), pickerOpen \? 'back' : 'chats'\)/, 'the button becomes the way out');
  assert.match(chrome, /if \(pickerOpen\) closePicker\(\);/, 'a second press goes back to the thread');
  assert.match(chromeCss, /\.pick-row \{[^}]*width: 100%/, 'rows are the width of the panel');
  assert.match(chromeCss, /\.pick-row\.picked \{ background: var\(--surface-2\)/, 'the open one is marked by a surface, not a border');
});

test('opening the sidebar puts the caret in the prompt box', () => {
  assert.match(chrome, /if \(open && !wasOpen\) \{[\s\S]{0,420}focusPrompt\(\);/, 'the transition into open is the moment');
  assert.match(chrome, /function focusPrompt\(\) \{\s*if \(pickerOpen\) return;/, 'but not while the list has the panel');
  assert.match(chrome, /if \(!box \|\| !state \|\| !state\.layout\.sidebar\) return;/, 'and only once the sidebar is really open');
  assert.match(html, /<textarea id="side-input"/, 'the box is the textarea the caret lands in');
});
