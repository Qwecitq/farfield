'use strict'
// Integration smoke test: hidden sandboxed window using isolated temporary
// user data. No overlay, global key capture, writes to the live room relay,
// Chrome profile, OS permission prompt or actual desktop window.
const { app, BrowserWindow, ipcMain } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
// Optionally test the exact packaged ASAR source/bundle using the same
// pinned Electron runtime, instead of a source checkout. This never launches
// the real visible app or overlays.
const archive = process.env.FARFIELD_SMOKE_ASAR
const skipHealth = process.env.FARFIELD_SMOKE_SKIP_HEALTH === '1'
const sourceRoot = archive ? path.join(path.resolve(archive), 'src') : path.resolve(__dirname, '../src')
const dist = archive ? path.join(path.resolve(archive), 'dist') : path.resolve(__dirname, '../../dist')
const { APP_URL, trustedRoute, isTopFrame } = require(path.join(sourceRoot,'paths.cjs'))
const { configureSession } = require(path.join(sourceRoot,'local-session.cjs'))
const { ShieldController } = require(path.join(sourceRoot,'shield.cjs'))
const { performance } = require('node:perf_hooks')
const profile = fs.mkdtempSync(path.join(os.tmpdir(),'farfield-desktop-smoke-'))
app.setPath('userData',profile)
app.disableHardwareAcceleration()
if (process.platform === 'darwin') app.setActivationPolicy('accessory')
let window
const timeout = setTimeout(() => { console.error('Desktop smoke timed out.'); app.exit(1) }, 30_000)
app.on('quit', () => { clearTimeout(timeout); try { fs.rmSync(profile,{recursive:true,force:true}) } catch {} })
app.whenReady().then(async () => {
  const ses = await configureSession({partition:'persist:smoke',dist,getMainWindow:()=>window})
  window = new BrowserWindow({show:false,webPreferences:{
    session:ses,preload:path.join(sourceRoot,'preload.cjs'),
    sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,devTools:false,
  }})
  // Use the production controller and sender checks, but inert start/stop
  // callbacks: this exercises real IPC without ever creating OS overlays.
  let armed=0, released=0
  const shield = new ShieldController({now:()=>performance.now(),start:()=>armed++,stop:()=>released++,override:()=>{}})
  ipcMain.handle('farfield:break-shield',(event,request)=>
    isTopFrame(event,window) && trustedRoute(event.senderFrame.url) && shield.apply(request))
  await window.loadURL(APP_URL)
  const result=await window.webContents.executeJavaScript(`(async ()=>{
    const app = document.getElementById('root')
    const until=Date.now()+10000
    while(!app.childNodes.length && Date.now()<until) await new Promise(r=>setTimeout(r,100))
    let relay = null
    try {
      if (${JSON.stringify(skipHealth)}) relay={skipped:true}
      else {
      const response=await fetch('https://farfield-relay.qwecitq.workers.dev/health',{signal:AbortSignal.timeout(8000)})
      relay={status:response.status,ok:response.ok,body:await response.json()}
      }
    } catch(e) { relay={error:e.name} }
    const bridge = window.farfieldDesktop
    const inactive = await bridge?.setBreakShield({active:false})
    const active = {active:true,breakId:'isolated-smoke-test',generation:1000,durationMs:20000,phase:'lookAway'}
    const accepted = await bridge?.setBreakShield(active)
    const retired = await bridge?.setBreakShield({active:false,breakId:active.breakId,generation:active.generation})
    const replayRejected = (await bridge?.setBreakShield(active)) === false
    return {rendered:app.childNodes.length>0,bridge:typeof bridge?.setBreakShield==='function',
      inactive,accepted,retired,replayRejected,node:typeof window.require,relay}
  })()`)
  console.log(JSON.stringify({packaged:Boolean(archive),rendered:result.rendered,bridge:result.bridge,inactive:result.inactive,accepted:result.accepted,retired:result.retired,replayRejected:result.replayRejected,armed,released,node:result.node,relaySkipped:result.relay?.skipped??false,relay:result.relay?.ok,relayStatus:result.relay?.status,relayTimerSync:result.relay?.body?.timerSync}))
  if(!result.rendered || !result.bridge || !result.inactive || !result.accepted || !result.retired || !result.replayRejected || armed!==1 || released!==1 || result.node!=='undefined' || (!skipHealth && !result.relay?.ok)) throw Error('smoke assertions failed')
  window.destroy(); app.exit(0)
}).catch(error=>{console.error('Smoke failed:',error.message); if(window&&!window.isDestroyed())window.destroy(); app.exit(1)})
