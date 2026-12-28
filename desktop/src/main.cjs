'use strict'

const { app, BrowserWindow, ipcMain, screen, powerMonitor } = require('electron')
const { performance } = require('node:perf_hooks')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { ShieldController, isOverrideKey } = require('./shield.cjs')
const { APP_URL, trustedRoute, isTopFrame } = require('./paths.cjs')
const { configureSession } = require('./local-session.cjs')
const { claimSingleInstance } = require('./single-instance.cjs')
const { FloatTimerWindow } = require('./float-window.cjs')
const { wirePrimaryLifecycle } = require('./primary-lifecycle.cjs')
const { overlayGeometry, preferredOverlayCoverage, overlayRect, configureOverlayCoverage, refitOverlayWorkArea } = require('./overlay-geometry.cjs')

const PARTITION = 'persist:farfield-desktop-v1'
const OVERLAY_URL = pathToFileURL(path.join(__dirname, 'overlay.html')).href
const DIST = path.resolve(__dirname, app.isPackaged ? '../dist' : '../../dist')
let mainWindow
const overlays = new Set()
const overlayRecords = new Map()
let watchdog
const floating = new FloatTimerWindow({
  BrowserWindow, screen, sourceRoot: __dirname, now: () => performance.now(),
  getMainWindow: () => mainWindow,
  onAction: (phase, token) => {
    if (!shield.current && mainWindow && !mainWindow.isDestroyed() && trustedRoute(mainWindow.webContents.getURL())) mainWindow.webContents.send('farfield:float-action', phase, token)
  },
  onClosed: () => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      try { mainWindow.webContents.send('farfield:float-closed') } catch { /* primary already gone */ }
    }
  },
})

const shield = new ShieldController({
  now: () => performance.now(),
  start: showOverlays,
  stop: closeOverlays,
  override: () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('farfield:shield-overridden')
  },
})

function closeOverlays() {
  for (const window of [...overlays]) {
    overlays.delete(window)
    overlayRecords.delete(window)
    if (!window.isDestroyed()) window.destroy()
  }
}

function listenForOverride(window) {
  window.webContents.on('before-input-event', (event, input) => {
    if (shield.current && isOverrideKey(input)) {
      event.preventDefault()
      shield.override()
    }
  })
}

function denyNavigation(window, allowed) {
  const web = window.webContents
  web.on('will-navigate', (event, url) => { if (!allowed(url)) event.preventDefault() })
  web.on('will-redirect', (event, url) => { if (!allowed(url)) event.preventDefault() })
  web.on('will-attach-webview', event => event.preventDefault())
  web.setWindowOpenHandler(() => ({ action: 'deny' }))
}

function showOverlays() {
  const displays = screen.getAllDisplays()
  if (!displays.length) throw Error('no display')
  const primary = screen.getPrimaryDisplay().id
  for (const display of displays) {
    const geometry = overlayGeometry(display)
    if (!geometry) throw Error('invalid display geometry')
    // The existing opt-in shield covers the full display visually where the
    // platform permits. No exclusive fullscreen, kiosk mode or global input
    // hooks. Protected OS surfaces and recovery shortcuts remain OS-controlled.
    const window = new BrowserWindow({
      ...overlayRect(geometry, preferredOverlayCoverage()),
      show: false, frame: false, resizable: false, movable: false,
      fullscreenable: false, alwaysOnTop: true, skipTaskbar: true,
      backgroundColor: '#101b1a', webPreferences: {
        preload: path.join(__dirname, 'overlay-preload.cjs'),
        sandbox: true, contextIsolation: true, nodeIntegration: false,
        webSecurity: true, devTools: false,
        partition: 'farfield-overlay',
      },
    })
    overlays.add(window)
    denyNavigation(window, value => value === OVERLAY_URL)
    listenForOverride(window)
    if (process.platform === 'darwin') window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    overlayRecords.set(window, configureOverlayCoverage(window, geometry))
    window.on('closed', () => {
      // Closing even one overlay intentionally dismisses all of them.
      overlayRecords.delete(window)
      if (overlays.delete(window)) shield.override()
    })
    window.webContents.on('render-process-gone', () => shield.override())
    window.webContents.on('unresponsive', () => shield.override())
    window.once('ready-to-show', () => {
      shield.tick()
      if (!shield.current || window.isDestroyed()) return
      if (display.id === primary) window.show()
      else window.showInactive()
    })
    void window.loadFile(path.join(__dirname, 'overlay.html')).catch(() => shield.override())
  }
}


