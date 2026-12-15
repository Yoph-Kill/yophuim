/* The only bridge between a page and the main process. The Yoph sign-in token
   is written into Yoph's own pages before they boot; the browser's own pages
   (file://) get the action bridge; every other page gets nothing but the two
   password-manager messages below, and cannot reach Node.

   A sandboxed preload cannot require local modules, so the small amount of DOM
   work a login form needs lives here rather than in src/shared. */

const { contextBridge, ipcRenderer } = require('electron');

/* Signed into Yophuim, the suite and Yoph Search should already know who you
   are. The preload runs before the page's own scripts, so the token is in
   storage by the time they read it. Only Yoph's own origin is touched. */
try {
  if (/^https:\/\/yoph-kill\.github\.io\//i.test(String(location.href || ''))) {
    const auth = ipcRenderer.sendSync('yoph:auth-for', location.href);
    if (auth && auth.token) {
      try {
        localStorage.setItem('yoph.token', auth.token);
        /* A marker, so signing out of Yophuim clears the token it put here
           without touching a session the person started on the site itself. */
        localStorage.setItem('yoph.uimtoken', '1');
      } catch { /* private mode */ }
      try {
        document.cookie = 'yoph.token=' + encodeURIComponent(auth.token)
          + '; Path=/; Max-Age=31536000; SameSite=Lax; Secure';
      } catch { /* cookies off */ }
    } else {
      try {
        if (localStorage.getItem('yoph.uimtoken')) {
          localStorage.removeItem('yoph.token');
          localStorage.removeItem('yoph.uimtoken');
          document.cookie = 'yoph.token=; Path=/; Max-Age=0; SameSite=Lax; Secure';
        }
      } catch { /* private mode */ }
    }
  }
} catch { /* no bridge, no token */ }

const ACTION = 'yoph:action';

/* A popup is a web page, not browser chrome. Even if Electron hands it this
   preload, it must not reach the browser's own actions. */
const embedded = (() => {
  try { return Boolean(window.opener); } catch { return false; }
})();

/* Only Yophuim's own pages get the action bridge. A website cannot call the
   browser's account, file or password actions, and neither can a downloaded
   local file that happens to be file://. */
const internal = (() => {
  try {
    if (location.protocol !== 'file:') return false;
    const path = decodeURIComponent(new URL(location.href).pathname);
    return /\/src\/renderer\/(?:pages\/)?[a-z0-9-]+\.html$/i.test(path);
  } catch { return false; }
})();

if (!embedded && internal) {
  contextBridge.exposeInMainWorld('yoph', {
    invoke: (type, payload = {}) => ipcRenderer.invoke(ACTION, { type, ...payload }),
    onState: listener => {
      const fn = (_event, state) => listener(state);
      ipcRenderer.on('yoph:state', fn);
      return () => ipcRenderer.removeListener('yoph:state', fn);
    },
    onEvent: listener => {
      const fn = (_event, event) => listener(event);
      ipcRenderer.on('yoph:event', fn);
      return () => ipcRenderer.removeListener('yoph:event', fn);
    },
    platform: process.platform,
  });
}

/* A menu that hangs over the page is a view of its own, so a click in the
   page never reaches the chrome's own handlers. The page says so instead, and
   the menu closes the way it would in any browser. */
try {
  window.addEventListener('mousedown', () => ipcRenderer.send('yoph:page-click'), true);
} catch { /* a page without a window */ }

/* ------------------------------------------------------------ saved passwords */
/* Detection, filling and capture all happen in this isolated world. The page's
   own scripts never see a credential except as the value of its own inputs,
   which is what a person signing in would type anyway. */

const isWeb = (() => {
  try {
    if (location.protocol === 'https:') return true;
    /* A password must never travel over plain HTTP. Local development is the
       one exception, and only on the loopback host. */
    return location.protocol === 'http:'
      && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  } catch {
    return false;
  }
})();

function visible(element) {
  try {
    if (!element || element.disabled) return false;
    /* Google and other two-step pages keep a real password input in the form
       but mark it aria-hidden; it must not make the page look like a
       password form. */
    if (String(element.getAttribute && element.getAttribute('aria-hidden')) === 'true') return false;
    const style = window.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  } catch {
    return false;
  }
}

function typeOf(element) {
  return String(element.type || 'text').toLowerCase();
}

function textish(element) {
  const type = typeOf(element);
  return type === 'text' || type === 'email' || type === 'tel' || type === 'search' || type === '';
}

function usernameish(element) {
  const type = typeOf(element);
  return type === 'text' || type === 'email' || type === 'tel' || type === '';
}

