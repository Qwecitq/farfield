'use strict'

// Outer wall-clock watchdog: a synchronous Electron/native call may block
// the smoke's own JS timeout. Only the isolated test process/group is managed.
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { parseSmokeResult, smokeExitCode } = require('./smoke-verdict.cjs')

function runWatchedSmoke({executable,args,env=process.env,timeoutMs=90_000,expected,streamOutput=true,handleSignals=false}) {
  return new Promise(resolve=>{
    const profile=fs.mkdtempSync(path.join(os.tmpdir(),'farfield-desktop-smoke-'))
    const grouped=process.platform!=='win32'
    const child=spawn(executable,args,{
      stdio:['ignore','pipe','pipe'],detached:grouped,
      env:{...env,FARFIELD_SMOKE_PROFILE:profile},
    })
    // Do not inherit runner stdout directly into Electron helpers; a leftover
    // helper must not retain the CI shell's pipe after the main process exits.
    if(streamOutput){child.stdout.pipe(process.stdout,{end:false});child.stderr.pipe(process.stderr,{end:false})}
    // Keep only a bounded tail for independent result validation.
    let stdout=''
    child.stdout.on('data',chunk=>{stdout=(stdout+chunk.toString()).slice(-65_536)})
    if(!streamOutput)child.stderr.resume()
    let terminating=false,finished=false,failureCode=124,force
    function stop(signal){
      try{
        if(grouped&&child.pid)process.kill(-child.pid,signal)
        else child.kill(signal)
      }catch{/* already exited */}
    }
    function finish(code,signal){
      if(finished)return
      finished=true
      clearTimeout(timer);clearTimeout(force)
      if(handleSignals){
        process.removeListener('SIGINT',interrupt)
        process.removeListener('SIGTERM',terminateSignal)
      }
      // Shut down only any residual helpers in the explicitly detached test group
      // after the main child's exit; never kill unrelated user processes.
      if(grouped)stop('SIGTERM')
      // Allow buffered test output to flush, but do not wait on orphan pipes.
      setTimeout(()=>{
        const result=parseSmokeResult(stdout)
        const verdict=smokeExitCode({code,signal,terminating,failureCode,result,expected})
        child.stdout.destroy();child.stderr.destroy()
        try{fs.rmSync(profile,{recursive:true,force:true})}
        catch{if(streamOutput)console.error('[farfield-smoke] temporary test profile cleanup incomplete')}
        if(streamOutput&&verdict!==0)console.error('[farfield-smoke outer watchdog] unsuccessful exit or incomplete test flags')
        resolve({code:verdict,childExitCode:code,signal,timedOut:terminating&&failureCode===124,
          result,profileRemoved:!fs.existsSync(profile)})
      },250)
    }
    function terminate(code,reason){
      if(finished||terminating)return
      terminating=true;failureCode=code
      if(streamOutput)console.error('[farfield-smoke outer watchdog]',reason)
      stop('SIGTERM')
      force=setTimeout(()=>{stop('SIGKILL');finish(null,'SIGKILL')},5000)
    }
    const interrupt=()=>terminate(130,'interrupted')
    const terminateSignal=()=>terminate(143,'terminated')
    const timer=setTimeout(()=>terminate(124,'exceeded deadline; terminating isolated test process group'),timeoutMs)
    if(handleSignals){process.once('SIGINT',interrupt);process.once('SIGTERM',terminateSignal)}
    child.once('error',error=>{
      if(streamOutput)console.error('[farfield-smoke outer watchdog] launch failed:',error.message)
      finish(1,null)
    })
    child.once('exit',(code,signal)=>{
      if(streamOutput)console.log('[farfield-smoke outer watchdog] actual child exit:',code??signal)
      finish(code,signal)
    })
  })
}

if(require.main===module){
  const electron=require('electron')
  runWatchedSmoke({executable:electron,args:[path.join(__dirname,'smoke.cjs')],
    expected:{packaged:Boolean(process.env.FARFIELD_SMOKE_ASAR),skipHealth:process.env.FARFIELD_SMOKE_SKIP_HEALTH==='1'},
    handleSignals:true}).then(({code})=>{process.exitCode=code},error=>{
      console.error('[farfield-smoke outer watchdog]',error.message);process.exitCode=1
    })
}
module.exports={runWatchedSmoke}
