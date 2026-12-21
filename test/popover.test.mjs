import test from 'node:test';
import assert from 'node:assert/strict';
import { placeRect } from '../src/main/popover.js';

const WINDOW = [1280, 800];

test('a menu opens where it was asked for, inside the window', () => {
  assert.deepEqual(placeRect({ x: 40, y: 120, width: 268, height: 200 }, WINDOW), {
    x: 40, y: 120, width: 268, height: 200,
  });
});

test('a menu near the right edge is pulled in, not cut off', () => {
  const placed = placeRect({ x: 1200, y: 120, width: 268, height: 200 }, WINDOW);
  assert.equal(placed.x, 1280 - 268 - 8);
  assert.ok(placed.x + placed.width <= WINDOW[0]);
});

test('a menu that would hang off the bottom moves up', () => {
  const placed = placeRect({ x: 100, y: 700, width: 268, height: 300 }, WINDOW);
  assert.equal(placed.y, 800 - 300 - 8);
  assert.ok(placed.y + placed.height <= WINDOW[1]);
});

test('a menu never lands outside the window, however it is asked', () => {
  const placed = placeRect({ x: -50, y: -80, width: 268, height: 200 }, WINDOW);
  assert.deepEqual({ x: placed.x, y: placed.y }, { x: 8, y: 8 });
});

test('a menu taller than the window stays at the top', () => {
  const placed = placeRect({ x: 100, y: 300, width: 268, height: 2000 }, WINDOW);
  assert.equal(placed.y, 8);
});

test('a menu is told what to draw on the channel the preload forwards', async () => {
  const { createFakeElectron } = await import('./fakes/electron.mjs');
  const { createPopover } = await import('../src/main/popover.js');
  const fake = createFakeElectron();
  const win = new fake.FakeWindow({ width: 1280, height: 800 });
  const popover = createPopover({
    electron: fake.electron, win, onInput: () => {}, motion: () => 'reduced',
  });

  await popover.show({ kind: 'account', user: { name: 'Ada' } }, { x: 100, y: 40, width: 268, height: 28 });

  const view = win.contentView.children.at(-1);
  const message = view.webContents.sent.at(-1);
  assert.equal(message.channel, 'yoph:event', 'the preload only forwards this one');
  assert.equal(message.payload.type, 'popover');
  const sent = message.payload.payload;
  assert.equal(sent.kind, 'account');
  assert.deepEqual(sent.user, { name: 'Ada' });
  assert.equal(sent.motion, 'reduced', 'the menu is told whether to animate');
  assert.ok(Number.isFinite(sent.openedAt), 'and when it opened, so a redraw stays still');
  assert.equal(view.visible, false, 'the menu stays hidden until it reports its height');

  const sized = popover.size(220);
  assert.equal(sized.ok, true);
  assert.equal(view.visible, true);
  assert.equal(view.bounds.height, 220);

  popover.close();
  const closing = view.webContents.sent.at(-1);
  assert.equal(closing.channel, 'yoph:event');
  assert.deepEqual(closing.payload, { type: 'popover', payload: { kind: 'none' } });
});

test('a page that opened later does not cover the menu', async () => {
  const { createFakeElectron } = await import('./fakes/electron.mjs');
  const { createPopover } = await import('../src/main/popover.js');
  const fake = createFakeElectron();
  const win = new fake.FakeWindow({ width: 1280, height: 800 });
  const popover = createPopover({ electron: fake.electron, win, onInput: () => {} });

  await popover.show({ kind: 'account' }, { x: 100, y: 40, width: 268, height: 28 });
  const view = win.contentView.children.at(-1);

  const page = new fake.FakeView();
  win.contentView.addChildView(page);
  assert.equal(win.contentView.children.at(-1), page, 'a new page sits on top');

  await popover.show({ kind: 'account' }, { x: 100, y: 40, width: 268, height: 28 });
  assert.equal(win.contentView.children.at(-1), view, 'the menu comes back to the front');
  assert.equal(win.contentView.children.length, 2, 'and it is the same view, not a second one');
  popover.close();
});

test('keys pressed in the menu reach the fields, and only Escape closes it', async () => {
  const { createFakeElectron } = await import('./fakes/electron.mjs');
  const { createPopover } = await import('../src/main/popover.js');
  const fake = createFakeElectron();
  const win = new fake.FakeWindow({ width: 1280, height: 800 });
  const seen = [];
  const popover = createPopover({ electron: fake.electron, win, onInput: (event, input) => seen.push(input.key) });

  await popover.show({ kind: 'signin', focus: true }, { x: 100, y: 40, width: 268, height: 0 });
  const view = win.contentView.children.at(-1);
  const press = key => {
    const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    view.webContents.emit('before-input-event', event, { type: 'keyDown', key });
    return event;
  };

  press('Control');
  assert.equal(popover.isOpen(), true, 'Ctrl to paste leaves the menu where it is');
  press('v');
  assert.equal(popover.isOpen(), true);
  assert.deepEqual(seen, ['Control', 'v'], 'the chrome still sees the keys');

  const escape = press('Escape');
  assert.equal(escape.defaultPrevented, true);
  assert.equal(popover.isOpen(), false);
  assert.deepEqual(seen, ['Control', 'v'], 'Escape is the menu\'s own key');
  popover.close();
});

test('a menu whose renderer never reports still appears, measured by the shell', async () => {
  const { createFakeElectron } = await import('./fakes/electron.mjs');
  const { createPopover } = await import('../src/main/popover.js');
  const fake = createFakeElectron();
  const win = new fake.FakeWindow({ width: 1280, height: 800 });
  const popover = createPopover({ electron: fake.electron, win });

  const shown = popover.show({ kind: 'account' }, { x: 100, y: 40, width: 268, height: 28 });
  const view = win.contentView.children.at(-1);
  /* A view has no isVisible() of its own; the shell must remember that it has
     not sized this menu yet rather than ask. */
  view.webContents.executeJavaScript = () => Promise.resolve(412);
  await shown;
  await new Promise(resolve => setTimeout(resolve, 260));

  assert.equal(view.visible, true, 'a menu that never appears is worse than one measured late');
  assert.equal(view.bounds.height, 412);
  popover.close();
});