/* Inputs can live in open shadow roots, where document.querySelectorAll does
   not reach. Keep a very short cache so one attempt does not walk the page
   once per helper. */
let scanAt = 0;
let scanList = [];
function allInputs() {
  const now = Date.now();
  if (now - scanAt < 50 && scanList.length) return scanList;
  const found = [];
  const seen = new Set();
  const add = input => {
    if (seen.has(input)) return;
    seen.add(input);
    found.push(input);
  };
  const walkShadow = root => {
    try {
      for (const input of root.querySelectorAll('input')) add(input);
    } catch { /* no input query */ }
    try {
      for (const node of root.querySelectorAll('*')) {
        if (node.shadowRoot) walkShadow(node.shadowRoot);
      }
    } catch { /* no shadow roots */ }
  };
  let normal = [];
  try { normal = Array.from(document.querySelectorAll('input')); } catch { /* no input query */ }
  for (const input of normal) add(input);
  /* Only pay for the full element walk when the light DOM does not already
     contain something that looks like a login field. */
  const loginish = normal.some(input => {
    if (typeOf(input) === 'password') return true;
    const hint = [input.name, input.id, input.getAttribute('autocomplete'),
      input.getAttribute('placeholder'), input.getAttribute('aria-label')].filter(Boolean).join(' ').toLowerCase();
    return /user|login|account|identifier/.test(hint);
  });
  if (!loginish) {
    try {
      for (const node of document.querySelectorAll('*')) {
        if (node.shadowRoot) walkShadow(node.shadowRoot);
      }
    } catch { /* no shadow roots */ }
  }
  scanAt = now;
  scanList = found;
  return found;
}

function labelText(element) {
  const parts = [];
  try {
    for (const label of element.labels || []) parts.push(label.textContent || '');
  } catch { /* no labels property */ }
  const id = element.id;
  if (id) {
    try {
      const root = element.getRootNode ? element.getRootNode() : document;
      for (const label of root.querySelectorAll('label')) {
        if (label.getAttribute('for') === id || label.htmlFor === id) parts.push(label.textContent || '');
      }
    } catch { /* no label query */ }
  }
  try {
    const wrapped = element.closest && element.closest('label');
    if (wrapped) parts.push(wrapped.textContent || '');
  } catch { /* no wrapped label */ }
  return parts.join(' ');
}

function fieldHint(element) {
  return [element.name, element.id, element.getAttribute('placeholder'),
    element.getAttribute('aria-label'), element.getAttribute('autocomplete'),
    element.getAttribute('inputmode'), element.getAttribute('data-testid'),
    element.getAttribute('data-test'), element.getAttribute('data-qa'),
    labelText(element)].filter(Boolean).join(' ').toLowerCase();
}

/* Fields that share a form with a password but are not a login name: a
   captcha, a one-time code, a search box, a coupon, a billing field. Google
   puts its "type the text you hear or see" challenge beside the identifier,
   so the label has to count as well as the name. */
function notUsernameField(element) {
  const hint = fieldHint(element);
  if (/captcha|recaptcha|challenge|otp|one-time|verification|verify|hear or see|type the text|code|token|search|query|promo|coupon|discount|card|cvc|cvv|expiry|\bext\b/.test(hint)) {
    return true;
  }
  /* "Email address" is a username; a street address is not. */
  return /\b(address|city|state|country|zip|postal)\b/.test(hint)
    && !/e-?mail|user|login|account|identifier/.test(hint);
}

function looksLikeUsername(element) {
  const autocomplete = String(element.getAttribute('autocomplete') || '').toLowerCase();
  if (/(^|\s)(username|email|tel)(\s|$)/.test(autocomplete)) return true;
  return /user|email|login|account|identifier|phone|mobile|userid|user-name|loginname|signin/.test(fieldHint(element));
}

function strongUsernameField(element) {
  const autocomplete = String(element.getAttribute('autocomplete') || '').toLowerCase();
  if (/(^|\s)(username|email|tel)(\s|$)/.test(autocomplete)) return true;
  const type = typeOf(element);
  if (type === 'email' || type === 'tel') return true;
  return /user|email|login|account|identifier|phone|mobile|handle|signin/.test(fieldHint(element));
}

function formOf(element) {
  const form = element.form || element.closest('form') || element.closest('[role="form"]');
  if (form) return form;
  let node = element.parentElement;
  while (node) {
    if (node.tagName === 'FORM') return node;
    node = node.parentElement;
  }
  try {
    const root = element.getRootNode && element.getRootNode();
    if (root && root.host) return formOf(root.host) || root.host.parentElement || document;
  } catch { /* a detached node */ }
  return element.parentElement || document;
}

