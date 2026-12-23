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

const ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR42mM4IadBEmIY1TCqYfhqAAArUg4Q8CzRtwAAAABJRU5ErkJggg==';

const installed = () => ([
  { id: DARK, name: 'Dark Reader', description: 'Dark mode for every site', version: '4.9.1',
    icon: ICON, options: 'options.html', pinned: false, action: true },
  { id: UBLOCK, name: 'uBlock Origin', description: 'An efficient blocker', version: '1.60',
    icon: ICON, options: '', pinned: true, action: true },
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

/* `.row` buttons hold their words in a label span, the way the menus draw. */
const labelOf = node => {
  const label = node.children.find(child => child.className === 'label');
  return label ? label.textContent : '';
};
const menuRows = node => (node.querySelectorAll ? node.querySelectorAll('.row') : []);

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

test('the three dots ask for the row menu and leave the card where it is', async () => {
  const panel = mount();
  panel.draw({ kind: 'extensions', available: true, installed: installed() });
  await panel.settle();
  const row = rows(panel.body).find(item => item.dataset.id === UBLOCK);
  row.querySelectorAll('button').find(button => button.dataset.act === 'menu').click();
  await panel.settle();
  const call = panel.calls.find(entry => entry.type === 'extension.menu');
  assert.equal(call.payload.id, UBLOCK);
  assert.equal(
    panel.calls.some(entry => entry.type === 'popover.close'),
    false,
    'closing here is what made the menu disappear with the card',
  );
});

test('the row menu is drawn in the card, with every action the row has', async () => {
  const panel = mount();
  panel.draw({
    kind: 'extension-actions',
    row: { id: DARK, name: 'Dark Reader', version: '4.9.1', pinned: false, options: 'options.html', icon: 'data:image/png;base64,AAAA' },
  });
  await panel.settle();

  const labels = menuRows(panel.body).map(labelOf);
  assert.deepEqual(labels, ['Extension', 'Pin to toolbar', 'Options', 'Open store page', 'Remove from Yophuim']);
  const power = menuRows(panel.body)[0];
  assert.equal(power.getAttribute('aria-checked'), 'true', 'the switch shows the extension is on');
  const icon = panel.body.querySelectorAll('img').find(img => String(img.src).startsWith('data:'));
  assert.ok(icon, 'the extension keeps its own icon');
  const name = panel.body.querySelectorAll('.name')[0];
  assert.equal(name.textContent, 'Dark Reader');
});

test('the switch in a row menu turns the extension off and back on', async () => {
  const panel = mount();
  panel.draw({ kind: 'extension-actions', row: { id: DARK, name: 'Dark Reader', enabled: true } });
  await panel.settle();
  menuRows(panel.body)[0].click();
  await panel.settle();
  const off = panel.calls.find(entry => entry.type === 'extension.enable').payload;
  assert.equal(off.id, DARK);
  assert.equal(off.enabled, false);
  assert.equal(panel.calls.at(-1).type, 'extension.panel');

  const again = mount();
  again.draw({ kind: 'extension-actions', row: { id: DARK, name: 'Dark Reader', enabled: false } });
  await again.settle();
  const power = menuRows(again.body)[0];
  assert.equal(power.getAttribute('aria-checked'), 'false');
  power.click();
  await again.settle();
  const back = again.calls.find(entry => entry.type === 'extension.enable').payload;
  assert.equal(back.id, DARK);
  assert.equal(back.enabled, true);
});

test('a row menu offers Options only where there is a page to open', async () => {
  const panel = mount();
  panel.draw({ kind: 'extension-actions', row: { id: UBLOCK, name: 'uBlock Origin', version: '1.60', options: '' } });
  await panel.settle();
  const options = menuRows(panel.body).find(row => labelOf(row) === 'Options');
  assert.equal(options.disabled, true);
});

test('a pinned row menu unpins first, then returns to the list', async () => {
  const panel = mount();
  panel.draw({ kind: 'extension-actions', row: { id: DARK, name: 'Dark Reader', pinned: true } });
  await panel.settle();
  const pin = menuRows(panel.body).find(row => labelOf(row) === 'Unpin from toolbar');
  pin.click();
  await panel.settle();
  assert.equal(panel.calls.find(entry => entry.type === 'extension.pin').payload.pinned, false);
  assert.equal(panel.calls.at(-1).type, 'extension.panel', 'the list is drawn again from the shell');
});

test('the way back is the list, and removal asks the shell before anything goes', async () => {
  const panel = mount({ answer: type => (type === 'extension.remove' ? { ok: false, cancelled: true } : { ok: true }) });
  panel.draw({ kind: 'extension-actions', row: { id: DARK, name: 'Dark Reader' } });
  await panel.settle();

  const back = panel.body.querySelectorAll('button').find(button => button.dataset.act === 'back');
  back.click();
  await panel.settle();
  assert.equal(panel.calls.at(-1).type, 'extension.panel');

  const remove = menuRows(panel.body).find(row => labelOf(row) === 'Remove from Yophuim');
  remove.click();
  await panel.settle();
  const ask = panel.calls.find(entry => entry.type === 'extension.remove');
  assert.equal(ask.payload.id, DARK);
  assert.equal(
    panel.calls.filter(entry => entry.type === 'extension.panel').length,
    1,
    'a refusal leaves the card alone',
  );
});

test('the panel draws an icon the shell read, never an address it cannot load', async () => {
  const panel = mount();
  panel.draw({ kind: 'extensions', available: true, installed: installed() });
  await panel.settle();
  const sources = panel.body.querySelectorAll('img').map(img => String(img.src));
  assert.deepEqual(sources, installed().map(item => item.icon));
  assert.equal(
    sources.some(source => source.includes('chrome-extension://')),
    false,
    'a page of ours is not the extension, so that address never loads',
  );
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

test('a row that is switched off opens its menu instead of an action it does not have', async () => {
  const panel = mount();
  const list = installed();
  list[0] = { ...list[0], enabled: false };
  panel.draw({ kind: 'extensions', available: true, installed: list });
  await panel.settle();

  const row = rows(panel.body).find(item => item.dataset.id === DARK);
  assert.ok(row, 'the switched-off extension is still in the list');
  assert.equal(row.querySelector('.sub').textContent, 'Off');
  row.click();
  await panel.settle();
  assert.equal(panel.acted.length, 0, 'nothing to press on an extension that is off');
  assert.equal(panel.calls.at(-1).type, 'extension.menu');
  assert.equal(panel.calls.at(-1).payload.id, DARK);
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
