'use strict'

const { contextBridge, ipcRenderer } = require('electron')

// Expose only narrow shield/display operations; do not expose ipcRenderer, Node,
// filesystem, arbitrary channels, generic commands or Electron objects.
contextBridge.exposeInMainWorld('farfieldDesktop', {
  setBreakShield(request) {
    return ipcRenderer.invoke('farfield:break-shield', request)
  },
  onShieldOverride(callback) {
    if (typeof callback !== 'function') return () => {}
    const listener = () => callback()
    ipcRenderer.on('farfield:shield-overridden', listener)
    return () => { ipcRenderer.removeListener('farfield:shield-overridden', listener) }
  },
  showFloatTimer(snapshot) {
    return ipcRenderer.invoke('farfield:float-show', snapshot)
  },
  updateFloatTimer(snapshot) {
    return ipcRenderer.invoke('farfield:float-update', snapshot)
  },
  onFloatTimerAction(callback) {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, phase, token) => callback(phase, token)
    ipcRenderer.on('farfield:float-action', listener)
    return () => { ipcRenderer.removeListener('farfield:float-action', listener) }
  },
  onFloatTimerClosed(callback) {
    if (typeof callback !== 'function') return () => {}
    const listener = () => callback()
    ipcRenderer.on('farfield:float-closed', listener)
    return () => { ipcRenderer.removeListener('farfield:float-closed', listener) }
  },
})
