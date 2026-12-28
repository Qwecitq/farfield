'use strict'

// One native shield controller per desktop profile. Secondary invocations
// never construct windows or process launch arguments/pairing credentials.
function claimSingleInstance(app, onDuplicate) {
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return false
  }
  app.on('second-instance', () => onDuplicate())
  return true
}

module.exports = { claimSingleInstance }
