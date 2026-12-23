/* The only bridge between the chrome's HTML and the main process.
   Nothing here can reach Node: one channel out, two channels in. */
const { contextBridge, ipcRenderer } = require('electron');

const ACTION = 'yoph:action';

/* The toolbar's extension buttons. What an action is called, what badge it
   carries and what a press does are all decided in the main process by
   electron-chrome-extensions. The two channel names below are the ones that
   library's own <browser-action> element uses to ask; they are repeated here
   because a sandboxed preload cannot import the package to read them. A shell
   without the library answers neither, which is a null and no buttons. */
const CRX = 'crx-msg-remote';
const ask = (name, ...args) => ipcRenderer.invoke(CRX, '_self', name, ...args).catch(() => null);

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
  extensions: {
    state: () => ask('browserAction.getState'),
    activate: details => ask('browserAction.activate', details),
    watch: () => ask('browserAction.addObserver'),
    onUpdate: listener => {
      const fn = () => listener();
      ipcRenderer.on('browserAction.update', fn);
      return () => ipcRenderer.removeListener('browserAction.update', fn);
    },
  },
  platform: process.platform,
});
