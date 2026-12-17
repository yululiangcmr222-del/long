const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('longSelection', {
  get: () => ipcRenderer.sendSync('long:v2-selection'),
  set: value => ipcRenderer.sendSync('long:v2-selection', value),
});
contextBridge.exposeInMainWorld('longLocale', {
  getItem: () => ipcRenderer.sendSync('long:ui-locale'),
  setItem: (_key, value) => ipcRenderer.sendSync('long:ui-locale', value),
});
