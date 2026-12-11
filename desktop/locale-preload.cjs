const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('longLocale', {
  getItem: () => ipcRenderer.sendSync('long:ui-locale'),
  setItem: (_key, value) => ipcRenderer.sendSync('long:ui-locale', value),
});
