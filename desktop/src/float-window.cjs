'use strict'

const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { FloatTimerState, parseFloatSnapshot } = require('./float-state.cjs')
const { isTopFrame } = require('./paths.cjs')

// A single normal, user-closable native always-on-top display. There is no
// second timer engine, room connection, global shortcut, or system lock.
class FloatTimerWindow {
  constructor({ BrowserWindow, screen, sourceRoot, now, getMainWindow, onClosed, onAction = () => {}, present = true }) {
    this.BrowserWindow = BrowserWindow
    this.screen = screen
    this.sourceRoot = sourceRoot
    this.getMainWindow = getMainWindow
    this.onClosed = onClosed
    this.onAction = onAction
    this.present = present
    this.url = pathToFileURL(path.join(sourceRoot, 'float.html')).href
    this.window = null
    this.ready = false
    this.suspended = false
    this.restoreAfterShield = false
    this.state = new FloatTimerState({ now, publish: snapshot => this.publish(snapshot) })
  }

  publish(snapshot) {
    const window = this.window
    if (!window || window.isDestroyed() || !this.ready) return
    try { window.webContents.send('farfield:float-snapshot', snapshot) }
    catch { this.close(window) }
  }

  showIfAllowed() {
    const window = this.window
    if (!window || window.isDestroyed()) return false
    if (!this.ready || !this.present || this.suspended) return true
    try {
      if (window.isMinimized()) window.restore()
      window.showInactive()
      return true
    } catch {
      this.close(window)
      return false
    }
  }

  async show(raw) {
    const snapshot = parseFloatSnapshot(raw)
    if (!snapshot) return false
    this.state.set(snapshot)
    if (this.window && !this.window.isDestroyed()) {
      if (this.suspended) this.restoreAfterShield = true
      return this.showIfAllowed()
    }
    let window
    try {
      const main = this.getMainWindow()
      const display = main && !main.isDestroyed()
        ? this.screen.getDisplayMatching(main.getBounds()) : this.screen.getPrimaryDisplay()
      const area = display.workArea
      const width = 300, height = 176
      window = new this.BrowserWindow({
        x: Math.max(area.x, area.x + area.width - width - 18),
        y: area.y + 18, width, height, useContentSize: true,
        title: 'Farfield timer', show: false, frame: true,
        resizable: false, maximizable: false, fullscreenable: false,
        alwaysOnTop: true, skipTaskbar: true, backgroundColor: '#f4f1ea',
        webPreferences: {
          preload: path.join(this.sourceRoot, 'float-preload.cjs'),
          partition: 'farfield-float',
          sandbox: true, contextIsolation: true, nodeIntegration: false,
          webSecurity: true, devTools: false,
        },
      })
      this.window = window
      this.ready = false
      const web = window.webContents
      web.on('will-navigate', (event, url) => { if (url !== this.url) event.preventDefault() })
      web.on('will-redirect', (event, url) => { if (url !== this.url) event.preventDefault() })
      web.on('will-attach-webview', event => event.preventDefault())
      web.setWindowOpenHandler(() => ({ action: 'deny' }))
      window.setAlwaysOnTop(true, 'floating')
      // A normal floating window can accompany work across Mac Spaces.
      if (this.present && process.platform === 'darwin') window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
      window.on('closed', () => this.close(window))
      web.on('render-process-gone', () => this.close(window))
      web.on('unresponsive', () => this.close(window))
      await window.loadFile(path.join(this.sourceRoot, 'float.html'))
      if (window !== this.window || window.isDestroyed()) return false
      this.ready = true
      this.publish(this.state.current())
      if (this.suspended) this.restoreAfterShield = true
      return this.showIfAllowed()
    } catch {
      if (window) this.close(window)
      else this.state.clear()
      return false
    }
  }

  update(raw) {
    if (!this.window || this.window.isDestroyed()) return false
    return this.state.set(raw)
  }

  // The shield remains authoritative and unchanged. The small timer simply
  // hides while the native shield covers screens and returns without focus.
  tick(shieldActive) {
    this.state.tick()
    this.setSuspended(shieldActive)
  }

  setSuspended(value) {
    const suspended = Boolean(value)
    if (suspended === this.suspended) return
    this.suspended = suspended
    const window = this.window
    if (!window || window.isDestroyed()) return
    try {
      if (suspended) {
        this.restoreAfterShield = !window.isMinimized() && (window.isVisible() || !this.ready)
        window.hide()
      } else {
        const restore = this.restoreAfterShield
        this.restoreAfterShield = false
        if (restore) this.showIfAllowed()
      }
    } catch { this.close(window) }
  }

  clear() { this.state.clear() }

  close(window = this.window) {
    if (!window || window !== this.window) return false
    this.window = null
    this.ready = false
    this.restoreAfterShield = false
    this.state.clear()
    try {
      if (!window.isDestroyed()) window.destroy()
    } catch {
      // Never let an optional mini window fault disrupt the primary shield.
      try { window.hide() } catch { /* already destroyed */ }
    }
    try { this.onClosed() } catch { /* primary already unavailable */ }
    return true
  }

  actionFrom(event, phase, token) {
    if (!this.ready || this.suspended || !isTopFrame(event, this.window) || event.senderFrame.url !== this.url) return false
    const current = this.state.current()
    if (!current || current.uncertain || current.phase !== phase || current.actionToken !== token || !['idle','focus','paused','snoozed'].includes(phase)) return false
    try { this.onAction(phase, token); return true } catch { return false }
  }

  closeFrom(event) {
    const window = this.window
    if (!isTopFrame(event, window) || event.senderFrame.url !== this.url) return false
    return this.close(window)
  }
}
module.exports = { FloatTimerWindow }
