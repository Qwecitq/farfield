'use strict'

// Outer wall-clock watchdog: a synchronous Electron/native call may block
// the smoke's own JS timeout. Only the isolated test process/group is managed.
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const electron = require('electron')
const timeoutMs = 90_000
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'farfield-desktop-smoke-'))
const grouped = process.platform !== 'win32'
const child = spawn(electron, [path.join(__dirname, 'smoke.cjs')], {
  stdio: ['ignore','pipe','pipe'], detached: grouped,
  env: { ...process.env, FARFIELD_SMOKE_PROFILE: profile },
})
// Do not inherit runner stdout directly into Electron helpers; a leftover
// helper must not retain the CI shell's pipe after the main process exits.
child.stdout.pipe(process.stdout,{end:false})
child.stderr.pipe(process.stderr,{end:false})
let terminating = false, finished = false, failureCode = 124, force
function stop(signal) {
  try {
    if (grouped && child.pid) process.kill(-child.pid,signal)
    else child.kill(signal)
  } catch { /* process already exited */ }
}
function finish(code) {
  if (finished) return
  finished=true
  clearTimeout(timer);clearTimeout(force)
  // The main Electron process has exited. Shut down any remaining helpers
  // in this explicitly detached test group, not other user applications.
  if (grouped) stop('SIGTERM')
  // Flush already-buffered output; never wait indefinitely on an orphan's
  // pipe and never delete the profile from within the Electron quit event.
  setTimeout(()=>{
    child.stdout.destroy();child.stderr.destroy()
    try { fs.rmSync(profile,{recursive:true,force:true}) }
    catch { console.error('[farfield-smoke] temporary test profile cleanup incomplete') }
    process.exitCode=code
  },250)
}
function terminate(code,reason) {
  if (finished || terminating) return
  terminating=true;failureCode=code
  console.error('[farfield-smoke outer watchdog]',reason)
  stop('SIGTERM')
  force=setTimeout(()=>{stop('SIGKILL');finish(failureCode)},5000)
}
const timer=setTimeout(()=>terminate(124,'exceeded 90s; terminating isolated test process group'),timeoutMs)
process.once('SIGINT',()=>terminate(130,'interrupted'))
process.once('SIGTERM',()=>terminate(143,'terminated'))
child.once('error',error=>{
  console.error('[farfield-smoke outer watchdog] launch failed:',error.message)
  finish(1)
})
child.once('exit',(code,signal)=>{
  console.log('[farfield-smoke outer watchdog] actual child exit:',code??signal)
  // Never reinterpret a successful JSON line as a successful test. Require
  // a genuine zero exit within the deadline, otherwise the release gate fails.
  finish(terminating?failureCode:code??1)
})
