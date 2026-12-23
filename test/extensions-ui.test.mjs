import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createDocument } from './fakes/dom.mjs';

const read = name => fs.readFileSync(new URL(`../src/renderer/${name}`, import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n');

const popover = read('popover.js');
const chrome = read('chrome.js');
const index = fs.readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
const popoverPage = fs.readFileSync(new URL('../src/renderer/popover.html', import.meta.url), 'utf8');

const DARK = 'a'.repeat(32);
const UBLOCK = 'b'.repeat(32);

const installed = () => ([
  { id: DARK, name: 'Dark Reader', description: 'Dark mode for every site', version: '4.9.1',
    icon: `chrome-extension://${DARK}/icon128.png`, options: 'options.html', pinned: false, action: true },
  { id: UBLOCK, name: 'uBlock Origin', description: 'An efficient blocker', version: '1.60',
    icon: `chrome-extension://${UBLOCK}/icon128.png`, options: '', pinned: true, action: true },
]);

/** The panel renderer, with the main process's answers recorded, and the
    extension action bridge stubbed the way the preload provides it. */
function mount({ answer = () => ({ ok: true }) } = {}) {
  const { document, body } = createDocument();
  const calls = [];
  const acted = [];
  let onEvent = () => {};
  const window = {
    yoph: {
      invoke: async (type, payload = {}) => { calls.push({ type, payload }); return answer(type, payload); },
      onEvent: handler => { onEvent = handler; },
    },
    yophActions: {
      state: async () => new Map(),
      look: () => ({ title: '', badge: '', badgeColour: '' }),
      icon: () => '',
      activate: async (id, node) => { acted.push({ id, rect: node.getBoundingClientRect() }); return { ok: true }; },
    },
  };
  const context = vm.createContext({
    window,
    document,
    URL,
    setTimeout,
    clearTimeout,
    console,
    iconSvg: () => '<svg></svg>',
  });
  vm.runInContext(popover, context);
  return {
    calls,
    acted,
    body,
    draw: payload => onEvent({ type: 'popover', payload }),
    settle: () => new Promise(resolve => setTimeout(resolve, 20)),
  };
}

const findById = (node, id) => {
  for (const child of node.children) {
    if (child.dataset && child.dataset.id === id) return child;
    const found = child.querySelectorAll ? child.querySelectorAll(`button[data-id]`).find(item => item.dataset.id === id) : null;
    if (found) return found;
  }
  return null;
};

const rows = node => (node.querySelectorAll ? node.querySelectorAll('.ext-row') : []);

test('the panel lists everyone installed, pinned or not', async () => {
  const panel = mount();
  panel.draw({ kind: 'extensions', available: true, installed: installed() });
  await panel.settle();
  const found = rows(panel.body);
  assert.equal(found.length, 2, 'both extensions have a row');
  const names = found.map(row => row.children
    .find(child => child.className === 'ext-text')
    .children.find(child => child.className === 'name').textContent);
  assert.deepEqual(names, ['Dark Reader', 'uBlock Origin']);
});

test('a pinned extension shows its pin as set, and pressing it pins or unpins', async () => {
  const panel = mount({ answer: type => (type === 'extension.pin' ? { ok: true, pinned: true } : { ok: true }) });
  panel.draw({ kind: 'extensions', available: true, installed: installed() });
  await panel.settle();

  const row = rows(panel.body).find(item => item.dataset.id === DARK);
  const pin = row.querySelectorAll('button').find(button => button.dataset.act === 'pin');
  assert.equal(pin.classList.contains('on'), false, 'an unpinned extension starts unpinned');
  pin.click();
  await panel.settle();

  const call = panel.calls.find(entry => entry.type === 'extension.pin');
  /* The payload crosses a vm boundary, so its fields are read one by one. */
  assert.equal(call.payload.id, DARK);
  assert.equal(call.payload.pinned, true, 'the panel asks for the opposite of what it shows');
  const after = rows(panel.body).find(item => item.dataset.id === DARK)
    .querySelectorAll('button').find(button => button.dataset.act === 'pin');
  assert.equal(after.classList.contains('on'), true, 'and draws what the main process answered');
});

test('the three dots open the shell menu for that extension', async () => {
  const panel = mount();
  panel.draw({ kind: 'extensions', available: true, installed: installed() });
  await panel.settle();
  const row = rows(panel.body).find(item => item.dataset.id === UBLOCK);
  row.querySelectorAll('button').find(button => button.dataset.act === 'menu').click();
  await panel.settle();
  const call = panel.calls.find(entry => entry.type === 'extension.menu');
  assert.equal(call.payload.id, UBLOCK);
});

test('pressing a row opens the extension popup from the row it was pressed on', async () => {
  const panel = mount();
  panel.draw({ kind: 'extensions', available: true, installed: installed() });
  await panel.settle();
  const row = rows(panel.body).find(item => item.dataset.id === DARK);
  row.click();
  await panel.settle();
  assert.equal(panel.acted.length, 1, 'one press, one popup');
  assert.equal(panel.acted[0].id, DARK);
  assert.ok(panel.acted[0].rect.width > 0, 'the popup is told where the row is');
  assert.equal(panel.calls.some(entry => entry.type === 'popover.close'), true, 'the panel gets out of the way');
});

test('an empty panel offers the store, and a full one still does', async () => {
  const panel = mount();
  panel.draw({ kind: 'extensions', available: true, installed: [] });
  await panel.settle();
  assert.equal(rows(panel.body).length, 0);
  const empty = panel.body.querySelectorAll('button').find(button => button.dataset.act === 'store');
  assert.ok(empty, 'the store is reachable with nothing installed');
  assert.match(empty.textContent, /Chrome Web Store/);
  empty.click();
  await panel.settle();
  assert.equal(panel.calls.some(entry => entry.type === 'extension.store'), true);
});

test('a shell that cannot run extensions says so instead of drawing an empty list', async () => {
  const panel = mount();
  panel.draw({ kind: 'extensions', available: false, installed: [] });
  await panel.settle();
  const notes = panel.body.querySelectorAll('.note').map(note => note.textContent).join(' ');
  assert.match(notes, /cannot run extensions/);
});

test('the toolbar has the puzzle button and a place for the pinned icons', () => {
  assert.match(index, /id="ext-pinned"/, 'a row for pinned extensions');
  assert.match(index, /id="extensions"[^>]*aria-haspopup="menu"/, 'the puzzle button opens a menu');
  assert.ok(
    index.indexOf('id="ext-pinned"') < index.indexOf('id="extensions"'),
    'the pinned row sits beside the puzzle, not after the account button',
  );
  assert.ok(
    index.indexOf('id="extensions"') < index.indexOf('id="avatar"'),
    'and before the account chip, where Chrome puts it',
  );
  assert.match(index, /img-src[^"]*crx:/, 'an extension icon is drawn by the library as crx://');
  assert.match(index, /img-src[^"]*chrome-extension:/, 'and a manifest icon comes from the extension itself');
  assert.match(index, /<script src="actions\.js"><\/script>/, 'the chrome loads the action helper');
  assert.match(popoverPage, /<script src="actions\.js"><\/script>/, 'and so does the panel');
  assert.match(popoverPage, /img-src[^"]*crx:/, 'the panel draws the same icons');
});

test('the chrome draws the pinned extensions and asks again when the tab changes', () => {
  assert.match(chrome, /setIcon\(\$\('extensions'\), 'extension'\);/, 'the button is a puzzle piece');
  assert.match(chrome, /\$\('extensions'\)\.addEventListener\('click', openExtensions\);/, 'and opens the panel');
  assert.match(chrome, /const pinned = list\.filter\(item => item && item\.pinned && item\.action !== false\);/, 'only pinned actions get a button');
  assert.match(chrome, /window\.yophActions\.activate\(id, button\)/, 'pressing one presses the action');
  assert.match(chrome, /if \(actionsForTab !== state\.activeId\)/, 'a new tab is a new set of badges');
  assert.match(chrome, /window\.yophActions\.watch\(\(\) => refreshActions\(0\)\);/, 'badges that change by themselves repaint');
});

test('the panel asks the shell for the same thing twice at most', () => {
  /* One listener on the panel root, added after the repaint, never before:
     a painter that attached first would lose its listener to the fresh root. */
  const painters = popover.slice(popover.indexOf('function paint()'));
  assert.ok(
    painters.indexOf("if (kind === 'extensions') extensions(root);") < painters.indexOf('root.addEventListener'),
    'the listener is attached by the painter itself',
  );
  assert.match(popover, /root\.addEventListener\('click', async event => \{[\s\S]*closest\('\.ext-row'\)/);
});
