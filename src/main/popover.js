/* Menus that hang over the page. A WebContentsView cannot paint over another
   view from underneath, so a dropdown that crosses the toolbar edge used to be
   cut off where the page began. Everything that opens below the chrome lives in
   this one small view instead, placed exactly where the menu is and no larger. */

import path from 'node:path';
import { RENDERER, PRELOAD_CHROME } from './paths.js';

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

export function createPopover({ electron, win, onInput }) {
  let view = null;
  let loading = null;
  let current = null;
  let rect = null;
  let open = false;
  let onClose = () => {};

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
    view.setVisible(false);
    win.contentView.addChildView(view);
    view.webContents.on('before-input-event', (event, input) => {
      if (!input || input.type !== 'keyDown') return;
      if (String(input.key || '').toLowerCase() === 'escape') {
        event.preventDefault();
        close();
        return;
      }
      close();
      if (onInput) onInput(event, input);
    });
    loading = view.webContents.loadFile(path.join(RENDERER, 'popover.html'));
    return view;
  }

  const clamp = next => placeRect(next, win.getContentSize());

  async function show(payload, anchor) {
    if (!anchor || win.isDestroyed()) return { ok: false };
    const node = ensure();
    await loading;
    if (win.isDestroyed()) return { ok: false };
    current = payload;
    rect = anchor;
    open = true;
    node.setVisible(false);
    node.setBounds(clamp({ ...anchor, height: Math.max(1, anchor.height || 0) }));
    node.webContents.send('yoph:popover', current);
    return { ok: true };
  }

  /** The renderer measures itself and reports back; only then is it shown, so
      a menu never appears at the wrong height and jumps. */
  function size(height) {
    if (!view || !open || !rect) return { ok: false };
    const next = clamp({ ...rect, height: Math.max(40, Number(height) || 40) });
    view.setBounds(next);
    view.setVisible(true);
    if (current && current.focus) view.webContents.focus();
    return { ok: true, bounds: next };
  }

  function update(patch) {
    if (!view || !open) return { ok: false };
    current = { ...current, ...patch };
    view.webContents.send('yoph:popover', current);
    return { ok: true };
  }

  function close() {
    if (!open) return { ok: true };
    open = false;
    current = null;
    if (view) {
      view.setVisible(false);
      view.webContents.send('yoph:popover', { kind: 'none' });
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
