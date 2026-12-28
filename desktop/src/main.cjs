'use strict'

const { app, BrowserWindow, ipcMain, screen, powerMonitor } = require('electron')
const { performance } = require('node:perf_hooks')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { ShieldController, isOverrideKey } = require('./shield.cjs')
const { APP_URL, trustedRoute, isTopFrame } = require('./paths.cjs')
const { configureSession } = require('./local-session.cjs')
const { claimSingleInstance } = require('./single-instance.cjs')

const PARTITION = 'persist:farfield-desktop-v1'
const OVERLAY_URL = pathToFileURL(path.join(__dirname, 'overlay.html')).href
const DIST = path.resolve(__dirname, app.isPackaged ? '../dist' : '../../dist')
let mainWindow
const overlays = new Set()
let watchdog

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
    // Use the work area, not OS-exclusive fullscreen or global input hooks.
    // Taskbar/Dock/menu and operating-system recovery shortcuts remain available.
    const window = new BrowserWindow({
      ...display.workArea,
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
    window.setAlwaysOnTop(true, 'floating')
    if (process.platform === 'darwin') window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    window.on('closed', () => {
      // Closing even one overlay intentionally dismisses all of them.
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
  mainWindow.webContents.on('render-process-gone', () => shield.release(true))
  mainWindow.webContents.on('unresponsive', () => shield.release(true))
  mainWindow.webContents.on('did-start-navigation', (_e, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) shield.release(true)
  })
  mainWindow.on('minimize', () => shield.release(true))
  mainWindow.on('closed', () => {
    shield.release(true)
    mainWindow = null
    app.quit()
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
    return shield.apply(request)
  })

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
    watchdog = setInterval(() => shield.tick(), 100)
    screen.on('display-added', () => shield.override())
    screen.on('display-removed', () => shield.override())
    screen.on('display-metrics-changed', () => shield.override())
    powerMonitor.on('suspend', () => shield.release(true))
    powerMonitor.on('lock-screen', () => shield.release(true))
    try { await createMain() }
    catch (error) {
      // Don't print requests or pairing secrets into logs on errors.
      console.error('Farfield desktop could not initialize its bundled app.')
      shield.release(true)
      app.quit()
    }
  })
  app.on('before-quit', () => {
    clearInterval(watchdog)
    shield.release(true)
  })
  app.on('window-all-closed', () => app.quit())
}
