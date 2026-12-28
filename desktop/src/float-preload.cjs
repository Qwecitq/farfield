'use strict'
const { contextBridge, ipcRenderer } = require('electron')

// This isolated, local-only window can receive a sanitized display snapshot
// and request a validated phase-specific action or dismissal. No timer engine.
contextBridge.exposeInMainWorld('farfieldFloat', {
  onSnapshot(callback) {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, snapshot) => callback(snapshot)
    ipcRenderer.on('farfield:float-snapshot', listener)
    return () => { ipcRenderer.removeListener('farfield:float-snapshot', listener) }
  },
  action(phase, token) { ipcRenderer.send('farfield:float-action', phase, token) },
  close() { ipcRenderer.send('farfield:float-close') },
})
