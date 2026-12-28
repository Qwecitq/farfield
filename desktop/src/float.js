'use strict'
const labels = Object.freeze({
  idle: 'Ready', focus: 'Until eye rest', micro_break: 'Look away',
  macro_break: 'Walk away', paused: 'Paused', snoozed: 'Snoozed',
})
const time = document.getElementById('time')
const phase = document.getElementById('phase')

// Snapshots are validated in the main process. The renderer draws only
// escaped text from those snapshots; it never increments its own clock.
function formatCountdown(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const tail = String(minutes).padStart(2, '0') + ':' + String(seconds).padStart(2, '0')
  return hours ? hours + ':' + tail : tail
}

window.farfieldFloat.onSnapshot(snapshot => {
  if (!snapshot) {
    time.textContent = '--:--'
    phase.textContent = 'Timer unavailable'
    return
  }
  const nextTime = formatCountdown(snapshot.remainingMs)
  const nextPhase = (labels[snapshot.phase] || 'Timer') + (snapshot.uncertain ? ' · Sync uncertain' : '')
  if (time.textContent !== nextTime) time.textContent = nextTime
  if (phase.textContent !== nextPhase) phase.textContent = nextPhase
})
document.getElementById('close').addEventListener('click', () => window.farfieldFloat.close())
window.addEventListener('keydown', event => {
  if (event.key === 'Escape') window.farfieldFloat.close()
})
