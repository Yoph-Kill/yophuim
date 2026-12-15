import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../src/preload/page.cjs', import.meta.url), 'utf8');

/* A small DOM with the selectors the preload uses. It is deliberately
   independent of the menu renderer's fake: this one needs form order and
   input types, not classes and clicks. */
class Node {
  constructor(tag, attrs = {}, text = '') {
    this.tagName = tag.toUpperCase();
    this.attributes = { ...attrs };
    this.children = [];
    this.parent = null;
    this.listeners = new Map();
    this.value = attrs.value || '';
    this.type = attrs.type !== undefined ? String(attrs.type) : (this.tagName === 'INPUT' ? 'text' : undefined);
    this.name = attrs.name || '';
    this.id = attrs.id || '';
    this.disabled = Boolean(attrs.disabled);
    this.readOnly = Boolean(attrs.readOnly);
    this.hidden = Boolean(attrs.hidden);
    this.textContent = text;
    this.form = null;
  }

  append(...nodes) {
    for (const node of nodes) {
      const child = typeof node === 'string' ? new Node('#text', {}, node) : node;
      child.parent = this;
      child.form = this.tagName === 'FORM' ? this : this.form;
      this.children.push(child);
    }
    return this;
  }

  get parentElement() { return this.parent; }
  get nodeValue() { return this.tagName === '#TEXT' ? this.textContent : null; }
  set nodeValue(value) { if (this.tagName === '#TEXT') this.textContent = String(value); }
  get lang() { return this.attributes.lang || ''; }
  set lang(value) { this.attributes.lang = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  setAttribute(name, value) { this.attributes[name] = String(value); }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }

  dispatchEvent(event) {
    for (const fn of this.listeners.get(event.type) || []) fn(event);
  }

  get innerText() {
    const own = this.tagName === '#TEXT' ? this.textContent : '';
    return [own, ...this.children.map(child => child.innerText)]
      .join(' ').replace(/\s+/g, ' ').trim();
  }

