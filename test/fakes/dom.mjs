/* Just enough DOM to run the menu renderer in Node: elements that remember
   their children, their classes, their data attributes and their listeners,
   and a click that bubbles to the root the way a browser's does. */

export class FakeNode {
  constructor(tag = 'div') {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parent = null;
    this.dataset = {};
    this.attributes = {};
    this.listeners = new Map();
    this.className = '';
    this.textContent = '';
    this.hidden = false;
    this.value = '';
    this.style = {};
  }

  set innerHTML(markup) { this.html = String(markup); }

  /** The same four methods the renderer uses, over the className string. */
  get classList() {
    const node = this;
    const parts = () => String(node.className || '').split(/\s+/).filter(Boolean);
    const set = list => { node.className = [...new Set(list)].join(' '); };
    return {
      add: (...names) => set([...parts(), ...names]),
      remove: (...names) => set(parts().filter(name => !names.includes(name))),
      contains: name => parts().includes(name),
      toggle: (name, force) => {
        const on = force === undefined ? !parts().includes(name) : Boolean(force);
        set(on ? [...parts(), name] : parts().filter(part => part !== name));
        return on;
      },
    };
  }

  append(...nodes) {
    for (const node of nodes) {
      if (typeof node === 'string') {
        const text = new FakeNode('#text');
        text.textContent = node;
        node = text;
      }
      node.parent = this;
      this.children.push(node);
    }
  }

  setAttribute(name, value) { this.attributes[name] = String(value); }

  getAttribute(name) { return this.attributes[name] ?? null; }

  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(handler);
  }

  cloneNode() {
    const copy = new FakeNode(this.tagName);
    copy.id = this.id;
    copy.className = this.className;
    return copy;
  }

  replaceWith(node) {
    if (!this.parent) return;
    const at = this.parent.children.indexOf(this);
    if (at === -1) return;
    node.parent = this.parent;
    this.parent.children[at] = node;
    this.parent = null;
  }

  getBoundingClientRect() {
    return { height: 120, width: 268, top: 0, left: 0 };
  }

  focus() {}
  select() {}

  matches(selector) {
    const attr = selector.match(/^(\w+)\[([\w-]+)\]$/);
    if (attr) {
      const name = attr[2].startsWith('data-') ? attr[2].slice(5) : attr[2];
      return this.tagName === attr[1].toUpperCase() && this.dataset[name] !== undefined;
    }
    if (selector.startsWith('.')) return this.className.split(/\s+/).includes(selector.slice(1));
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    return this.tagName === selector.toUpperCase();
  }

  closest(selector) {
    let node = this;
    while (node) {
      if (node.matches && node.matches(selector)) return node;
      node = node.parent;
    }
    return null;
  }

  querySelector(selector) {
    for (const child of this.children) {
      if (child.matches && child.matches(selector)) return child;
      const found = child.querySelector ? child.querySelector(selector) : null;
      if (found) return found;
    }
    return null;
  }

  querySelectorAll(selector) {
    const found = [];
    for (const child of this.children) {
      if (child.matches && child.matches(selector)) found.push(child);
      if (child.querySelectorAll) found.push(...child.querySelectorAll(selector));
    }
    return found;
  }

  /** A click on this node, bubbling to the root: every listener on the way up
      runs, which is exactly how a stray listener shows itself. */
  click() {
    const event = {
      target: this,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
    };
    let node = this;
    while (node) {
      for (const handler of node.listeners.get('click') || []) handler(event);
      node = node.parent;
    }
    return event;
  }
}

export function createDocument() {
  const body = new FakeNode('body');
  const root = new FakeNode('main');
  root.id = 'pop';
  root.className = 'pop';
  body.append(root);
  const documentElement = new FakeNode('html');
  return {
    document: {
      body,
      documentElement,
      getElementById: id => body.querySelector('#' + id),
      createElement: tag => new FakeNode(tag),
    },
    root,
    body,
    documentElement,
  };
}
