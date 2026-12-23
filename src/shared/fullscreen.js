/* Full screen is the page and nothing else: the tab strip, the toolbar and the
   sidebar have no place on a screen that is being filled, whether the person
   asked for it or a page did. Electron owns the window's own full screen
   state; this file decides what a key means and whether the chrome belongs on
   screen. */

/* F11 is the browser key everywhere. A Mac also answers Ctrl+Cmd+F, the
   shortcut behind its Enter Full Screen item, and Fn+F11 on a keyboard whose
   media keys are on top arrives as F11 anyway. */
export function isFullscreenKey(input, platform = process.platform) {
  if (!input || input.type !== 'keyDown') return false;
  const key = String(input.key || '').toLowerCase();
  if (key === 'f11') return true;
  return platform === 'darwin'
    && key === 'f'
    && Boolean(input.control)
    && Boolean(input.meta)
    && !input.alt
    && !input.shift;
}

/* The chrome is drawn only when nothing is filling the screen: our own full
   screen, or a page that asked for one and holds it until it lets go. */
export function chromeHiddenFor({ windowFullscreen, pageFullscreen } = {}) {
  return Boolean(windowFullscreen || pageFullscreen);
}
