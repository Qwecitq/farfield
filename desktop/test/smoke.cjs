'use strict'
// Integration smoke test: hidden sandboxed window using isolated temporary
// user data. No overlay, global key capture, writes to the live room relay,
// Chrome profile, OS permission prompt or actual desktop window.
const { app, BrowserWindow, ipcMain, screen } = require('electron')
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
const { FloatTimerWindow } = require(path.join(sourceRoot,'float-window.cjs'))
const { wirePrimaryLifecycle } = require(path.join(sourceRoot,'primary-lifecycle.cjs'))
const { overlayGeometry, preferredOverlayCoverage, overlayRect, configureOverlayCoverage, refitOverlayWorkArea } = require(path.join(sourceRoot,'overlay-geometry.cjs'))
const { performance } = require('node:perf_hooks')
const profile = process.env.FARFIELD_SMOKE_PROFILE
if (!profile || !path.basename(profile).startsWith('farfield-desktop-smoke-')) {
  throw Error('Use npm run smoke --prefix desktop to create an isolated test profile')
}
app.setPath('userData',profile)
app.disableHardwareAcceleration()
if (process.platform === 'darwin') app.setActivationPolicy('accessory')
let window, floating, refitWindow
const stage = name => console.log('[farfield-smoke stage]', name)
const timeout = setTimeout(() => { console.error('Desktop smoke timed out.'); app.exit(1) }, 45_000)
// Prevent implicit last-window auto-quit while the isolated smoke session is
// quiesced. The successful path requests normal app.quit() only after teardown.
app.on('window-all-closed', () => stage('all hidden windows closed'))
app.on('quit', () => { clearTimeout(timeout); stage('quit event (profile cleanup delegated to parent)') })
app.whenReady().then(async () => {
  stage('ready: configure isolated session')
  const ses = await configureSession({partition:'persist:smoke',dist,getMainWindow:()=>window})
  stage('create hidden primary')
  window = new BrowserWindow({show:false,webPreferences:{
    session:ses,preload:path.join(sourceRoot,'preload.cjs'),
    sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,devTools:false,backgroundThrottling:false,
  }})
  // Use the production controller and sender checks, but inert start/stop
  // callbacks: this exercises real IPC without ever creating OS overlays.
  let armed=0, released=0
  const shield = new ShieldController({now:()=>performance.now(),start:()=>armed++,stop:()=>released++,override:()=>{}})
  ipcMain.handle('farfield:break-shield',(event,request)=>
    isTopFrame(event,window) && trustedRoute(event.senderFrame.url) && shield.apply(request))
  // Same native float window manager/preload as production; presentation is
  // disabled via constructor dependency injection for this test only.
  let floatNow=0, floatClosed=0
  floating=new FloatTimerWindow({BrowserWindow,screen,sourceRoot,now:()=>floatNow,getMainWindow:()=>window,
    onAction:(phase,token)=>window.webContents.send('farfield:float-action',phase,token),onClosed:()=>{floatClosed++;window.webContents.send('farfield:float-closed')},present:false})
  wirePrimaryLifecycle(window,{shield,floating,onClose:()=>{}})
  ipcMain.handle('farfield:float-show',(event,snapshot)=>
    isTopFrame(event,window) && trustedRoute(event.senderFrame.url) && floating.show(snapshot))
  ipcMain.handle('farfield:float-update',(event,snapshot)=>
    isTopFrame(event,window) && trustedRoute(event.senderFrame.url) && floating.update(snapshot))
  ipcMain.on('farfield:float-action',(event,phase,token)=>floating.actionFrom(event,phase,token))
  ipcMain.on('farfield:float-close',event=>floating.closeFrom(event))
  stage('load hidden primary bundle')
  await window.loadURL(APP_URL)
  stage('primary loaded: test IPC and relay')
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
  stage('shield replay and bridge completed')
  // Exercise the real float preload and document via trusted main IPC.
  const show=await window.webContents.executeJavaScript(`(async()=>{
    const bridge=window.farfieldDesktop
    window.__floatCloseEvents=0
    window.__floatUnsubscribe=bridge.onFloatTimerClosed(()=>window.__floatCloseEvents++)
    return bridge.showFloatTimer({remainingMs:20000,actionToken:'0123456789abcdef01234567',phase:'micro_break',uncertain:false})
  })()`)
  stage('open hidden floating timer complete')
  const mini=floating.window, miniId=mini?.id
  if(!show || !mini || mini.isVisible()) throw Error('native floating window not hidden')
  async function readMini(expected) {
    const until=Date.now()+2000
    let value
    do {
      value=await mini.webContents.executeJavaScript(`({time:document.getElementById('time').textContent,phase:document.getElementById('phase').textContent,node:typeof window.require})`)
      if(value.time===expected) return value
      await new Promise(r=>setTimeout(r,25))
    } while(Date.now()<until)
    throw Error('floating display did not update')
  }
  const first=await readMini('00:20')
  const repeated=await window.webContents.executeJavaScript(`window.farfieldDesktop.showFloatTimer({remainingMs:19000,actionToken:'0123456789abcdef01234567',phase:'paused',uncertain:true})`)
  const subsequent=await readMini('00:19')
  const sameWindow=!!floating.window && floating.window.id===miniId
  const invalid=await window.webContents.executeJavaScript(`window.farfieldDesktop.updateFloatTimer({remainingMs:18000,actionToken:'0123456789abcdef01234567',phase:'focus',uncertain:false,roomToken:'invalid'})`)
  await readMini('--:--')
  const fresh=await window.webContents.executeJavaScript(`window.farfieldDesktop.updateFloatTimer({remainingMs:18000,actionToken:'0123456789abcdef01234567',phase:'focus',uncertain:false})`)
  await readMini('00:18')
  floatNow+=3001;floating.tick(false)
  const stale=await readMini('--:--')
  // Simulate a user clicking the real mini close button in this hidden test.
  await mini.webContents.executeJavaScript("document.getElementById('close').click()").catch(()=>{})
  const closeDeadline=Date.now()+2000
  while(floating.window && Date.now()<closeDeadline)await new Promise(r=>setTimeout(r,25))
  const closeEvents=await window.webContents.executeJavaScript('window.__floatCloseEvents')
  await window.webContents.executeJavaScript('window.__floatUnsubscribe()')
  const miniOk=first.phase==='Look away' && first.node==='undefined' && repeated && sameWindow &&
    subsequent.phase==='Paused · Sync uncertain' && !invalid && fresh && stale.phase==='Timer unavailable' &&
    !floating.window && floatClosed===1 && closeEvents===1
  stage('direct float snapshots/dismiss complete')
  // Exercise the actual bundled App button and its authoritative update hook.
  // All windows remain hidden; the test profile is unpaired and room-free.
  const click=label=>window.webContents.executeJavaScript(`(()=>{
    const button=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(label)})
    if(!button) return false
    button.click();return true
  })()`)
  const waitFor=async condition=>{
    const until=Date.now()+6000
    while(Date.now()<until){const result=await condition();if(result)return result;await new Promise(r=>setTimeout(r,50))}
    throw Error('native float UI did not reach expected state')
  }
  const actualFloatButton=await click('Float timer')
  if(!actualFloatButton)throw Error('native Float timer button missing')
  await waitFor(()=>floating.window && floating.ready)
  const uiMini=floating.window
  if(uiMini.isVisible())throw Error('UI test mini unexpectedly visible')
  const readUiMini=()=>uiMini.webContents.executeJavaScript(`({time:document.getElementById('time').textContent,phase:document.getElementById('phase').textContent})`)
  const idleUi=await waitFor(async()=>{const v=await readUiMini();return v.phase==='Ready'&&v.time!=='--:--'?v:false})
  await uiMini.webContents.executeJavaScript("document.getElementById('action').click()")
  await waitFor(async()=>{const v=await readUiMini();return v.phase==='Until eye rest'})
  const actualTick=await waitFor(async()=>{const v=await readUiMini();return v.time!==idleUi.time?v:false})
  await uiMini.webContents.executeJavaScript("document.getElementById('action').click()")
  const pausedUi=await waitFor(async()=>{const v=await readUiMini();return v.phase==='Paused'?v:false})
  if(!await click('Log'))throw Error('primary navigation missing')
  await new Promise(r=>setTimeout(r,700))
  const retainedUi=await readUiMini()
  await uiMini.webContents.executeJavaScript("document.getElementById('action').click()")
  await waitFor(async()=>{const v=await readUiMini();return v.phase==='Until eye rest'})
  await uiMini.webContents.executeJavaScript("document.getElementById('action').click()")
  await waitFor(async()=>{const v=await readUiMini();return v.phase==='Paused'})
  const actualUiMirror=actualTick.time!==idleUi.time && retainedUi.phase==='Paused' && retainedUi.time===pausedUi.time && floating.window===uiMini
  await uiMini.webContents.executeJavaScript("document.getElementById('close').click()").catch(()=>{})
  await waitFor(()=>floating.window===null)
  stage('actual App float mirror complete')
  // The actual same-display work-area refit adapter on a hidden window.
  const display=screen.getPrimaryDisplay()
  const geometry=overlayGeometry(display)
  if(!geometry)throw Error('test runner reported invalid display geometry')
  stage('construct hidden full-display window')
  refitWindow=new BrowserWindow({
    ...overlayRect(geometry, preferredOverlayCoverage()),show:false,frame:false,
    resizable:false,movable:false,fullscreenable:false,alwaysOnTop:true,skipTaskbar:true,
    webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}})
  stage('hidden full-display window constructed')
  // Trace the existing production adapter's calls to the real hidden native
  // window, without modifying their arguments, order or implementation.
  const traceWindow={}
  for (const method of ['setAlwaysOnTop','setBounds','getBounds','isAlwaysOnTop','isDestroyed']) {
    traceWindow[method]=(...args)=>{
      stage('native '+method+' begin')
      const value=refitWindow[method](...args)
      stage('native '+method+' end')
      return value
    }
  }
  stage('configure full-display coverage begin')
  const coverage=configureOverlayCoverage(traceWindow,geometry)
  stage('configure full-display coverage end')
  const expectedCoverage=preferredOverlayCoverage()
  const fullCoverageOk=coverage.coverage===expectedCoverage &&
    ['x','y','width','height'].every(key=>refitWindow.getBounds()[key]===overlayRect(geometry,expectedCoverage)[key]) &&
    refitWindow.isAlwaysOnTop() && !refitWindow.isVisible()
  stage('work-area refit begin')
  const refitOk=refitOverlayWorkArea({display,changedMetrics:['workArea'],records:new Map([[traceWindow,coverage]])}) && !refitWindow.isVisible()
  stage('work-area refit end')
  stage('destroy hidden full-display begin')
  refitWindow.destroy();refitWindow=null
  stage('destroy hidden full-display end')
  // Rehearse upgrading a prior native work-area opt-in in the isolated
  // hidden profile only. The published app must never auto-enable full cover.
  stage('upgrade migration: write isolated legacy profile')
  const legacy=await window.webContents.executeJavaScript(`(()=>{
    const raw=JSON.parse(localStorage.getItem('farfield.v1'))
    raw.settings.breakShieldEnabled=true
    raw.settings.alertVolume=37
    delete raw.settings.nativeShieldCoverageConsentVersion
    delete raw.settings.nativeShieldNeedsReenable
    localStorage.setItem('farfield.v1',JSON.stringify(raw))
    return {deviceId:raw.device.deviceId,volume:raw.settings.alertVolume}
  })()`)
  stage('upgrade migration: reload begin')
  await window.loadURL(APP_URL)
  stage('upgrade migration: reload end')
  await waitFor(()=>window.webContents.executeJavaScript(`[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Review and re-enable Break Shield')`))
  const migrated=await waitFor(async()=>{
    const state=await window.webContents.executeJavaScript(`JSON.parse(localStorage.getItem('farfield.v1'))`)
    return !state.settings.breakShieldEnabled && state.settings.nativeShieldNeedsReenable ? state : false
  })
  if(!await click('Review and re-enable Break Shield'))throw Error('upgrade review button missing')
  const checkbox=await window.webContents.executeJavaScript(`(()=>{
    const label=[...document.querySelectorAll('label')].find(l=>l.textContent.includes('Use optional break shield on this device'))
    const input=label?.querySelector('input[type=checkbox]')
    if(!input||input.checked)return false
    input.click();return true
  })()`)
  if(!checkbox)throw Error('old desktop shield was not disabled')
  const enabled=await waitFor(async()=>{
    const settings=await window.webContents.executeJavaScript(`JSON.parse(localStorage.getItem('farfield.v1')).settings`)
    return settings.breakShieldEnabled && settings.nativeShieldCoverageConsentVersion===1 && !settings.nativeShieldNeedsReenable
  })
  await window.loadURL(APP_URL)
  stage('upgrade migration: explicit consent/reload begin')
  const retainedConsent=await waitFor(()=>window.webContents.executeJavaScript(`(()=>{
    const raw=JSON.parse(localStorage.getItem('farfield.v1'))
    return !!document.getElementById('root').childNodes.length && raw.settings.breakShieldEnabled &&
      raw.settings.nativeShieldCoverageConsentVersion===1 && !raw.settings.nativeShieldNeedsReenable &&
      !document.body.textContent.includes('previous desktop shield was switched off')
  })()`))
  stage('upgrade migration: explicit consent/reload end')
  const migrationOk=enabled && retainedConsent && migrated.device.deviceId===legacy.deviceId &&
    migrated.settings.alertVolume===legacy.volume && armed===1
  const functionalReceipt = {packaged:Boolean(archive),floatRendered:miniOk,floatSingleWindow:sameWindow,floatStaleUnavailable:stale.phase==='Timer unavailable',floatDismissed:closeEvents===1,floatActualAppMirror:actualUiMirror,hiddenFullDisplayCoverage:fullCoverageOk,nativeUpgradeRequiresReenable:migrationOk,acceptedOverlayCoverage:coverage.coverage,hiddenWorkAreaRefit:refitOk,rendered:result.rendered,bridge:result.bridge,inactive:result.inactive,accepted:result.accepted,retired:result.retired,replayRejected:result.replayRejected,armed,released,node:result.node,relaySkipped:result.relay?.skipped??false,relay:result.relay?.ok,relayStatus:result.relay?.status,relayTimerSync:result.relay?.body?.timerSync}
  console.log(JSON.stringify({...functionalReceipt,cleanTeardown:false}))
  if(!miniOk || !actualUiMirror || !fullCoverageOk || !refitOk || !migrationOk || !result.rendered || !result.bridge || !result.inactive || !result.accepted || !result.retired || !result.replayRejected || armed!==1 || released!==1 || result.node!=='undefined' || (!skipHealth && !result.relay?.ok)) throw Error('smoke assertions failed')
  // In CI, Electron can emit 'quit' but stall in native finalization when an
  // active renderer, audio context, network handler, or worker is torn down
  // concurrently with app.exit(). Release the isolated resources explicitly
  // while Electron is fully running, then exercise ordinary app.quit().
  stage('teardown: release shield and mini window')
  shield.release(true)
  floating.close()
  if (refitWindow && !refitWindow.isDestroyed()) refitWindow.destroy()
  stage('teardown: navigate hidden primary away from the app')
  await window.loadURL('about:blank')
  stage('teardown: destroy hidden primary')
  window.destroy()
  if (BrowserWindow.getAllWindows().length!==0) throw Error('hidden windows survived teardown')
  stage('teardown: remove isolated IPC handlers')
  for (const channel of ['farfield:break-shield','farfield:float-show','farfield:float-update']) ipcMain.removeHandler(channel)
  for (const channel of ['farfield:float-close','farfield:float-action']) ipcMain.removeAllListeners(channel)
  stage('teardown: close isolated session resources')
  ses.setPermissionRequestHandler(null)
  ses.setPermissionCheckHandler(null)
  ses.flushStorageData()
  await ses.clearStorageData({storages:['serviceworkers','cachestorage']})
  await ses.closeAllConnections()
  ses.protocol.unhandle('https')
  ses.protocol.unhandle('http')
  stage('teardown: all isolated resources closed')
  // Yield a native event cycle after explicit destruction. No force exit,
  // no platform bypass: the WATCHDOG must still observe true child code zero.
  await new Promise(resolve=>setTimeout(resolve,100))
  console.log(JSON.stringify({...functionalReceipt,cleanTeardown:true}))
  stage('all assertions and explicit teardown passed: normal app.quit()')
  app.quit()
}).catch(error=>{console.error('Smoke failed:',error.message); app.exit(1)})
