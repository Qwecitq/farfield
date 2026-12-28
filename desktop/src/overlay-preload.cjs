'use strict'

const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('farfieldOverlay', {
  override() { ipcRenderer.send('farfield:overlay-override') },
})