  matches(selector) {
    if (selector.trim() === '*') return true;
    return selector.split(',').some(part => {
      const match = part.trim().match(/^([a-z0-9]+)?(?:\[([\w-]+)(?:="([^"]*)")?\])?$/i);
      if (!match) return false;
      const [, tag, attr, value] = match;
      if (tag && this.tagName !== tag.toUpperCase()) return false;
      if (attr) {
        const actual = this.getAttribute(attr);
        if (actual == null) return false;
        if (value !== undefined && actual !== value) return false;
      }
      return true;
    });
  }

  querySelectorAll(selector) {
    const found = [];
    const walk = node => {
      for (const child of node.children) {
        if (child.matches(selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  createTreeWalker(root, _what, filter) {
    const nodes = [];
    const walk = node => {
      for (const child of node.children) {
        if (child.tagName === '#TEXT') nodes.push(child);
        walk(child);
      }
    };
    walk(root);
    let at = 0;
    return {
      nextNode() {
        while (at < nodes.length) {
          const node = nodes[at++];
          if (!filter || filter.acceptNode(node) === 1) return node;
        }
        return null;
      },
    };
  }

  closest(selector) {
    let node = this;
    while (node) {
      if (node.matches && node.matches(selector)) return node;
      node = node.parent;
    }
    return null;
  }

  get root() {
    let node = this;
    while (node.parent) node = node.parent;
    return node;
  }

  compareDocumentPosition(other) {
    const order = [];
    const walk = node => { order.push(node); for (const child of node.children) walk(child); };
    walk(this.root);
    return order.indexOf(other) > order.indexOf(this) ? 4 : 2;
  }

  getBoundingClientRect() { return { width: 20, height: 20 }; }
  focus() {}
  select() {}
}

function buildPage({ pathname = '/login', title = 'Sign in', fields = [], buttons = [], headings = [], text = '', links = [], headerSearch = false } = {}) {
  const html = new Node('html');
  const body = new Node('body');
  if (headerSearch) {
    const header = new Node('header');
    const searchForm = new Node('form');
    searchForm.append(new Node('input', { type: 'text', name: 'q', placeholder: 'Search' }));
    searchForm.append(new Node('button', { type: 'submit' }, 'Search'));
    header.append(searchForm);
    body.append(header);
  }
  const form = new Node('form');
  for (const heading of headings) form.append(new Node('h1', {}, heading));
  if (text) {
    const paragraph = new Node('p');
    paragraph.append(text);
    form.append(paragraph);
  }
  const inputs = fields.map(spec => {
    const input = new Node('input', spec);
    form.append(input);
    return input;
  });
  const buttonNodes = buttons.map(spec => {
    const button = new Node(spec.tag || 'button', spec, spec.text || '');
    form.append(button);
    return button;
  });
  for (const link of links) form.append(new Node('a', {}, link));
  body.append(form);
  html.append(body);

  const document = {
    title,
    pathname,
    readyState: 'complete',
    body,
    documentElement: html,
    createTreeWalker: (...args) => html.createTreeWalker(...args),
    listeners: new Map(),
    cookie: '',
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    querySelectorAll(selector) { return html.querySelectorAll(selector); },
  };
  const window = {
    top: null,
    opener: undefined,
    addEventListener() {},
    getComputedStyle: node => ({
      display: node.hidden ? 'none' : 'block',
      visibility: 'visible',
      opacity: '1',
    }),
  };
  window.top = window;
  return { document, window, form, inputs, buttons: buttonNodes };
}

function runPage(page, lookup = null, options = {}) {
  const sent = [];
  const calls = [];
  const observers = [];
  const listeners = new Map();
  const ipcRenderer = {
    sendSync: () => null,
    send: (type, payload) => sent.push({ type, payload }),
    invoke: async (type, payload) => {
      calls.push({ type, payload });
      if (type === 'yoph:translate-text' && options.translate) return options.translate(payload);
      return lookup ? { ok: true, credentials: lookup } : { ok: false, credentials: null };
    },
    on: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeListener: () => {},
  };
  const context = {
    require: name => (name === 'electron'
      ? { contextBridge: { exposeInMainWorld() {} }, ipcRenderer }
      : {}),
    window: page.window,
    document: page.document,
    location: {
      protocol: 'https:',
      href: 'https://example.com' + page.document.pathname,
      origin: 'https://example.com',
      pathname: page.document.pathname,
      search: '',
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; observers.push(this); }
      observe(_target, settings) { this.settings = settings; }
      disconnect() {}
      trigger(records = []) { this.callback(records); }
    },
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    Event: class { constructor(type, opts = {}) { this.type = type; this.bubbles = opts.bubbles; } },
    setTimeout: options.syncTimers
      ? (fn => { fn(); return { unref() {} }; })
      : (() => ({ unref() {} })),
    clearTimeout: () => {},
    console,
  };
  vm.runInNewContext(source, context);
  const emit = (type, payload) => {
    for (const fn of listeners.get(type) || []) fn({}, payload);
  };
  return { sent, calls, document: page.document, form: page.form, inputs: page.inputs, buttons: page.buttons, observers, emit };
}

const settle = async () => {
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
};

function fire(document, type, event) {
  for (const fn of document.listeners.get(type) || []) fn(event);
}

test('a single-page login fills the username and the password', async () => {
  const page = buildPage({
    fields: [
      { type: 'text', name: 'username', autocomplete: 'username' },
      { type: 'password', name: 'password', autocomplete: 'current-password' },
    ],
    buttons: [{ type: 'submit', text: 'Sign in' }],
  });
  runPage(page, { username: 'ada', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, 'ada');
  assert.equal(page.inputs[1].value, 'hunter2');
});

test('a username-first step fills the username and remembers it on submit', async () => {
  const page = buildPage({
    fields: [{ type: 'email', name: 'email', autocomplete: 'username' }],
    buttons: [{ type: 'submit', text: 'Next' }],
  });
  const run = runPage(page, { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, 'ada@example.com');

  fire(run.document, 'submit', { target: page.form, preventDefault() {} });
  assert.equal(run.sent.length, 1);
  assert.equal(run.sent[0].type, 'yoph:pm-username');
  assert.equal(run.sent[0].payload.username, 'ada@example.com');
});

test('a password-only second step fills the password and captures it', async () => {
  const page = buildPage({
    pathname: '/login/password',
    fields: [{ type: 'password', name: 'password', autocomplete: 'current-password' }],
    buttons: [{ type: 'submit', text: 'Sign in' }],
    links: ['Forgot password?'],
  });
  const run = runPage(page, { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, 'hunter2');

  fire(run.document, 'submit', { target: page.form, preventDefault() {} });
  assert.equal(run.sent.length, 1);
  assert.equal(run.sent[0].type, 'yoph:pm-capture');
  assert.equal(run.sent[0].payload.username, '');
  assert.equal(run.sent[0].payload.password, 'hunter2');
});

test('a sign-up form is not filled or captured', async () => {
  const page = buildPage({
    pathname: '/signup',
    title: 'Create your account',
    fields: [
      { type: 'text', name: 'username' },
      { type: 'password', name: 'password', autocomplete: 'new-password' },
    ],
    buttons: [{ type: 'submit', text: 'Create account' }],
  });
  const run = runPage(page, { username: 'ada', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, '');
  assert.equal(page.inputs[1].value, '');
  fire(run.document, 'submit', { target: page.form, preventDefault() {} });
  assert.equal(run.sent.length, 0);
});

test('a password reset form is not filled or captured', async () => {
  const page = buildPage({
    pathname: '/reset-password',
    title: 'Reset password',
    fields: [{ type: 'password', name: 'password' }],
    buttons: [{ type: 'submit', text: 'Reset password' }],
    headings: ['Reset password'],
  });
  const run = runPage(page, { username: 'ada', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, '');
  fire(run.document, 'submit', { target: page.form, preventDefault() {} });
  assert.equal(run.sent.length, 0);
});

test('a username reset page is not filled or remembered', async () => {
  const page = buildPage({
    pathname: '/forgot-password',
    title: 'Reset password',
    fields: [{ type: 'email', name: 'email' }],
    buttons: [{ type: 'submit', text: 'Send reset link' }],
  });
  const run = runPage(page, { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, '');
  fire(run.document, 'submit', { target: page.form, preventDefault() {} });
  assert.equal(run.sent.length, 0);
});

test('a newsletter form is not remembered as a login', async () => {
  const page = buildPage({
    pathname: '/blog',
    title: 'Blog',
    fields: [{ type: 'email', name: 'email' }],
    buttons: [{ type: 'submit', text: 'Subscribe' }],
  });
  const run = runPage(page, { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, '');
  fire(run.document, 'submit', { target: page.form, preventDefault() {} });
  assert.equal(run.sent.length, 0);
});

test('a login form with a forgot-password link still fills', async () => {
  const page = buildPage({
    fields: [
      { type: 'email', name: 'email', autocomplete: 'username' },
      { type: 'password', name: 'password', autocomplete: 'current-password' },
    ],
    buttons: [{ type: 'submit', text: 'Sign in' }],
    links: ['Forgot password?'],
  });
  runPage(page, { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, 'ada@example.com');
  assert.equal(page.inputs[1].value, 'hunter2');
});

test('a sign-up form without autocomplete is not filled', async () => {
  const page = buildPage({
    pathname: '/signup',
    title: 'Create your account',
    fields: [
      { type: 'text', name: 'username' },
      { type: 'password', name: 'password' },
    ],
    buttons: [{ type: 'submit', text: 'Create account' }],
  });
  runPage(page, { username: 'ada', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, '');
  assert.equal(page.inputs[1].value, '');
});


test('a header search box does not hide the username step', async () => {
  const page = buildPage({
    headerSearch: true,
    fields: [{ type: 'email', name: 'email', autocomplete: 'username' }],
    buttons: [{ type: 'submit', text: 'Next' }],
  });
  runPage(page, { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, 'ada@example.com');
});

test('a username step with a hidden password input still fills', async () => {
  const page = buildPage({
    fields: [
      { type: 'email', name: 'email', autocomplete: 'username' },
      { type: 'password', name: 'password', hidden: true },
    ],
    buttons: [{ type: 'submit', text: 'Continue' }],
  });
  runPage(page, { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, 'ada@example.com');
});

test('a create-account button beside the login does not hide the username step', async () => {
  const page = buildPage({
    fields: [{ type: 'email', name: 'email', autocomplete: 'username' }],
    buttons: [
      { type: 'submit', text: 'Continue' },
      { type: 'button', text: 'Create account' },
    ],
  });
  runPage(page, { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, 'ada@example.com');
});

test('a username and password drawn in separate wrappers still fill together', async () => {
  const html = new Node('html');
  const body = new Node('body');
  const left = new Node('div');
  const username = new Node('input', { type: 'email', name: 'email', autocomplete: 'username' });
  left.append(username);
  const right = new Node('div');
  const password = new Node('input', { type: 'password', name: 'password', autocomplete: 'current-password' });
  right.append(password);
  body.append(left, right);
  html.append(body);

  const document = {
    title: 'Sign in',
    pathname: '/',
    readyState: 'complete',
    body,
    documentElement: html,
    listeners: new Map(),
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    querySelectorAll(selector) { return html.querySelectorAll(selector); },
  };
  const window = {
    top: null,
    addEventListener() {},
    getComputedStyle: node => ({ display: node.hidden ? 'none' : 'block', visibility: 'visible', opacity: '1' }),
  };
  window.top = window;
  runPage({ document, window, form: null, inputs: [username, password], buttons: [] },
    { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(username.value, 'ada@example.com');
  assert.equal(password.value, 'hunter2');
});

test('a read-only password field is still filled', async () => {
  const page = buildPage({
    fields: [
      { type: 'text', name: 'username', autocomplete: 'username' },
      { type: 'password', name: 'password', autocomplete: 'current-password', readOnly: true },
    ],
    buttons: [{ type: 'submit', text: 'Sign in' }],
  });
  runPage(page, { username: 'ada', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, 'ada');
  assert.equal(page.inputs[1].value, 'hunter2');
});

test('one unlabelled text field on a login page is treated as the username', async () => {
  const page = buildPage({
    pathname: '/login',
    title: 'Sign in',
    fields: [{ type: 'text', name: 'field1' }],
    buttons: [{ type: 'submit', text: '' }],
  });
  runPage(page, { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, 'ada@example.com');
});


test('a Google-style identifier step ignores its hidden password and challenge field', async () => {
  const page = buildPage({
    pathname: '/v3/signin/identifier',
    title: 'Sign in - Google Accounts',
    fields: [
      { type: 'text', name: 'identifier', id: 'identifierId', autocomplete: 'username webauthn', 'aria-label': 'Email or phone' },
      { type: 'password', name: 'hiddenPassword', 'aria-hidden': 'true' },
      { type: 'text', name: 'ca', id: 'ca', 'aria-label': 'Type the text you hear or see' },
    ],
    buttons: [{ type: 'submit', text: 'Next' }],
  });
  runPage(page, { username: 'ada@gmail.com', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, 'ada@gmail.com');
  assert.equal(page.inputs[1].value, '');
  assert.equal(page.inputs[2].value, '');
});

test('a password step with a hidden password input still fills the real one', async () => {
  const page = buildPage({
    pathname: '/login/password',
    title: 'Sign in',
    fields: [
      { type: 'password', name: 'hiddenPassword', 'aria-hidden': 'true' },
      { type: 'password', name: 'Passwd', autocomplete: 'current-password' },
    ],
    buttons: [{ type: 'submit', text: 'Sign in' }],
  });
  runPage(page, { username: 'ada@gmail.com', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, '');
  assert.equal(page.inputs[1].value, 'hunter2');
});

test('an unlabelled extra text field does not hide a clear username field', async () => {
  const page = buildPage({
    pathname: '/login',
    title: 'Sign in',
    fields: [
      { type: 'text', name: 'identifier', autocomplete: 'username' },
      { type: 'text', name: 'extra', placeholder: 'Optional' },
    ],
    buttons: [{ type: 'submit', text: 'Continue' }],
  });
  runPage(page, { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, 'ada@example.com');
  assert.equal(page.inputs[1].value, '');
});

test('a login form drawn after load is filled when it appears', async () => {
  const page = buildPage({ fields: [], buttons: [] });
  const run = runPage(page, { username: 'ada@example.com', password: 'hunter2' }, { syncTimers: true });
  await settle();
  assert.equal(run.calls.length, 0);

  const username = new Node('input', { type: 'text', name: 'username', autocomplete: 'username' });
  const password = new Node('input', { type: 'password', name: 'password', autocomplete: 'current-password' });
  page.form.append(username, password);
  run.observers[0].trigger();
  await settle();
  assert.equal(username.value, 'ada@example.com');
  assert.equal(password.value, 'hunter2');
});

test('an "Email address" label is a username, not a postal address', async () => {
  const page = buildPage({
    fields: [
      { type: 'email', id: 'email', name: 'email' },
      { type: 'password', name: 'password', autocomplete: 'current-password' },
    ],
    buttons: [{ type: 'submit', text: 'Sign in' }],
  });
  const label = new Node('label', { for: 'email' }, 'Email address');
  label.parent = page.form;
  label.form = page.form;
  page.form.children.unshift(label);

  runPage(page, { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, 'ada@example.com');
  assert.equal(page.inputs[1].value, 'hunter2');
});

test('fields inside an open shadow root are found and filled', async () => {
  const page = buildPage({ fields: [], buttons: [] });
  const host = new Node('div');
  page.form.append(host);
  const shadow = new Node('#shadow-root');
  host.append(shadow);
  host.shadowRoot = shadow;
  const username = new Node('input', { type: 'text', name: 'username', autocomplete: 'username' });
  const password = new Node('input', { type: 'password', name: 'password', autocomplete: 'current-password' });
  shadow.append(username, password, new Node('button', { type: 'submit' }, 'Sign in'));

  runPage(page, { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(username.value, 'ada@example.com');
  assert.equal(password.value, 'hunter2');
});

test('two password fields use the one marked current-password', async () => {
  const page = buildPage({
    fields: [
      { type: 'text', name: 'username', autocomplete: 'username' },
      { type: 'password', name: 'new', autocomplete: 'new-password' },
      { type: 'password', name: 'current', autocomplete: 'current-password' },
    ],
    buttons: [{ type: 'submit', text: 'Sign in' }],
  });
  runPage(page, { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, 'ada@example.com');
  assert.equal(page.inputs[1].value, '');
  assert.equal(page.inputs[2].value, 'hunter2');
});

test('a username field marked username fills without a login title or button', async () => {
  const page = buildPage({
    pathname: '/',
    title: 'Welcome',
    fields: [{ type: 'text', name: 'login', autocomplete: 'username' }],
    buttons: [],
  });
  runPage(page, { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, 'ada@example.com');
});

test('a newsletter email field is not filled just because it is an email', async () => {
  const page = buildPage({
    pathname: '/blog',
    title: 'Blog',
    fields: [{ type: 'email', name: 'email', autocomplete: 'email' }],
    buttons: [{ type: 'submit', text: 'Subscribe' }],
  });
  runPage(page, { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, '');
});

test('a current-password field fills even when the page title says nothing', async () => {
  const page = buildPage({
    pathname: '/',
    title: 'Welcome',
    fields: [{ type: 'password', name: 'password', autocomplete: 'current-password' }],
    buttons: [],
  });
  runPage(page, { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, 'hunter2');
});

test('a login form with a "new account" heading still fills', async () => {
  const page = buildPage({
    pathname: '/login',
    title: 'Netflix',
    headings: ['Enter your info to sign in', 'Or get started with a new account.'],
    fields: [
      { type: 'text', name: 'userLoginId', autocomplete: 'email' },
      { type: 'password', name: 'password', autocomplete: 'password' },
    ],
    buttons: [{ type: 'submit', text: 'Continue' }],
  });
  runPage(page, { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, 'ada@example.com');
  assert.equal(page.inputs[1].value, 'hunter2');
});

test('a sign-up button beside the primary continue button does not block a username step', async () => {
  const page = buildPage({
    pathname: '/login',
    title: 'Log In',
    fields: [{ type: 'text', id: 'login-username', autocomplete: 'username' }],
    buttons: [
      { type: 'submit', text: 'Continue' },
      { type: 'submit', text: 'Continue with Google' },
      { type: 'submit', text: "Don't have an account? Sign up" },
    ],
  });
  runPage(page, { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, 'ada@example.com');
});

test('a sign-in form inside a subframe is filled', async () => {
  const page = buildPage({
    fields: [
      { type: 'text', name: 'username', autocomplete: 'username' },
      { type: 'password', name: 'password', autocomplete: 'current-password' },
    ],
    buttons: [{ type: 'submit', text: 'Sign in' }],
  });
  page.window.top = { different: true };
  runPage(page, { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, 'ada@example.com');
  assert.equal(page.inputs[1].value, 'hunter2');
});

test('two sign-in forms on one page are both filled', async () => {
  const html = new Node('html');
  const body = new Node('body');
  const forms = [];
  const inputs = [];
  for (const id of ['header', 'main']) {
    const form = new Node('form');
    const username = new Node('input', { type: 'text', name: 'username', id: 'u-' + id, autocomplete: 'username' });
    const password = new Node('input', { type: 'password', name: 'password', id: 'p-' + id, autocomplete: 'current-password' });
    form.append(username, password, new Node('button', { type: 'submit' }, 'Sign in'));
    body.append(form);
    forms.push(form);
    inputs.push(username, password);
  }
  html.append(body);
  const document = {
    title: 'Log in',
    pathname: '/login',
    readyState: 'complete',
    body,
    documentElement: html,
    listeners: new Map(),
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    querySelectorAll(selector) { return html.querySelectorAll(selector); },
  };
  const window = {
    top: null,
    opener: undefined,
    addEventListener() {},
    getComputedStyle: node => ({
      display: node.hidden ? 'none' : 'block',
      visibility: 'visible',
      opacity: '1',
    }),
  };
  window.top = window;
  runPage({ document, window, form: forms[0], inputs, buttons: [] },
    { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(inputs[0].value, 'ada@example.com');
  assert.equal(inputs[1].value, 'hunter2');
  assert.equal(inputs[2].value, 'ada@example.com');
  assert.equal(inputs[3].value, 'hunter2');
});

test('submitting the second of two forms captures that form', async () => {
  const html = new Node('html');
  const body = new Node('body');
  const forms = [];
  const inputs = [];
  for (const id of ['header', 'main']) {
    const form = new Node('form');
    const username = new Node('input', { type: 'text', name: 'username', id: 'u-' + id, autocomplete: 'username' });
    const password = new Node('input', { type: 'password', name: 'password', id: 'p-' + id, autocomplete: 'current-password' });
    form.append(username, password, new Node('button', { type: 'submit' }, 'Sign in'));
    body.append(form);
    forms.push(form);
    inputs.push(username, password);
  }
  html.append(body);
  const document = {
    title: 'Log in',
    pathname: '/login',
    readyState: 'complete',
    body,
    documentElement: html,
    listeners: new Map(),
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    querySelectorAll(selector) { return html.querySelectorAll(selector); },
  };
  const window = {
    top: null,
    opener: undefined,
    addEventListener() {},
    getComputedStyle: node => ({
      display: node.hidden ? 'none' : 'block',
      visibility: 'visible',
      opacity: '1',
    }),
  };
  window.top = window;
  const run = runPage({ document, window, form: forms[0], inputs, buttons: [] },
    { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  inputs[2].value = 'typed@example.com';
  inputs[3].value = 'typed-password';
  fire(run.document, 'submit', { target: forms[1], preventDefault() {} });
  assert.equal(run.sent.length, 1);
  assert.equal(run.sent[0].type, 'yoph:pm-capture');
  assert.equal(run.sent[0].payload.username, 'typed@example.com');
  assert.equal(run.sent[0].payload.password, 'typed-password');
});

function xPage(fields, buttonText = 'Next') {
  const html = new Node('html');
  const body = new Node('body');
  const wrapper = new Node('div');
  const inputs = fields.map(spec => {
    const input = new Node('input', spec);
    wrapper.append(input);
    return input;
  });
  wrapper.append(new Node('div', { role: 'button' }, buttonText));
  body.append(wrapper);
  html.append(body);
  const document = {
    title: 'X. It’s what’s happening',
    pathname: '/i/flow/login',
    readyState: 'complete',
    body,
    documentElement: html,
    listeners: new Map(),
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    querySelectorAll(selector) { return html.querySelectorAll(selector); },
  };
  const window = {
    top: null,
    opener: undefined,
    addEventListener() {},
    getComputedStyle: node => ({
      display: node.hidden ? 'none' : 'block',
      visibility: 'visible',
      opacity: '1',
    }),
  };
  window.top = window;
  return { document, window, form: wrapper, inputs, buttons: [] };
}

test('an X-style username step without a form is filled', async () => {
  const page = xPage([{ type: 'text', name: 'text', autocomplete: 'username', placeholder: 'Phone, email, or username' }]);
  runPage(page, { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, 'ada@example.com');
});

test('an X-style password step without a form is filled', async () => {
  const page = xPage([{ type: 'password', name: 'password', autocomplete: 'current-password' }], 'Log in');
  runPage(page, { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(page.inputs[0].value, 'hunter2');
});

test('two username-only steps on one page are both filled', async () => {
  const html = new Node('html');
  const body = new Node('body');
  const inputs = [];
  for (const id of ['dialog', 'header']) {
    const wrapper = new Node('div');
    const input = new Node('input', { type: 'text', name: 'username', id: 'u-' + id, autocomplete: 'username' });
    wrapper.append(input, new Node('button', { type: 'submit' }, 'Continue'));
    body.append(wrapper);
    inputs.push(input);
  }
  html.append(body);
  const document = {
    title: 'Log in',
    pathname: '/login',
    readyState: 'complete',
    body,
    documentElement: html,
    listeners: new Map(),
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    querySelectorAll(selector) { return html.querySelectorAll(selector); },
  };
  const window = {
    top: null,
    opener: undefined,
    addEventListener() {},
    getComputedStyle: node => ({
      display: node.hidden ? 'none' : 'block',
      visibility: 'visible',
      opacity: '1',
    }),
  };
  window.top = window;
  runPage({ document, window, form: body, inputs, buttons: [] }, { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(inputs[0].value, 'ada@example.com');
  assert.equal(inputs[1].value, 'ada@example.com');
});

test('an X-style sign-in dialog on a neutral page is filled', async () => {
  const html = new Node('html');
  const body = new Node('body');
  const dialog = new Node('div', { role: 'dialog' });
  dialog.append(new Node('h1', {}, 'Sign in to X'));
  const wrapper = new Node('div');
  const input = new Node('input', { type: 'text', name: 'text', autocomplete: 'username', placeholder: 'Phone, email, or username' });
  wrapper.append(input);
  dialog.append(wrapper);
  dialog.append(new Node('div', { role: 'button' }, 'Next'));
  body.append(dialog);
  html.append(body);
  const document = {
    title: 'X. It’s what’s happening',
    pathname: '/',
    readyState: 'complete',
    body,
    documentElement: html,
    listeners: new Map(),
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    querySelectorAll(selector) { return html.querySelectorAll(selector); },
  };
  const window = {
    top: null,
    opener: undefined,
    addEventListener() {},
    getComputedStyle: node => ({
      display: node.hidden ? 'none' : 'block',
      visibility: 'visible',
      opacity: '1',
    }),
  };
  window.top = window;
  runPage({ document, window, form: wrapper, inputs: [input], buttons: [] },
    { username: 'ada@example.com', password: 'hunter2' });
  await settle();
  assert.equal(input.value, 'ada@example.com');
});

test('page translation keeps watching text added after the first batch', async () => {
  const page = buildPage({ text: 'Bonjour' });
  const run = runPage(page, null, {
    syncTimers: true,
    translate: ({ texts }) => ({ ok: true, english: false, translations: texts.map(text => 'Hello ' + text) }),
  });
  run.emit('yoph:translate', { enabled: true });
  await settle();

  const paragraph = page.document.body.querySelector('p');
  assert.equal(paragraph.children[0].nodeValue, 'Hello Bonjour');

  paragraph.append('Nouveau');
  const added = paragraph.children[1];
  run.observers.at(-1).trigger([{ type: 'childList', addedNodes: [added] }]);
  await settle();

  assert.equal(added.nodeValue, 'Hello Nouveau');
  const last = run.calls.filter(call => call.type === 'yoph:translate-text').at(-1);
  assert.deepEqual([...last.payload.texts], ['Nouveau']);
});

test('page translation retranslates a text node the page rewrites', async () => {
  const page = buildPage({ text: 'Bonjour' });
  const run = runPage(page, null, {
    syncTimers: true,
    translate: ({ texts }) => ({ ok: true, english: false, translations: texts.map(text => 'Hello ' + text) }),
  });
  run.emit('yoph:translate', { enabled: true });
  await settle();

  const paragraph = page.document.body.querySelector('p');
  const first = paragraph.children[0];
  first.nodeValue = 'Salut';
  run.observers.at(-1).trigger([{ type: 'characterData' }]);
  await settle();

  assert.equal(first.nodeValue, 'Hello Salut');
});

test('page translation follows changed labels and placeholders', async () => {
  const page = buildPage({ fields: [{ type: 'text', name: 'name', placeholder: 'Nom' }] });
  const run = runPage(page, null, {
    syncTimers: true,
    translate: ({ texts }) => ({ ok: true, english: false, translations: texts.map(text => 'Hello ' + text) }),
  });
  run.emit('yoph:translate', { enabled: true });
  await settle();

  const input = page.inputs[0];
  assert.equal(input.getAttribute('placeholder'), 'Hello Nom');

  input.setAttribute('placeholder', 'Prenom');
  run.observers.at(-1).trigger([{ type: 'attributes', attributeName: 'placeholder', addedNodes: [] }]);
  await settle();

  assert.equal(input.getAttribute('placeholder'), 'Hello Prenom');
});
