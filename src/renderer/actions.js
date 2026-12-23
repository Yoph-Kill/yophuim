/* Extension action buttons, in the two places they are drawn: the toolbar's
   pinned row and the panel's list. Both need the same three answers - what an
   action looks like right now, which tab it belongs to, and what pressing it
   does - so both ask here.

   The library that runs extensions keeps that state per tab (a badge can count
   unread items in one tab only), which is why a press carries the tab id it was
   drawn for and a rectangle for the popup to hang from. */

(() => {
  let cached = { tabId: -1, actions: new Map(), at: 0 };

  const look = (action, tabId) => {
    const perTab = (action && action.tabs && action.tabs[tabId]) || {};
    return {
      title: String(perTab.title || action.title || ''),
      badge: String(perTab.badgeText || action.badgeText || ''),
      badgeColour: perTab.badgeBackgroundColor || action.badgeBackgroundColor || '',
      popup: perTab.popup !== undefined ? perTab.popup : action.popup,
    };
  };

  const api = {
    /** The action state for this window, or an empty map on a shell that has
        no extensions in it. */
    async state() {
      const hint = window.yoph.extensions ? await window.yoph.extensions.state() : null;
      const actions = new Map();
      if (hint && Array.isArray(hint.actions)) {
        for (const action of hint.actions) actions.set(String(action.id || ''), action);
      }
      cached = {
        tabId: hint && typeof hint.activeTabId === 'number' ? hint.activeTabId : -1,
        actions,
        at: Date.now(),
      };
      return cached;
    },
    tabId: () => cached.tabId,
    /** One action's current look, for a button that is already on screen. */
    look: id => look(cached.actions.get(String(id || '')), cached.tabId),
    has: id => cached.actions.has(String(id || '')),
    /** The icon the library serves for this extension in this tab. */
    icon: (id, size = 32) => `crx://extension-icon/${encodeURIComponent(String(id))}/${size}/2`
      + `?tabId=${cached.tabId}&partition=_self`,
    /** Press an action: the library opens its popup, or sends onClicked. */
    activate(id, node) {
      if (!window.yoph.extensions) return null;
      const box = node && node.getBoundingClientRect
        ? node.getBoundingClientRect()
        : { left: 8, top: 8, width: 16, height: 16 };
      return window.yoph.extensions.activate({
        eventType: 'click',
        extensionId: String(id || ''),
        tabId: cached.tabId,
        anchorRect: {
          x: Math.round(box.left),
          y: Math.round(box.top),
          width: Math.round(box.width),
          height: Math.round(box.height),
        },
        alignment: 'bottom right',
      });
    },
    /** Redraw whenever an extension changes its own badge or title. */
    watch: listener => {
      if (!window.yoph.extensions) return () => {};
      window.yoph.extensions.watch();
      return window.yoph.extensions.onUpdate(listener);
    },
  };

  window.yophActions = api;
})();
