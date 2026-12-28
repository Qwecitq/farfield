'use strict'
const { test }=require('node:test')
const assert=require('node:assert/strict')
const { overlayGeometry,preferredOverlayCoverage,overlayRect,configureOverlayCoverage,refitOverlayWorkArea }=require('../src/overlay-geometry.cjs')
const { ShieldController }=require('../src/shield.cjs')
function display(changes={}){
  return {id:10,bounds:{x:-1920,y:0,width:1920,height:1080},workArea:{x:-1920,y:24,width:1920,height:1056},scaleFactor:1,rotation:0,...changes}
}
function fakeWindow(){
  let bounds,alwaysOnTop=false
  const levels=[]
  return {
    levels,isDestroyed:()=>false,isAlwaysOnTop:()=>alwaysOnTop,getBounds:()=>bounds,
    setBounds:rect=>{bounds={...rect}},
    setAlwaysOnTop:(value,level)=>{alwaysOnTop=value;levels.push(level)}
  }
}
test('Mac and Windows full display includes menu/Dock/taskbar using the minimum above-bar level',()=>{
  const geometry=overlayGeometry(display())
  for(const platform of ['darwin','win32']){
    const win=fakeWindow()
    assert.equal(preferredOverlayCoverage(platform),'display')
    assert.deepEqual(overlayRect(geometry,'display'),display().bounds)
    const record=configureOverlayCoverage(win,geometry,platform)
    assert.equal(record.coverage,'display')
    assert.deepEqual(win.getBounds(),display().bounds)
    assert.deepEqual(win.levels,['pop-up-menu'])
  }
  const other=fakeWindow()
  assert.equal(configureOverlayCoverage(other,geometry,'linux').coverage,'workArea')
  assert.deepEqual(other.getBounds(),display().workArea)
  assert.deepEqual(other.levels,['floating'])
})
test('unsupported full coverage safely falls back to work area and ordinary floating level',()=>{
  const geometry=overlayGeometry(display())
  const unsupported=fakeWindow()
  const setLevel=unsupported.setAlwaysOnTop
  unsupported.setAlwaysOnTop=(value,level)=>{
    if(level==='pop-up-menu')throw Error('unsupported elevated level')
    setLevel(value,level)
  }
  assert.equal(configureOverlayCoverage(unsupported,geometry,'win32').coverage,'workArea')
  assert.deepEqual(unsupported.getBounds(),geometry.workArea)
  assert.deepEqual(unsupported.levels,['floating'])
  const constrained=fakeWindow()
  const setBounds=constrained.setBounds
  constrained.setBounds=rect=>setBounds(rect.height===geometry.bounds.height?geometry.workArea:rect)
  assert.equal(configureOverlayCoverage(constrained,geometry,'darwin').coverage,'workArea')
  assert.deepEqual(constrained.levels,['pop-up-menu','floating'])
  assert.deepEqual(constrained.getBounds(),geometry.workArea)
  const failed=fakeWindow();failed.setAlwaysOnTop=()=>{throw Error('no level')}
  assert.throws(()=>configureOverlayCoverage(failed,geometry,'darwin'))
})
test('same display Dock/taskbar work area change retains full display and original 20s deadline',()=>{
  let now=0,starts=0,stops=0
  const window=fakeWindow()
  const record=configureOverlayCoverage(window,overlayGeometry(display()),'darwin')
  const records=new Map([[window,record]])
  const shield=new ShieldController({now:()=>now,start:()=>starts++,stop:()=>stops++,override:()=>{}})
  const heartbeat=durationMs=>shield.apply({active:true,phase:'lookAway',breakId:'refit-20s',generation:1,durationMs})
  heartbeat(20_000)
  for(let second=1;second<20;second++){
    now=second*1000; shield.tick(); heartbeat((20-second)*1000)
    if(second===5){
      const changed=display({workArea:{x:-1920,y:0,width:1920,height:1030}})
      assert.equal(refitOverlayWorkArea({display:changed,changedMetrics:['workArea'],records}),true)
      assert.deepEqual(window.getBounds(),changed.bounds)
      assert.equal(records.get(window).coverage,'display')
      assert.deepEqual(window.levels,['pop-up-menu']) // do not repeatedly assert z-order
      assert.equal(shield.current.deadline,20_000)
    }
    assert.ok(shield.current)
  }
  now=20_000;shield.tick()
  assert.equal(shield.current,null)
  assert.equal(starts,1);assert.equal(stops,1)
})
test('work-area fallback retains work-area coverage during ordinary bar changes',()=>{
  const win=fakeWindow()
  const records=new Map([[win,configureOverlayCoverage(win,overlayGeometry(display()),'linux')]])
  const changed=display({workArea:{x:-1920,y:0,width:1920,height:1050}})
  assert.equal(refitOverlayWorkArea({display:changed,changedMetrics:['workArea'],records}),true)
  assert.deepEqual(win.getBounds(),changed.workArea)
  assert.equal(records.get(win).coverage,'workArea')
  assert.deepEqual(win.levels,['floating'])
})
test('topology, scale, rotation, unsupported metrics, invalid area or failed refit fail open',()=>{
  const win=fakeWindow()
  const records=new Map([[win,configureOverlayCoverage(win,overlayGeometry(display()),'darwin')]])
  const refit=(d,metrics=['workArea'])=>refitOverlayWorkArea({display:d,changedMetrics:metrics,records})
  for(const d of [
    display({id:11}),display({scaleFactor:2}),display({rotation:90}),
    display({bounds:{x:-1920,y:0,width:1900,height:1080}}),
    display({workArea:{x:-2000,y:0,width:1920,height:1080}}),
    display({workArea:{x:-1920,y:0,width:Infinity,height:1080}}),
    display({workArea:{x:-1920,y:0,width:1920,height:0}}),
  ])assert.equal(refit(d),false)
  assert.equal(refit(display(),['bounds','workArea']),false)
  assert.equal(refit(display(),['scaleFactor']),false)
  assert.equal(refit(display()),true)
  win.setBounds=()=>{throw Error('unavailable')}
  assert.equal(refit(display()),false)
  win.isDestroyed=()=>true
  assert.equal(refit(display()),false)
})
