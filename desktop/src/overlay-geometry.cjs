'use strict'

function saneRect(value) {
  if (!value || typeof value !== 'object') return null
  const { x, y, width, height } = value
  if (![x,y,width,height].every(Number.isSafeInteger) || Math.abs(x)>1_000_000 || Math.abs(y)>1_000_000 ||
      width<=0 || height<=0 || width>100_000 || height>100_000) return null
  return {x,y,width,height}
}

function overlayGeometry(display) {
  if (!display || !Number.isSafeInteger(display.id) || !Number.isFinite(display.scaleFactor) ||
      display.scaleFactor<=0 || display.scaleFactor>16 || ![0,90,180,270].includes(display.rotation)) return null
  const bounds=saneRect(display.bounds), workArea=saneRect(display.workArea)
  if (!bounds || !workArea || workArea.x<bounds.x || workArea.y<bounds.y ||
      workArea.x+workArea.width>bounds.x+bounds.width || workArea.y+workArea.height>bounds.y+bounds.height) return null
  return {id:display.id,bounds,workArea,scaleFactor:display.scaleFactor,rotation:display.rotation}
}

function sameRect(a,b) {
  return Boolean(a && b && a.x===b.x && a.y===b.y && a.width===b.width && a.height===b.height)
}

// Electron documents pop-up-menu as the first z-level above the ordinary
// Dock/taskbar on macOS/Windows. Use only that level, with no kiosk/system lock,
// exclusive fullscreen, Space transition or global input handling.
function preferredOverlayCoverage(platform=process.platform) {
  return platform==='darwin' || platform==='win32' ? 'display' : 'workArea'
}

function overlayRect(geometry, coverage) {
  return coverage==='display' ? geometry.bounds : geometry.workArea
}

// Configure the already-hidden per-display overlay. If the OS won't accept the
// full rectangle or the elevated window level, safely fall back to the old
// work-area behavior. If even that fails, throw so the controller fails open.
function configureOverlayCoverage(window, geometry, platform=process.platform) {
  const setCoverage=coverage=>{
    const rect=overlayRect(geometry,coverage)
    window.setAlwaysOnTop(true,coverage==='display'?'pop-up-menu':'floating')
    window.setBounds(rect)
    if (!window.isAlwaysOnTop() || !sameRect(saneRect(window.getBounds()),rect)) {
      throw Error('overlay bounds or level not accepted')
    }
    return {...geometry,coverage}
  }
  if (preferredOverlayCoverage(platform)==='display') {
    try { return setCoverage('display') }
    catch { return setCoverage('workArea') }
  }
  return setCoverage('workArea')
}

// A Dock/taskbar work-area update is not loss of the display. Refit only the
// existing overlay on the same unchanged physical display, retaining the
// accepted full-display (or fallback) coverage and original shield deadline.
// Never recreate a window or repeatedly force its z-order over system UI.
function refitOverlayWorkArea({ display, changedMetrics, records }) {
  if (!Array.isArray(changedMetrics) || changedMetrics.length!==1 || changedMetrics[0]!=='workArea') return false
  const next=overlayGeometry(display)
  if (!next) return false
  const matches=[...records].filter(([,old])=>old.id===next.id)
  if (matches.length!==1) return false
  const [window,old]=matches[0]
  if (window.isDestroyed() || !sameRect(old.bounds,next.bounds) ||
      old.scaleFactor!==next.scaleFactor || old.rotation!==next.rotation ||
      !['display','workArea'].includes(old.coverage)) return false
  try {
    const rect=overlayRect(next,old.coverage)
    window.setBounds(rect)
    if (!sameRect(saneRect(window.getBounds()),rect)) return false
    records.set(window,{...next,coverage:old.coverage})
    return true
  } catch { return false }
}

module.exports={overlayGeometry,preferredOverlayCoverage,overlayRect,configureOverlayCoverage,refitOverlayWorkArea}