function buttonLabels(form) {
  try {
    return Array.from(form.querySelectorAll('button, input[type="submit"], input[type="button"], [role="button"]'))
      .map(button => String(button.innerText || button.value || button.getAttribute('aria-label') || '').trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

/* Only the buttons that actually submit the form. A "Back to sign in" button
   is type=button and must not hide a reset form's real action. */
function submitLabels(form) {
  try {
    return Array.from(form.querySelectorAll('button, input[type="submit"], input[type="button"], [role="button"]'))
      .filter(button => {
        const kind = String(button.type || '').toLowerCase();
        if (kind === 'button') return false;
        return kind === 'submit' || (button.tagName === 'BUTTON' && !button.getAttribute('type'));
      })
      .map(button => String(button.innerText || button.value || button.getAttribute('aria-label') || '').trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function loginButton(form) {
  return buttonLabels(form).some(label =>
    /sign in|signin|log in|login|continue|next|verify|unlock|authorize|approve|submit|enter/i.test(label));
}

function notLoginButton(form) {
  const first = submitLabels(form)[0] || '';
  if (!first) return false;
  return /sign up|signup|register|create account|subscribe|newsletter|search|forgot|reset/i.test(first)
    && !/sign in|signin|log in|login|continue|next|verify|unlock|authorize|approve/i.test(first);
}

/* A reset, sign-up, change-password or subscribe form shares the shape of a
   login form. The submit button and the form's heading are the reliable
   difference; a "Forgot password?" link is not. The body text is only
   consulted when there is no username field to make the form obvious. */
function formLooksLikeNotLogin(form, passwordOnly) {
  let controls = '';
  let headings = '';
  let text = '';
  try {
    controls = submitLabels(form).join(' ').toLowerCase();
    headings = Array.from(form.querySelectorAll('h1,h2,h3,legend,[role="heading"]'))
      .map(node => node.textContent || '').join(' ').toLowerCase();
    if (passwordOnly) text = String(form.innerText || '').slice(0, 2000).toLowerCase();
  } catch { /* a form without headings */ }
  if (/(reset|forgot|recover|send|create|change|update|save|confirm|delete|remove|subscribe|register|sign\s*up|signup)\b/.test(controls)
    && !/(sign\s*in|signin|log\s*in|login|continue|next|verify|unlock|authorize|approve)\b/.test(controls)) {
    return true;
  }
  const first = submitLabels(form)[0] || '';
  if (/sign\s*up|signup|register|create\s+account|join/i.test(first)) return true;
  if (/(reset|forgot|recover|create|change|confirm|choose|set|update|sign\s*up|signup|register)\s*(your\s*)?(account\s*)?(password|account)/.test(headings)) {
    return true;
  }
  if (/\bnew\s+password\b/.test(headings)) return true;
  return passwordOnly
    && /new\s*password|confirm\s*password|re-?enter|repeat\s*password|choose\s*password|set\s*password|update\s*password|\b(reset|recover|change|create)\s+(your\s+|a\s+)?(account\s+)?password\b/.test(text);
}

function pageLooksLikeNotLogin() {
  const hay = [location.pathname, document.title].join(' ').toLowerCase();
  return /forgot|reset|recover|signup|sign-up|register|create|change|confirm|subscribe/.test(hay);
}

function pageLooksLikeLogin() {
  if (pageLooksLikeNotLogin()) return false;
  const hay = [location.pathname, document.title].join(' ').toLowerCase();
  return /signin|sign-in|login|log-in|password|account|auth|session|continue|next|verify|unlock/.test(hay);
}

/* A sign-in dialog drawn over a page whose address or title says nothing
   about logging in (X does this from its home page). The dialog's own words
   are the evidence. */
function inLoginDialog(element) {
  try {
    const dialog = element.closest('[role="dialog"], dialog');
    if (!dialog) return false;
    const text = String(dialog.innerText || '').slice(0, 2000);
    return /sign\s*in|signin|log\s*in|login/i.test(text);
  } catch {
    return false;
  }
}

/* One visible password field plus one username-like field is a login form.
   A password field with no visible username is the second step of a two-step
   sign-in, or a password-only prompt; it is filled only when the form or page
   says login. Several sign-in forms can share a page (a header form and a
   main form), so each password field is considered separately. */
function currentPassword(input) {
  return /(^|\s)current-password(\s|$)/.test(
    String(input.getAttribute('autocomplete') || '').toLowerCase());
}

function newPassword(input) {
  return /(^|\s)new-password(\s|$)/.test(
    String(input.getAttribute('autocomplete') || '').toLowerCase());
}

function orderedPasswords(inputs) {
  const passwords = inputs.filter(input => typeOf(input) === 'password' && visible(input));
  return [
    ...passwords.filter(currentPassword),
    ...passwords.filter(input => !currentPassword(input)),
  ];
}

function loginFor(password, inputs) {
  if (!password || newPassword(password)) return null;
  const autocomplete = String(password.getAttribute('autocomplete') || '').toLowerCase();
  const form = formOf(password);
  if (pageLooksLikeNotLogin() && !currentPassword(password)) return null;

  const visibleText = Array.from(form.querySelectorAll('input'))
    .filter(input => usernameish(input) && visible(input) && !notUsernameField(input));
  let username = visibleText.find(looksLikeUsername) || null;
  if (!username) {
    for (const input of visibleText) {
      /* 4 is DOCUMENT_POSITION_FOLLOWING: the password comes after this one. */
      if (input.compareDocumentPosition(password) & 4) { username = input; break; }
    }
  }
  if (!username) {
    /* Some sign-in pages draw the username and the password in separate
       wrappers rather than one form. One visible text field above the
       password on the whole page is safe enough to treat as the username. */
    const pageFields = inputs
      .filter(input => usernameish(input) && visible(input) && !notUsernameField(input));
    if (pageFields.length === 1 && (pageFields[0].compareDocumentPosition(password) & 4)) {
      username = pageFields[0];
    }
  }
  if (formLooksLikeNotLogin(form, !username)) return null;
  if (username) return { username, password, form };

  const hiddenUsername = Array.from(form.querySelectorAll('input'))
    .some(input => usernameish(input) && !visible(input) && looksLikeUsername(input));
  const strong = !pageLooksLikeNotLogin()
    && (currentPassword(password)
      || hiddenUsername
      || loginButton(form)
      || pageLooksLikeLogin()
      || inLoginDialog(password));
  return strong ? { username: null, password, form } : null;
}

/* A second pass that does not depend on one form element or on the page
   title. It looks at every visible field, prefers the one that says
   current-password, and chooses a username by its own labels or its position
   above the password. */
function scanLoginFor(password, inputs) {
  if (!password || newPassword(password)) return null;
  if (pageLooksLikeNotLogin() && !currentPassword(password)) return null;

  const form = formOf(password);
  const texts = inputs.filter(input => usernameish(input) && visible(input) && !notUsernameField(input));
  const inForm = texts.filter(input => formOf(input) === form || (form.contains && form.contains(input)));
  let username = inForm.find(strongUsernameField) || null;
  if (!username) {
    username = inForm.find(input => input.compareDocumentPosition(password) & 4) || null;
  }
  if (!username) {
    const strong = texts.filter(strongUsernameField);
    if (strong.length === 1 && (strong[0].compareDocumentPosition(password) & 4)) username = strong[0];
  }
  if (formLooksLikeNotLogin(form, !username)) return null;
  if (username) return { username, password, form };

  const strong = !pageLooksLikeNotLogin()
    && (currentPassword(password)
      || loginButton(form)
      || pageLooksLikeLogin()
      || inLoginDialog(password));
  return strong ? { username: null, password, form } : null;
}

function findLogins() {
  const inputs = allInputs();
  const found = [];
  const seen = new Set();
  for (const password of orderedPasswords(inputs)) {
    const form = formOf(password);
    if (seen.has(form)) continue;
    const fields = loginFor(password, inputs) || scanLoginFor(password, inputs);
    if (!fields) continue;
    seen.add(form);
    found.push(fields);
  }
  return found;
}

function findLogin() {
  return findLogins()[0] || null;
}

function scanLogin() {
  const inputs = allInputs();
  for (const password of orderedPasswords(inputs)) {
    const fields = scanLoginFor(password, inputs);
    if (fields) return fields;
  }
  return null;
}

/* The first step of a two-step sign-in: one username-like field in a form
   with no password. Scoping to the field's own form keeps a header search box
   from hiding the login. It is only a login step when the field or the page
   says so. A page can show more than one such form (a dialog plus a header),
   so each form is considered separately. */
function usernameOnlyFor(form, inputs) {
  const inForm = item => formOf(item) === form || Boolean(form.contains && form.contains(item));
  const fields = inputs.filter(item =>
    usernameish(item) && visible(item) && !notUsernameField(item) && inForm(item));
  if (!fields.length) return null;
  /* A login form can carry a second text field that is not a name, such as
     Google's audio captcha. When the form is otherwise ambiguous, only a
     field whose own labels say username/email/login is safe to fill. */
  let username = fields.length === 1 ? fields[0] : null;
  if (!username) {
    const strong = fields.filter(strongUsernameField);
    if (strong.length !== 1) return null;
    username = strong[0];
  }
  /* A hidden password input is common on the first step (password managers
     use it); only a visible one means this is not a username step. */
  if (inputs.some(item => typeOf(item) === 'password' && visible(item) && inForm(item))) return null;
  if (formLooksLikeNotLogin(form, false) || notLoginButton(form)) return null;
  const hinted = looksLikeUsername(username) || typeOf(username) === 'email';
  if (!hinted && !pageLooksLikeLogin()) return null;
  if (!(loginButton(form) || pageLooksLikeLogin() || inLoginDialog(username))) return null;
  return { username, form };
}

function findUsernames() {
  const inputs = allInputs();
  if (inputs.some(input => typeOf(input) === 'password' && visible(input))) return [];
  if (pageLooksLikeNotLogin()) return [];

  const found = [];
  const seen = new Set();
  for (const input of inputs) {
    if (!usernameish(input) || !visible(input) || notUsernameField(input)) continue;
    const form = formOf(input);
    if (seen.has(form)) continue;
    seen.add(form);
    const fields = usernameOnlyFor(form, inputs);
    if (fields) found.push(fields);
  }
  return found;
}

function findUsernameOnly() {
  return findUsernames()[0] || null;
}

/* The username-only counterpart to scanLogin: a field that clearly names
   itself as a username, with no password anywhere on the page. */
function scanUsernames() {
  const inputs = allInputs();
  if (inputs.some(input => typeOf(input) === 'password' && visible(input))) return [];
  if (pageLooksLikeNotLogin()) return [];

  const candidates = inputs.filter(input => usernameish(input) && visible(input) && !notUsernameField(input));
  const strong = candidates.filter(strongUsernameField);
  const pool = strong.length ? strong : (pageLooksLikeLogin() ? candidates : []);
  const found = [];
  const seen = new Set();
  for (const username of pool) {
    const form = formOf(username);
    if (seen.has(form)) continue;
    seen.add(form);
    if (formLooksLikeNotLogin(form, false) || notLoginButton(form)) continue;
    const explicit = /(^|\s)username(\s|$)/.test(
      String(username.getAttribute('autocomplete') || '').toLowerCase());
    if (!loginButton(form) && !pageLooksLikeLogin() && !explicit && !inLoginDialog(username)) continue;
    found.push({ username, form });
  }
  return found;
}

function scanUsernameOnly() {
  return scanUsernames()[0] || null;
}

function setValue(input, value) {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value');
    if (descriptor && descriptor.set) descriptor.set.call(input, value);
    else input.value = value;
  } catch {
    try { input.value = value; } catch { /* the page owns it */ }
  }
  try {
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  } catch { /* an older page */ }
}

/* Some sites mark the fields read-only until a person touches them. The value
   is written while the lock is off, then the page keeps its own behaviour. */
function fill(input, value) {
  if (!input || !value) return false;
  if (input.value && input.value.trim()) return false;
  const locked = Boolean(input.readOnly);
  if (locked) {
    try { input.readOnly = false; } catch { /* the page owns it */ }
  }
  setValue(input, value);
  if (locked) {
    setTimeout(() => {
      try { input.readOnly = true; } catch { /* the page owns it */ }
    }, 0);
  }
  return true;
}

let filling = false;
let lastLookupAt = 0;
const LOOKUP_COOLDOWN_MS = 2000;

async function autofill() {
  if (!isWeb || filling) return;
  const logins = findLogins();
  let usernames = [];
  if (!logins.length) {
    usernames = findUsernames();
    if (!usernames.length) usernames = scanUsernames();
  }
  if (!logins.length && !usernames.length) return;
  if (logins.length) {
    const empty = logins.some(fields =>
      (fields.password && !fields.password.value)
      || (fields.username && !fields.username.value));
    if (!empty) return;
  } else if (usernames.every(fields => fields.username.value)) {
    return;
  }
  const now = Date.now();
  if (now - lastLookupAt < LOOKUP_COOLDOWN_MS) return;
  lastLookupAt = now;
  filling = true;
  let result = null;
  try {
    result = await ipcRenderer.invoke('yoph:pm-lookup', { origin: location.origin });
  } catch {
    filling = false;
    return;
  }
  filling = false;
  if (!result || !result.ok || !result.credentials) return;
  const credentials = result.credentials;
  if (logins.length) {
    for (const fields of logins) {
      if (fields.password && credentials.password && !fields.password.value) {
        fill(fields.password, credentials.password);
      }
      if (fields.username && credentials.username && !fields.username.value) {
        fill(fields.username, credentials.username);
      }
    }
  } else if (credentials.username) {
    for (const fields of usernames) {
      if (!fields.username.value) fill(fields.username, credentials.username);
    }
  }
}

let lastCapture = 0;
let lastRemembered = '';

function sendUsername(value) {
  const text = String(value || '').trim();
  const key = location.origin + '\n' + text;
  if (!text || key === lastRemembered) return;
  lastRemembered = key;
  try {
    ipcRenderer.send('yoph:pm-username', { origin: location.origin, username: text });
  } catch { /* the page is going away */ }
}

function inForm(input, form) {
  return formOf(input) === form || Boolean(form.contains && form.contains(input));
}

/* The form that submitted knows which of several sign-in forms is real.
   Read that form directly instead of guessing from the first password field
   on the page. */
function loginFieldsIn(form) {
  if (!form) return null;
  const inputs = allInputs();
  const passwords = inputs.filter(input =>
    typeOf(input) === 'password' && visible(input) && inForm(input, form));
  const password = passwords.find(currentPassword)
    || (passwords.length === 1 ? passwords[0] : passwords.find(input => !newPassword(input)));
  if (!password || newPassword(password)) return null;
  if (formLooksLikeNotLogin(form, false)) return null;
  const texts = inputs.filter(input =>
    usernameish(input) && visible(input) && !notUsernameField(input) && inForm(input, form));
  const username = texts.find(strongUsernameField)
    || texts.find(input => input.compareDocumentPosition(password) & 4)
    || null;
  return { username, password, form };
}

function usernameOnlyIn(form) {
  if (!form || pageLooksLikeNotLogin()) return null;
  const inputs = allInputs();
  if (inputs.some(input =>
    typeOf(input) === 'password' && visible(input) && inForm(input, form))) return null;
  const fields = inputs.filter(input =>
    usernameish(input) && visible(input) && !notUsernameField(input) && inForm(input, form));
  const username = fields.find(strongUsernameField) || (fields.length === 1 ? fields[0] : null);
  if (!username) return null;
  if (formLooksLikeNotLogin(form, false) || notLoginButton(form)) return null;
  const explicit = /(^|\s)username(\s|$)/.test(
    String(username.getAttribute('autocomplete') || '').toLowerCase());
  if (!loginButton(form) && !pageLooksLikeLogin() && !explicit) return null;
  return { username, form };
}

function rememberUsername(form) {
  if (!isWeb) return;
  const fields = usernameOnlyIn(form) || findUsernameOnly() || scanUsernameOnly();
  if (!fields) return;
  sendUsername(fields.username.value);
}

function capture(form) {
  if (!isWeb) return;
  const fields = loginFieldsIn(form) || findLogin() || scanLogin();
  if (!fields) return;
  const password = fields.password.value || '';
  if (!password) {
    if (fields.username) sendUsername(fields.username.value);
    return;
  }
  const now = Date.now();
  if (now - lastCapture < 800) return;
  lastCapture = now;
  try {
    ipcRenderer.send('yoph:pm-capture', {
      origin: location.origin,
      username: fields.username ? fields.username.value || '' : '',
      password,
    });
  } catch { /* the page is going away */ }
}

function startPasswords() {
  if (!isWeb) return;

  const tryFill = () => { autofill().catch(() => {}); };
  /* A login form can be drawn well after load, and a two-step sign-in replaces
     the username step with a password step without a navigation. Retry a few
     times after each sign-in action, but let autofill's cooldown keep this
     from asking the vault over and over. */
  const retryFill = () => {
    for (const delay of [250, 900, 1800]) {
      const timer = setTimeout(tryFill, delay);
      if (timer && timer.unref) timer.unref();
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', tryFill, { once: true });
  } else {
    tryFill();
  }
  /* Frameworks often draw the form a frame or two later, and a page restored
     from the back/forward cache is painted before its scripts run. */
  for (const delay of [400, 900, 1800, 3500, 7000]) {
    const timer = setTimeout(tryFill, delay);
    if (timer && timer.unref) timer.unref();
  }
  window.addEventListener('pageshow', () => setTimeout(tryFill, 200));
  window.addEventListener('popstate', retryFill);
  window.addEventListener('hashchange', retryFill);

  document.addEventListener('focusin', () => {
    const timer = setTimeout(tryFill, 80);
    if (timer && timer.unref) timer.unref();
  }, true);

  document.addEventListener('submit', event => {
    const form = event.target;
    if (!form || !form.querySelector) return;
    if (form.querySelector('input[type="password"]')) capture(form);
    else rememberUsername(form);
    retryFill();
  }, true);

  document.addEventListener('click', event => {
    const target = event.target;
    if (!target || !target.closest) return;
    const button = target.closest('button, input[type="submit"], input[type="button"], [role="button"]');
    if (!button) return;
    /* A show-password toggle or a "forgot" button lives in the same form. Only
       a submit button, or one that says it signs in, counts as a login. */
    const kind = String(button.type || '').toLowerCase();
    const label = String(button.innerText || button.value || button.getAttribute('aria-label') || '');
    if (kind !== 'submit' && !/sign in|log in|login|continue|next|submit|verify|unlock/i.test(label)) return;
    const form = button.form || button.closest('form') || button.parentElement;
    if (form && form.querySelector && form.querySelector('input[type="password"]')) capture(form);
    else rememberUsername(form);
    retryFill();
  }, true);

  document.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    const target = event.target;
    if (!target || !textish(target)) return;
    const form = target.form || target.closest('form') || target.parentElement;
    if (form && form.querySelector && form.querySelector('input[type="password"]')) capture(form);
    else rememberUsername(form);
    retryFill();
  }, true);

  /* A single-page sign-in may replace the form without a navigation. Keep the
     observer for the life of the page; the debounce and the lookup cooldown
     keep it cheap. */
  try {
    let scheduled = null;
    const observer = new MutationObserver(() => {
      if (scheduled) return;
      scheduled = setTimeout(() => { scheduled = null; tryFill(); }, 250);
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['type', 'autocomplete', 'hidden', 'aria-hidden'],
    });
  } catch { /* no MutationObserver */ }
}

try {
  startPasswords();
} catch { /* a page that refuses to be watched */ }

/* -------------------------------------------------------- page translation */
/* The setting is off by default. When it is on, the page's visible words and
   a few labels are sent to the main process in one batch; the page never gets
   a network client of its own. Turning the setting off puts the original text
   back. */
(() => {
  try {
    if (location.protocol !== 'https:' && location.protocol !== 'http:') return;
  } catch { return; }

  const SKIP = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'CODE', 'PRE', 'KBD', 'SAMP',
    'TEXTAREA', 'SVG', 'MATH', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED',
  ]);
  const ATTRS = ['placeholder', 'aria-label', 'title', 'alt'];
  let enabled = false;
  let running = false;
  let skipped = false;
  let failed = false;
  let observer = null;
  let timer = null;
  let dirty = false;
  let retries = 0;
  let originals = new Map();
  let attributeOriginals = new Map();

  const letter = /\p{L}/u;

  function pageLanguage() {
    const raw = String(document.documentElement && document.documentElement.lang || '').trim().toLowerCase();
    if (/^en\b/.test(raw)) return 'en';
    const match = raw.match(/^([a-z]{2,3})(?:-[a-z]{2,4})?$/);
    return match && match[1] !== 'en' ? match[1] : 'Autodetect';
  }

  function allowed(node) {
    const element = node && node.parentElement;
    if (!element || SKIP.has(element.tagName)) return false;
    try {
      if (element.isContentEditable) return false;
      if (element.closest('script,style,noscript,template,code,pre,textarea,svg,math,canvas,iframe,object,embed,[translate="no"],.notranslate')) return false;
    } catch { return false; }
    return true;
  }

  function collect() {
    const entries = [];
    const root = document.body || document.documentElement;
    if (!root) return entries;
    let more = false;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const raw = node && node.nodeValue;
        if (!raw || raw.length < 2 || !letter.test(raw) || !allowed(node)) {
          return NodeFilter.FILTER_REJECT;
        }
        const stored = originals.get(node);
        if (stored) {
          /* A page can write new text into a node we already translated.
             Treat that as new text instead of leaving the old translation. */
          if (node.nodeValue === stored.translated) return NodeFilter.FILTER_REJECT;
          originals.delete(node);
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let node = walker.nextNode();
    while (node && entries.length < 260) {
      const raw = String(node.nodeValue || '');
      const text = raw.replace(/\s+/g, ' ').trim();
      if (text.length >= 2 && letter.test(text)) {
        entries.push({
          node,
          text,
          lead: raw.match(/^\s*/)[0],
          trail: raw.match(/\s*$/)[0],
        });
      }
      node = walker.nextNode();
    }
    if (node) more = true;

    let count = 0;
    try {
      for (const element of root.querySelectorAll('[placeholder],[aria-label],[title],[alt]')) {
        if (count >= 80) {
          more = true;
          break;
        }
        if (!allowed(element)) continue;
        for (const name of ATTRS) {
          const raw = element.getAttribute(name);
          if (!raw || raw.length < 2 || !letter.test(raw)) continue;
          const stored = attributeOriginals.get(element);
          if (stored && stored.has(name)) {
            if (element.getAttribute(name) === stored.get(name).translated) continue;
            stored.delete(name);
          }
          entries.push({ element, attr: name, text: raw.replace(/\s+/g, ' ').trim() });
          count += 1;
          if (count >= 80) {
            more = true;
            break;
          }
        }
      }
    } catch { /* a page without querySelectorAll */ }
    entries.more = more;
    return entries;
  }

  function restore() {
    for (const [node, value] of originals) {
      try {
        if (node.nodeValue === value.translated) node.nodeValue = value.raw;
      } catch { /* the node left the page */ }
    }
    for (const [element, values] of attributeOriginals) {
      for (const [name, value] of values) {
        try {
          if (element.getAttribute(name) === value.translated) element.setAttribute(name, value.raw);
        } catch { /* the element left the page */ }
      }
    }
    originals = new Map();
    attributeOriginals = new Map();
  }

  function apply(entries, translations) {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      const next = String(translations[index] || '').trim();
      if (!next) continue;
      try {
        if (entry.node) {
          const translated = entry.lead + next + entry.trail;
          if (!originals.has(entry.node)) {
            originals.set(entry.node, { raw: entry.node.nodeValue, translated });
          }
          entry.node.nodeValue = translated;
        } else {
          let stored = attributeOriginals.get(entry.element);
          if (!stored) {
            stored = new Map();
            attributeOriginals.set(entry.element, stored);
          }
          if (!stored.has(entry.attr)) {
            stored.set(entry.attr, { raw: entry.element.getAttribute(entry.attr), translated: next });
          }
          entry.element.setAttribute(entry.attr, next);
        }
      } catch { /* the node left the page */ }
    }
    watch();
  }

  function watch() {
    if (!enabled || observer || skipped || failed || !document.documentElement) return;
    try {
      observer = new MutationObserver(records => {
        if (!enabled || skipped || failed) return;
        for (const record of records) {
          if (record.type === 'characterData'
            || record.addedNodes.length
            || (record.type === 'attributes' && ATTRS.includes(record.attributeName))) {
            dirty = true;
            schedule(350);
            return;
          }
        }
      });
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ATTRS,
      });
    } catch { /* no observer in this page */ }
  }

  function schedule(wait = 80) {
    if (!enabled || skipped || failed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      run();
    }, wait);
  }

  function stop() {
    skipped = true;
    dirty = false;
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  async function run() {
    if (!enabled || running || skipped || failed) return;
    const language = pageLanguage();
    if (language === 'en') {
      stop();
      return;
    }
    const entries = collect();
    if (!entries.length) {
      dirty = false;
      watch();
      return;
    }
    running = true;
    dirty = false;
    try {
      const result = await ipcRenderer.invoke('yoph:translate-text', {
        texts: entries.map(entry => entry.text),
        from: language,
      });
      if (!enabled || !result || !result.ok) {
        if (!result || !result.ok) {
          retries += 1;
          if (retries >= 4) failed = true;
          else schedule(Math.min(30000, 4000 * retries));
        }
        return;
      }
      retries = 0;
      if (result.english) {
        stop();
        return;
      }
      apply(entries, Array.isArray(result.translations) ? result.translations : []);
      if (entries.more) dirty = true;
    } catch {
      retries += 1;
      if (retries >= 4) failed = true;
      else schedule(Math.min(30000, 4000 * retries));
    } finally {
      running = false;
      if (enabled && !skipped && !failed) {
        watch();
        if (dirty && retries === 0) schedule(0);
      }
    }
  }

  ipcRenderer.on('yoph:translate', (_event, message) => {
    const next = Boolean(message && message.enabled);
    if (next === enabled) return;
    enabled = next;
    skipped = false;
    failed = false;
    retries = 0;
    dirty = false;
    if (!enabled) {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      restore();
      return;
    }
    watch();
    schedule(120);
  });
})();
