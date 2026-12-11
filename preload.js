const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('api', {
  pickVideo: () => ipcRenderer.invoke('pick-video'),
  pickImages: () => ipcRenderer.invoke('pick-images'),
  readMedia: (p) => ipcRenderer.invoke('read-media', p),
  saveZip: (defaultName, bytes) => ipcRenderer.invoke('save-zip', { defaultName, bytes }),
  reveal: (p) => ipcRenderer.invoke('reveal', p),
  loadDB: () => ipcRenderer.invoke('load-db'),
  saveDB: (json) => ipcRenderer.invoke('save-db', json),
  appVersion: () => ipcRenderer.invoke('app-version'),
  checkUpdate: () => ipcRenderer.invoke('check-update'),
  installUpdate: (asset) => ipcRenderer.invoke('install-update', asset),
  onUpdateProgress: (cb) => {
    const h = (_e, payload) => cb(payload)
    ipcRenderer.on('update-progress', h)
    return () => ipcRenderer.removeListener('update-progress', h)
  },
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
})
