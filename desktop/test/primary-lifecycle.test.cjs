'use strict'
const { test }=require('node:test')
const assert=require('node:assert/strict')
const { EventEmitter }=require('node:events')
const { ShieldController }=require('../src/shield.cjs')
const { wirePrimaryLifecycle }=require('../src/primary-lifecycle.cjs')

function fixture(){
  let now=0, starts=0, stops=0, floatingClosed=0, appClosed=0
  const shield=new ShieldController({now:()=>now,start:()=>starts++,stop:()=>stops++,override:()=>{}})
  const window=new EventEmitter();window.webContents=new EventEmitter()
  wirePrimaryLifecycle(window,{shield,floating:{close:()=>floatingClosed++},onClose:()=>appClosed++})
  const heartbeat=ms=>shield.apply({active:true,phase:'lookAway',breakId:'healthy-20-s',generation:1,durationMs:ms})
  return {shield,window,heartbeat,advance(ms){now+=ms;shield.tick()},counts:()=>({starts,stops,floatingClosed,appClosed})}
}

test('healthy native 20-second Look Away persists across ordinary focus/hide/minimize until deadline',()=>{
  const {shield,window,heartbeat,advance,counts}=fixture()
  assert.equal(heartbeat(20_000),true)
  for(let second=1;second<20;second++){
    advance(1_000)
    if(second===2) window.emit('blur')
    if(second===3) window.emit('hide')
    if(second===4) window.emit('minimize')
    if(second===10) window.emit('restore')
    assert.equal(heartbeat((20-second)*1_000),true)
    assert.ok(shield.current,'healthy shield ended at '+second+'s')
  }
  advance(999); assert.ok(shield.current)
  advance(1); assert.equal(shield.current,null)
  assert.deepEqual(counts(),{starts:1,stops:1,floatingClosed:0,appClosed:0})
})

test('genuine primary crash/unresponsive/navigation still releases, pauses and heartbeat loss still fail open',()=>{
  for(const event of ['render-process-gone','unresponsive','navigation']){
    const {window,shield,heartbeat}=fixture()
    heartbeat(20_000)
    if(event==='navigation') window.webContents.emit('did-start-navigation',{},'https://example.invalid',false,true)
    else window.webContents.emit(event)
    assert.equal(shield.current,null)
  }
  const pause=fixture();pause.heartbeat(20_000);pause.shield.apply({active:false,breakId:'healthy-20-s',generation:1});assert.equal(pause.shield.current,null)
  const stale=fixture();stale.heartbeat(20_000);stale.advance(5_001);assert.equal(stale.shield.current,null)
  const override=fixture();override.heartbeat(20_000);override.shield.override();assert.equal(override.shield.current,null)
})
