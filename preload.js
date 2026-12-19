const { contextBridge, ipcRenderer } = require('electron');

// Expose IPC methods to the renderer process
contextBridge.exposeInMainWorld('gemApi', {
  loadData: () => ipcRenderer.invoke('load-data'),
  saveData: (data) => ipcRenderer.invoke('save-data', data),
  pickImage: () => ipcRenderer.invoke('pick-image'),
  showNotification: (title, body) => ipcRenderer.invoke('show-notification', title, body),
  loadBossData: () => ipcRenderer.invoke('load-boss-data'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url)
});

// Debug: Log that the API is properly exposed
console.log('gemApi successfully exposed to renderer process');
console.log('Available methods in gemApi:', Object.keys({ 
  loadData: () => ipcRenderer.invoke('load-data'),
  saveData: (data) => ipcRenderer.invoke('save-data', data),
  pickImage: () => ipcRenderer.invoke('pick-image'),
  showNotification: (title, body) => ipcRenderer.invoke('show-notification', title, body),
  loadBossData: () => ipcRenderer.invoke('load-boss-data'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url)
}));
