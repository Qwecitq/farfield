'use strict'

// Ordinary focus loss, hiding/minimizing the main timer window and switching
// apps are *not* a break cancellation. The renderer remains the primary
// client; native heartbeat and canonical trust still fail open when it dies.
function wirePrimaryLifecycle(window, { shield, floating, onClose }) {
  const rendererLost = () => { shield.release(true); floating.close() }
  window.webContents.on('render-process-gone', rendererLost)
  window.webContents.on('unresponsive', rendererLost)
  window.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) rendererLost()
  })
  window.on('closed', () => {
    floating.close()
    shield.release(true)
    onClose()
  })
}

module.exports = { wirePrimaryLifecycle }
