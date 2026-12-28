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
  return a.x===b.x && a.y===b.y && a.width===b.width && a.height===b.height
}

// A Dock/taskbar work-area update is not loss of the display. Refit only the
// existing overlay on the same unchanged physical display; never create a
// replacement, extend its deadline, or cover outside the current work area.
function refitOverlayWorkArea({ display, changedMetrics, records }) {
  if (!Array.isArray(changedMetrics) || changedMetrics.length!==1 || changedMetrics[0]!=='workArea') return false
  const next=overlayGeometry(display)
  if (!next) return false
  const matches=[...records].filter(([,old])=>old.id===next.id)
  if (matches.length!==1) return false
  const [window,old]=matches[0]
  if (window.isDestroyed() || !sameRect(old.bounds,next.bounds) ||
      old.scaleFactor!==next.scaleFactor || old.rotation!==next.rotation) return false
  try {
    window.setBounds(next.workArea)
    records.set(window,next)
    return true
  } catch { return false }
}

module.exports={overlayGeometry,refitOverlayWorkArea}
