'use strict'

// Hidden actual Electron process-lock test. Both processes use a new shared
// temporary test profile; neither creates any visible windows or room data.
const { app } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { claimSingleInstance } = require('../src/single-instance.cjs')
const secondary = process.env.FARFIELD_INSTANCE_TEST_SECONDARY === '1'
const profile = secondary ? process.env.FARFIELD_INSTANCE_TEST_PROFILE : fs.mkdtempSync(path.join(os.tmpdir(),'farfield-instance-smoke-'))
app.setPath('userData', profile)
if (process.platform === 'darwin') app.setActivationPolicy('accessory')
let recovered=0
const primary = claimSingleInstance(app,()=>recovered++)
if (secondary) {
  // A second controller must never win the already-held profile lock.
  if (primary) { console.error('Secondary unexpectedly acquired the profile lock.'); app.exit(2) }
  else console.log('Secondary rejected.')
} else if (!primary) {
  console.error('Primary unexpectedly rejected.')
  app.exit(1)
} else {
  const timeout=setTimeout(()=>{console.error('Instance test timed out.');app.exit(1)},20000)
  app.on('quit',()=>{clearTimeout(timeout);try{fs.rmSync(profile,{recursive:true,force:true})}catch{}})
  app.whenReady().then(()=>{
    const child=spawn(process.execPath,[__filename],{
      env:{...process.env,FARFIELD_INSTANCE_TEST_SECONDARY:'1',FARFIELD_INSTANCE_TEST_PROFILE:profile},
      stdio:['ignore','pipe','pipe'],
    })
    let result=''
    child.stdout.on('data',x=>result+=x)
    child.stderr.on('data',()=>{})
    child.on('error',()=>app.exit(1))
    child.on('exit',code=>{
      const successful=code===0 && result.includes('Secondary rejected.') && recovered===1
      console.log(JSON.stringify({primary,secondaryRejected:code===0,recoveryEvents:recovered,successful}))
      app.exit(successful?0:1)
    })
  })
}
