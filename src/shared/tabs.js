/* The tab strip as data. The main process owns the WebContentsViews; this
   module owns the order, the selection and what to do when one closes. */

let counter = 0;

export function nextTabId() {
  counter += 1;
  return `t${counter}`;
}

export function resetIds(value = 0) {
  counter = value;
}

export function makeTab({ id = nextTabId(), url, title = '', pinned = false } = {}) {
  return {
    id,
    url: String(url || ''),
    title: String(title || ''),
    pinned: Boolean(pinned),
    loading: false,
    canGoBack: false,
    canGoForward: false,
    audible: false,
    zoom: 0,
  };
}

export function indexOf(tabs, id) {
  return tabs.findIndex(tab => tab.id === id);
}

export function find(tabs, id) {
  const index = indexOf(tabs, id);
  return index === -1 ? null : tabs[index];
}

export function active(tabs, activeId) {
  return find(tabs, activeId) || null;
}

/**
 * Insert a tab. A pinned tab is placed after the last pinned tab, so pins
 * always sit on the left like they do in Chrome.
 */
export function insert(tabs, tab, { index = null } = {}) {
  const list = tabs.slice();
  if (tab.pinned) {
    const lastPinned = list.map(item => item.pinned).lastIndexOf(true);
    const at = lastPinned === -1 ? 0 : lastPinned + 1;
    list.splice(at, 0, tab);
    return list;
  }
  const at = index == null || index < 0 || index > list.length ? list.length : index;
  list.splice(at, 0, tab);
  return list;
}

/**
 * Remove a tab and say which one should take its place: the next one to the
 * right, else the one to the left, else nothing.
 */
export function remove(tabs, id, activeId = null) {
  const index = indexOf(tabs, id);
  if (index === -1) return { tabs, nextActiveId: activeId };
  const list = tabs.slice(0, index).concat(tabs.slice(index + 1));
  if (activeId !== id) return { tabs: list, nextActiveId: activeId };
  const neighbour = list[index] || list[index - 1] || null;
  return { tabs: list, nextActiveId: neighbour ? neighbour.id : null };
}

export function move(tabs, from, to) {
  const index = indexOf(tabs, from);
  if (index === -1) return tabs;
  const target = Math.max(0, Math.min(tabs.length - 1, Number(to)));
  if (target === index) return tabs;
  const list = tabs.slice();
  const [tab] = list.splice(index, 1);
  list.splice(target, 0, tab);
  return list;
}

export function update(tabs, id, patch) {
  const index = indexOf(tabs, id);
  if (index === -1) return tabs;
  const list = tabs.slice();
  list[index] = { ...list[index], ...patch, id: list[index].id };
  return list;
}

/** Ctrl+Tab / Ctrl+Shift+Tab. */
export function step(tabs, activeId, direction = 1) {
  if (tabs.length === 0) return null;
  const index = indexOf(tabs, activeId);
  if (index === -1) return tabs[0].id;
  const next = (index + direction + tabs.length) % tabs.length;
  return tabs[next].id;
}

/** Ctrl+1 … Ctrl+8, Ctrl+9 means the last tab, as in Chrome. */
export function byNumber(tabs, number) {
  if (tabs.length === 0) return null;
  if (number === 9) return tabs[tabs.length - 1].id;
  const tab = tabs[number - 1];
  return tab ? tab.id : null;
}

/** What to hand the AI sidebar: the tab list without the internal noise. */
export function describe(tabs, activeId) {
  return tabs.map(tab => ({
    id: tab.id,
    title: tab.title || tab.url,
    url: tab.url,
    active: tab.id === activeId,
  }));
}
