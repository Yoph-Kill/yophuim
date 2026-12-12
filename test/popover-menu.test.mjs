import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createDocument } from './fakes/dom.mjs';

const source = fs.readFileSync(new URL('../src/renderer/popover.js', import.meta.url), 'utf8');

/** The menu renderer, running against the fake document, with every call it
    makes to the main process recorded. */
function mount() {
  const { document, root, body } = createDocument();
  const calls = [];
  let onEvent = () => {};
  const window = {
    yoph: {
      invoke: async (type, payload = {}) => { calls.push({ type, payload }); return { ok: true }; },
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
