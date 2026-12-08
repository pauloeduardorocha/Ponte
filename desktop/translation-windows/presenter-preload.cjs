const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ponteDesktop', {
  getPresenterCredential: () => ipcRenderer.invoke('presenter:credential'),
});
