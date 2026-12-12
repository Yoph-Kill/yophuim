import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createDocument } from './fakes/dom.mjs';

const source = fs.readFileSync(new URL('../src/renderer/popover.js', import.meta.url), 'utf8');

/** The menu renderer, running against the fake document, with every call it
    makes to the main process recorded. */
function mount({ answer = () => ({ ok: true }) } = {}) {
  const { document, root, body } = createDocument();
  const calls = [];
  let onEvent = () => {};
  const window = {
    yoph: {
      invoke: async (type, payload = {}) => { calls.push({ type, payload }); return answer(type, payload); },
      onEvent: handler => { onEvent = handler; },
    },
  };
  const context = vm.createContext({
    window,
    document,
    setTimeout,
    clearTimeout,
    console,
    iconSvg: () => '<svg></svg>',
  });
  vm.runInContext(source, context);
  return {
    calls,
    body,
    /** Draw the menu the way the main process would. */
    draw: payload => onEvent({ type: 'popover', payload }),
    settle: () => new Promise(resolve => setTimeout(resolve, 20)),
  };
}

function findById(node, id) {
  for (const child of node.children) {
    if (child.dataset && child.dataset.id === id) return child;
    const found = findById(child, id);
    if (found) return found;
  }
  return null;
}

test('one click on Settings opens one tab, however often the menu was drawn', async () => {
  const menu = mount();
  for (let i = 0; i < 8; i += 1) menu.draw({ kind: 'account', user: { name: 'Ada' }, version: '0.2.1' });
  await menu.settle();

  const settings = findById(menu.body, 'settings');
  assert.ok(settings, 'the account menu has a Settings row');
  settings.click();
  await menu.settle();

  const opened = menu.calls.filter(call => call.type === 'tab.new');
  assert.equal(opened.length, 1, `eight repaints must not open eight tabs, opened ${opened.length}`);
  assert.equal(opened[0].payload.url, 'yoph://settings');
});

test('Create an account sends the new tab to the site', async () => {
  const menu = mount();
  menu.draw({ kind: 'signin', signup: 'https://yoph-kill.github.io/yoph-tools/signup.html' });
  await menu.settle();

  const create = findById(menu.body, 'create');
  assert.ok(create, 'the sign-in menu offers to create an account');
  create.click();
  await menu.settle();

  const opened = menu.calls.filter(call => call.type === 'tab.new');
  assert.deepEqual(opened.map(call => call.payload.url), ['https://yoph-kill.github.io/yoph-tools/signup.html']);
  assert.ok(menu.calls.some(call => call.type === 'popover.close'), 'and the menu gets out of the way');
});

test('the sign-in menu is a sign-in form, not a second sign-up form', async () => {
  const menu = mount();
  menu.draw({ kind: 'signin' });
  await menu.settle();

  const fields = [];
  const walk = node => {
    if (node.tagName === 'INPUT') fields.push(node.name);
    for (const child of node.children) walk(child);
  };
  walk(menu.body);
  assert.deepEqual(fields, ['username', 'password']);
});

/* --------------------------------------------------------- update check */
function textIn(node, className) {
  for (const child of node.children) {
    if (child.className === className) return child.textContent;
    const found = textIn(child, className);
    if (found != null) return found;
  }
  return null;
}

const accountMenu = () => ({ kind: 'account', user: { name: 'Ada' }, version: '0.3.0', update: {} });

test('a check for updates stays in the menu and says it is up to date', async () => {
  const menu = mount({
    answer: type => (type === 'update.check'
      ? { ok: true, checking: false, available: false, version: '', lastCheckedAt: '2026-12-12T09:00:00.000Z' }
      : { ok: true }),
  });
  menu.draw(accountMenu());
  await menu.settle();

  const update = findById(menu.body, 'update');
  update.click();
  await menu.settle();

  assert.equal(menu.calls.filter(call => call.type === 'popover.close').length, 0, 'the menu stays open');
  assert.equal(textIn(update, 'label'), 'Up to date');
  assert.equal(textIn(update, 'hint'), 'Checked just now');
  assert.ok(menu.calls.some(call => call.type === 'update.check' && call.payload.force), 'it asks the shell for a real check');
});

test('a found update turns the row into the download, still inside the menu', async () => {
  const menu = mount({
    answer: type => (type === 'update.check'
      ? { ok: true, checking: false, available: true, version: '0.3.1' }
      : { ok: true }),
  });
  menu.draw(accountMenu());
  await menu.settle();

  const update = findById(menu.body, 'update');
  update.click();
  await menu.settle();

  assert.equal(menu.calls.filter(call => call.type === 'popover.close').length, 0);
  assert.equal(textIn(update, 'label'), 'Update to 0.3.1');
  assert.equal(textIn(update, 'hint'), 'Download');
  assert.match(update.className, /accent/, 'and it is the row that wants pressing');

  update.click();
  await menu.settle();
  assert.deepEqual(
    menu.calls.filter(call => call.type === 'update.open').map(call => call.type),
    ['update.open'],
    'the second press opens the download, not another check',
  );
  assert.ok(menu.calls.some(call => call.type === 'popover.close'), 'and then the menu may go');
});

test('a failed check says why, and the row can be pressed again', async () => {
  const menu = mount({
    answer: type => (type === 'update.check'
      ? { ok: false, message: 'Could not reach the server.' }
      : { ok: true }),
  });
  menu.draw(accountMenu());
  await menu.settle();

  const update = findById(menu.body, 'update');
  update.click();
  await menu.settle();

  assert.equal(textIn(update, 'label'), 'Check for updates');
  assert.equal(textIn(update, 'hint'), 'Could not reach the server.');
  assert.equal(update.disabled, false, 'the row is pressable again');
  assert.equal(menu.calls.filter(call => call.type === 'popover.close').length, 0);
});
