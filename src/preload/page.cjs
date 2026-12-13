/* The only bridge between the chrome's HTML and the main process.
   Nothing here can reach Node: one channel out, two channels in. */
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

if (!embedded) {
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

  /* A menu that hangs over the page is a view of its own, so a click in the
     page never reaches the chrome's own handlers. The page says so instead, and
     the menu closes the way it would in any browser. */
  window.addEventListener('mousedown', () => ipcRenderer.send('yoph:page-click'), true);
}
