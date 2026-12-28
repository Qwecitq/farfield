'use strict'
// Integration smoke test: hidden sandboxed window using isolated temporary
// user data. No overlay, global key capture, writes to the live room relay,
// Chrome profile, OS permission prompt or actual desktop window.
const { app, BrowserWindow, ipcMain } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { APP_URL, trustedRoute, isTopFrame } = require('../src/paths.cjs')
const { configureSession } = require('../src/local-session.cjs')
const profile = fs.mkdtempSync(path.join(os.tmpdir(),'farfield-desktop-smoke-'))
app.setPath('userData',profile)
app.disableHardwareAcceleration()
if (process.platform === 'darwin') app.setActivationPolicy('accessory')
let window
const timeout = setTimeout(() => { console.error('Desktop smoke timed out.'); app.exit(1) }, 30_000)
app.on('quit', () => { clearTimeout(timeout); try { fs.rmSync(profile,{recursive:true,force:true}) } catch {} })
app.whenReady().then(async () => {
  const ses = await configureSession({partition:'persist:smoke',dist:path.resolve(__dirname,'../../dist'),getMainWindow:()=>window})
  window = new BrowserWindow({show:false,webPreferences:{
    session:ses,preload:path.join(__dirname,'../src/preload.cjs'),
    sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,devTools:false,
  }})
  // The smoke handler does not create overlays and accepts only inactive.
  ipcMain.handle('farfield:break-shield',(event,request)=>isTopFrame(event,window) && trustedRoute(event.senderFrame.url) && request.active===false)
  await window.loadURL(APP_URL)
  const result=await window.webContents.executeJavaScript(`(async ()=>{
    const app = document.getElementById('root')
    const until=Date.now()+10000
    while(!app.childNodes.length && Date.now()<until) await new Promise(r=>setTimeout(r,100))
    let relay = null
    try {
      const response=await fetch('https://farfield-relay.qwecitq.workers.dev/health',{signal:AbortSignal.timeout(8000)})
      relay={status:response.status,ok:response.ok,body:await response.json()}
    } catch(e) { relay={error:e.name} }
    return {rendered:app.childNodes.length>0,bridge:typeof window.farfieldDesktop?.setBreakShield==='function',
      inactive:await window.farfieldDesktop?.setBreakShield({active:false}),node:typeof window.require,relay}
  })()`)
  console.log(JSON.stringify({rendered:result.rendered,bridge:result.bridge,inactive:result.inactive,node:result.node,relay:result.relay?.ok,relayStatus:result.relay?.status,relayTimerSync:result.relay?.body?.timerSync}))
  if(!result.rendered || !result.bridge || !result.inactive || result.node!=='undefined' || !result.relay?.ok) throw Error('smoke assertions failed')
  window.destroy(); app.exit(0)
}).catch(error=>{console.error('Smoke failed:',error.message); if(window&&!window.isDestroyed())window.destroy(); app.exit(1)})
