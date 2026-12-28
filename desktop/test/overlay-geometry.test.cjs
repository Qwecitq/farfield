'use strict'
const { test }=require('node:test')
const assert=require('node:assert/strict')
const { overlayGeometry,refitOverlayWorkArea }=require('../src/overlay-geometry.cjs')
const { ShieldController }=require('../src/shield.cjs')
function display(changes={}){
  return {id:10,bounds:{x:-1920,y:0,width:1920,height:1080},workArea:{x:-1920,y:24,width:1920,height:1056},scaleFactor:1,rotation:0,...changes}
}
test('same display Dock/taskbar-only work area refits existing window without extending the 20s shield',()=>{
  let now=0,lastBounds,starts=0,stops=0
  const window={isDestroyed:()=>false,setBounds:bounds=>{lastBounds=bounds}}
  const records=new Map([[window,overlayGeometry(display())]])
  const shield=new ShieldController({now:()=>now,start:()=>starts++,stop:()=>stops++,override:()=>{}})
  const heartbeat=durationMs=>shield.apply({active:true,phase:'lookAway',breakId:'refit-20s',generation:1,durationMs})
  heartbeat(20_000)
  for(let second=1;second<20;second++){
    now=second*1000; shield.tick(); heartbeat((20-second)*1000)
    if(second===5){
      const changed=display({workArea:{x:-1920,y:0,width:1920,height:1080}})
      assert.equal(refitOverlayWorkArea({display:changed,changedMetrics:['workArea'],records}),true)
      assert.deepEqual(lastBounds,changed.workArea)
      assert.equal(shield.current.deadline,20_000)
    }
    assert.ok(shield.current)
  }
  now=20_000;shield.tick()
  assert.equal(shield.current,null)
  assert.equal(starts,1);assert.equal(stops,1)
})

test('topology, scale, rotation, unsupported metrics, invalid area or failed refit fail open',()=>{
  const win={isDestroyed:()=>false,setBounds:()=>{}}
  const records=new Map([[win,overlayGeometry(display())]])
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
  assert.equal(refit(display(),undefined),true)
  win.setBounds=()=>{throw Error('unavailable')}
  assert.equal(refit(display()),false)
  win.isDestroyed=()=>true
  assert.equal(refit(display()),false)
})
