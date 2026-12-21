/* Menus that hang over the page. A WebContentsView cannot paint over another
   view from underneath, so a dropdown that crosses the toolbar edge used to be
   cut off where the page began. Everything that opens below the chrome lives in
   this one small view instead, placed exactly where the menu is and no larger. */

import path from 'node:path';
import { RENDERER, PRELOAD_CHROME } from './paths.js';
import { EVENT } from './ipc.js';

/** Where a menu of this size goes when it is asked for at an edge of the
    window: inside the window, with an 8px margin, never off the screen. */
export function placeRect(next, [width, height], margin = 8) {
  const x = Math.min(Math.max(margin, next.x), Math.max(margin, width - next.width - margin));
  const y = Math.min(Math.max(margin, next.y), Math.max(margin, height - next.height - margin));
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(next.width),
    height: Math.round(next.height),
  };
}

export function createPopover({ electron, win, onInput, motion }) {
  let view = null;
  let loading = null;
  let current = null;
  let rect = null;
  let open = false;
  let sized = false;
  let sequence = 0;
  let onClose = () => {};

  /* The menu is told what to draw on the same channel the chrome uses for
     events, so the preload stays a two-channel bridge. */
  const tell = payload => {
    if (!view || view.webContents.isDestroyed()) return;
    view.webContents.send(EVENT, { type: 'popover', payload });
  };

  function ensure() {
    if (view) return view;
    view = new electron.WebContentsView({
      webPreferences: {
        preload: PRELOAD_CHROME,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    });
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    /* A transparent surface lets the rounded corners show the page behind.
       A shell that ignores it paints the menu's own colour, which is still
       readable, so this is decoration and may fail quietly. */
    try { view.setBackgroundColor('#00000000'); } catch { /* older shells */ }
    /* A hidden view is a throttled page: timers slow down and animation
       frames stop. The menu has to be able to measure itself before it is
       shown, so the throttle is off for this one small surface. */
    try { view.webContents.setBackgroundThrottling(false); } catch { /* older shells */ }
    view.setVisible(false);
    win.contentView.addChildView(view);
    view.webContents.on('before-input-event', (event, input) => {
      if (!input || input.type !== 'keyDown') return;
      if (String(input.key || '').toLowerCase() === 'escape') {
        event.preventDefault();
        close();
        return;
      }
      /* Every other key belongs to whatever is in the menu: Ctrl+V pastes
         into a password field, Tab moves between them. The shortcuts the
         chrome owns (Ctrl+T, Ctrl+W, …) still work, because the same handler
         sees them here. */
      if (onInput) onInput(event, input);
    });
    loading = view.webContents.loadFile(path.join(RENDERER, 'popover.html'));
    return view;
  }

  const clamp = next => placeRect(next, win.getContentSize());

  /** The renderer measures itself; if it cannot, this does. A menu that
      never appears is worse than one measured a frame late. */
  async function measureHere() {
    if (!view || !open || sized) return;
    try {
      const height = await view.webContents.executeJavaScript(
        '(() => { const pop = document.getElementById("pop") || document.body;'
        + ' return Math.max(pop.getBoundingClientRect().height, pop.scrollHeight || 0); })()',
        true,
      );
      if (Number.isFinite(height) && height > 0) size(height);
    } catch { /* the menu has gone away */ }
  }

  async function show(payload, anchor) {
    if (!anchor || win.isDestroyed()) return { ok: false };
    const node = ensure();
    await loading;
    if (win.isDestroyed()) return { ok: false };
    /* Every menu carries the answer to "should this move?", so the menu page
       can calm itself without asking the shell a second time; and the moment
       it opened, so the page can tell a fresh menu from a redraw of the one
       already on screen. */
    current = {
      ...payload,
      motion: typeof motion === 'function' ? motion() : 'full',
      openedAt: Date.now(),
    };
    rect = anchor;
    open = true;
    sized = false;
    const token = ++sequence;
    node.setVisible(false);
    /* A page that opened after this menu was built sits above it: adding the
       view again moves it back to the front, where a menu belongs. */
    try { win.contentView.addChildView(node); } catch { /* the window is going */ }
    node.setBounds(clamp({ ...anchor, height: Math.max(1, anchor.height || 0) }));
    tell(current);
    setTimeout(() => { if (open && token === sequence) measureHere(); }, 150);
    return { ok: true };
  }

  /** The renderer measures itself and reports back; only then is it shown, so
      a menu never appears at the wrong height and jumps. A list longer than the
      window is capped here and scrolls inside the card, or its last rows would
      sit below the window with no way to reach them. */
  function size(height) {
    if (!view || !open || !rect) return { ok: false };
    const [, windowHeight] = win.getContentSize();
    const room = Math.max(160, windowHeight - 16);
    const next = clamp({ ...rect, height: Math.min(Math.max(40, Number(height) || 40), room) });
    sized = true;
    view.setBounds(next);
    view.setVisible(true);
    if (current && current.focus) view.webContents.focus();
    return { ok: true, bounds: next };
  }

  function update(patch) {
    if (!view || !open) return { ok: false };
    current = { ...current, ...patch };
    tell(current);
    return { ok: true };
  }

  function close() {
    if (!open) return { ok: true };
    open = false;
    sized = false;
    current = null;
    sequence += 1;
    if (view) {
      view.setVisible(false);
      tell({ kind: 'none' });
    }
    onClose();
    return { ok: true };
  }

  return {
    show,
    size,
    update,
    close,
    state: () => current,
    isOpen: () => open,
    /** The chrome moves on its own (a tab switched, the window resized). */
    onClose(listener) {
      onClose = listener;
    },
    destroy() {
      if (!view) return;
      try { win.contentView.removeChildView(view); } catch { /* already gone */ }
      try { view.webContents.close(); } catch { /* already gone */ }
      view = null;
      open = false;
    },
  };
}
