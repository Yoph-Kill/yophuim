/* The only bridge between the chrome's HTML and the main process.
   Nothing here can reach Node: one channel out, two channels in. */
const { contextBridge, ipcRenderer } = require('electron');

const ACTION = 'yoph:action';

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