async function createMain() {
  const ses = await configureSession({ partition: PARTITION, dist: DIST, getMainWindow: () => mainWindow })
  mainWindow = new BrowserWindow({
    width: 1150, height: 850, minWidth: 420, minHeight: 450,
    show: false, backgroundColor: '#f4f1ea',
    webPreferences: {
      session: ses, preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      webSecurity: true, devTools: false, backgroundThrottling: false,
    },
  })
  denyNavigation(mainWindow, trustedRoute)
  listenForOverride(mainWindow)
  wirePrimaryLifecycle(mainWindow, {
    shield, floating, onClose: () => { mainWindow = null; app.quit() },
  })
  mainWindow.once('ready-to-show', () => mainWindow?.show())
  await mainWindow.loadURL(APP_URL)
}

// A second launch is a user-access recovery path, never a second overlay
// controller. If the shield is active, fail open before focusing the main app.
const primaryInstance = claimSingleInstance(app, () => {
  if (shield.current) shield.override()
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
})

if (primaryInstance) {
  ipcMain.handle('farfield:break-shield', (event, request) => {
    if (!isTopFrame(event, mainWindow) || !trustedRoute(event.senderFrame.url)) return false
    const accepted = shield.apply(request)
    floating.setSuspended(Boolean(shield.current))
    return accepted
  })

  ipcMain.handle('farfield:float-show', (event, snapshot) => {
    if (!isTopFrame(event, mainWindow) || !trustedRoute(event.senderFrame.url)) return false
    floating.setSuspended(Boolean(shield.current))
    return floating.show(snapshot)
  })

  ipcMain.handle('farfield:float-update', (event, snapshot) => {
    if (!isTopFrame(event, mainWindow) || !trustedRoute(event.senderFrame.url)) return false
    return floating.update(snapshot)
  })

  ipcMain.on('farfield:float-action', (event, phase, token) => { if (!shield.current) floating.actionFrom(event, phase, token) })
  ipcMain.on('farfield:float-close', event => { floating.closeFrom(event) })

  ipcMain.on('farfield:overlay-override', event => {
    for (const window of overlays) {
      if (isTopFrame(event, window) && event.senderFrame.url === OVERLAY_URL) {
        shield.override()
        return
      }
    }
  })

  app.whenReady().then(async () => {
    // The main-process timer continues even if a renderer is frozen or lost.
    watchdog = setInterval(() => { shield.tick(); floating.tick(Boolean(shield.current)) }, 100)
    screen.on('display-added', () => shield.override())
    screen.on('display-removed', () => shield.override())
    screen.on('display-metrics-changed', (_event, display, changedMetrics) => {
      if (!shield.current) return
      if (!refitOverlayWorkArea({ display, changedMetrics, records: overlayRecords })) shield.override()
    })
    powerMonitor.on('suspend', () => { shield.release(true); floating.clear() })
    powerMonitor.on('lock-screen', () => { shield.release(true); floating.clear() })
    try { await createMain() }
    catch (error) {
      // Don't print requests or pairing secrets into logs on errors.
      console.error('Farfield desktop could not initialize its bundled app.')
      floating.close()
      shield.release(true)
      app.quit()
    }
  })
  app.on('before-quit', () => {
    clearInterval(watchdog)
    floating.close()
    shield.release(true)
  })
  app.on('window-all-closed', () => app.quit())
}
