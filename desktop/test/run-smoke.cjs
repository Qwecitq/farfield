'use strict'

// Outer wall-clock watchdog: the smoke's own JavaScript timeout cannot fire
// if a synchronous Electron/native WindowServer call blocks its main thread.
const { spawn } = require('node:child_process')
const path = require('node:path')
const electron = require('electron')
const timeoutMs = 90_000
const grouped = process.platform !== 'win32'
const child = spawn(electron, [path.join(__dirname, 'smoke.cjs')], {
  stdio: 'inherit', detached: grouped, env: process.env,
})
let timedOut = false, force
function stop(signal) {
  try {
    if (grouped && child.pid) process.kill(-child.pid,signal)
    else child.kill(signal)
  } catch { /* process already exited */ }
}
const timer = setTimeout(() => {
  timedOut = true
  console.error('[farfield-smoke outer watchdog] exceeded 90s; terminating only the isolated test process group')
  stop('SIGTERM')
  force=setTimeout(()=>{stop('SIGKILL');process.exit(124)},5000)
}, timeoutMs)
child.once('error',error=>{
  clearTimeout(timer);clearTimeout(force)
  console.error('[farfield-smoke outer watchdog] launch failed:',error.message)
  process.exitCode=1
})
child.once('exit',(code,signal)=>{
  clearTimeout(timer);clearTimeout(force)
  if (timedOut) process.exitCode=124
  else process.exitCode=code ?? (signal?1:0)
})
