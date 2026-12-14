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
   browser's account, file or password actions. */
const internal = (() => {
  try { return location.protocol === 'file:'; } catch { return false; }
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

const isTop = (() => {
  try { return window.top === window; } catch { return false; }
})();

const isWeb = (() => {
  try { return location.protocol === 'https:' || location.protocol === 'http:'; } catch { return false; }
})();

function visible(element) {
  try {
    if (!element || element.disabled || element.readOnly) return false;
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

function looksLikeUsername(element) {
  const autocomplete = String(element.getAttribute('autocomplete') || '').toLowerCase();
  if (/(^|\s)(username|email)(\s|$)/.test(autocomplete)) return true;
  const hay = [element.name, element.id, element.getAttribute('placeholder'),
    element.getAttribute('aria-label'), autocomplete].filter(Boolean).join(' ').toLowerCase();
  return /user|email|login|account|identifier/.test(hay);
}

/* One visible password field plus one text or email field is a login form. A
   page with two password fields is a sign-up or a change form, and a page with
   no username field is a reset or a confirmation: neither is autofilled. */
function findLogin() {
  const passwords = Array.from(document.querySelectorAll('input[type="password"]')).filter(visible);
  if (passwords.length !== 1) return null;
  const password = passwords[0];
  const form = password.form || password.closest('form') || password.parentElement || document;
  const inputs = Array.from(form.querySelectorAll('input')).filter(input => textish(input) && visible(input));
  if (inputs.length === 0) return null;

  let username = inputs.find(looksLikeUsername) || null;
  if (!username) {
    for (const input of inputs) {
      /* 4 is DOCUMENT_POSITION_FOLLOWING: the password comes after this one. */
      if (input.compareDocumentPosition(password) & 4) username = input;
    }
  }
  return username ? { username, password } : null;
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

let filledFor = '';

async function autofill() {
  if (!isTop || !isWeb) return;
  if (filledFor === location.href) return;
  const fields = findLogin();
  if (!fields) return;
  /* The person has already typed something; never fight them. */
  if (fields.password.value) return;
  let result = null;
  try {
    result = await ipcRenderer.invoke('yoph:pm-lookup', { origin: location.origin });
  } catch {
    return;
  }
  if (!result || !result.ok || !result.credentials) return;
  const credentials = result.credentials;
  if (!fields.password.value && credentials.password) setValue(fields.password, credentials.password);
  if (!fields.username.value && credentials.username) setValue(fields.username, credentials.username);
  filledFor = location.href;
}

let lastCapture = 0;

function capture() {
  if (!isTop || !isWeb) return;
  const fields = findLogin();
  if (!fields) return;
  const password = fields.password.value || '';
  if (!password) return;
  const now = Date.now();
  if (now - lastCapture < 800) return;
  lastCapture = now;
  try {
    ipcRenderer.send('yoph:pm-capture', {
      origin: location.origin,
      username: fields.username.value || '',
      password,
    });
  } catch { /* the page is going away */ }
}

function startPasswords() {
  if (!isTop || !isWeb) return;

  const tryFill = () => { autofill().catch(() => {}); };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', tryFill, { once: true });
  } else {
    tryFill();
  }
  /* Frameworks often draw the form a frame or two later, and a page restored
     from the back/forward cache is painted before its scripts run. */
  setTimeout(tryFill, 700);
  window.addEventListener('pageshow', () => setTimeout(tryFill, 200));

  document.addEventListener('submit', event => {
    const form = event.target;
    if (form && form.querySelector && form.querySelector('input[type="password"]')) capture();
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
    if (kind !== 'submit' && !/sign in|log in|login|continue|submit|next/i.test(label)) return;
    const form = button.form || button.closest('form');
    if (form && form.querySelector && form.querySelector('input[type="password"]')) capture();
  }, true);

  document.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    const target = event.target;
    if (!target || !textish(target)) return;
    const form = target.form || target.closest('form');
    if (form && form.querySelector && form.querySelector('input[type="password"]')) capture();
  }, true);

  /* A single-page sign-in may replace the form without a navigation. A short
     observer catches the form as it appears; it stops once the page is done. */
  try {
    let scheduled = null;
    const observer = new MutationObserver(() => {
      if (scheduled) return;
      scheduled = setTimeout(() => { scheduled = null; tryFill(); }, 300);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(() => observer.disconnect(), 15000);
  } catch { /* no MutationObserver */ }
}

try {
  startPasswords();
} catch { /* a page that refuses to be watched */ }
