'use strict'
const { contextBridge, ipcRenderer } = require('electron')

// This isolated, local-only window can receive a sanitized display snapshot
// and request dismissal of itself. It cannot change a timer, room, or shield.
contextBridge.exposeInMainWorld('farfieldFloat', {
  onSnapshot(callback) {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, snapshot) => callback(snapshot)
    ipcRenderer.on('farfield:float-snapshot', listener)
    return () => { ipcRenderer.removeListener('farfield:float-snapshot', listener) }
  },
  close() { ipcRenderer.send('farfield:float-close') },
})
