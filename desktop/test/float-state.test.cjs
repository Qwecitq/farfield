'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { FloatTimerState, parseFloatSnapshot, MAX_REMAINING_MS, STALE_AFTER_MS } = require('../src/float-state.cjs')
const snap=(remainingMs=20_000,phase='focus',uncertain=false,actionToken='0123456789abcdef01234567')=>({remainingMs,phase,uncertain,actionToken})

test('strict display-only snapshot schema rejects secrets, commands and invalid times',()=>{
  assert.deepEqual(parseFloatSnapshot(snap()),snap())
  assert.equal(parseFloatSnapshot({...snap(),roomToken:'private'}),null)
  assert.equal(parseFloatSnapshot({...snap(),action:'pause'}),null)
  assert.equal(parseFloatSnapshot(snap(-1)),null)
  assert.equal(parseFloatSnapshot(snap(Infinity)),null)
  assert.equal(parseFloatSnapshot(snap(NaN)),null)
  assert.equal(parseFloatSnapshot(snap(MAX_REMAINING_MS+1)),null)
  assert.equal(parseFloatSnapshot(snap(50,'unknown')),null)
  assert.equal(parseFloatSnapshot(snap(50,'focus','false')),null)
})

test('secondary timer mirrors authoritative snapshots; no independent drift',()=>{
  let now=0, sent=[]
  const state=new FloatTimerState({now:()=>now,publish:s=>sent.push(s)})
  assert.equal(state.set(snap(20_000)),true)
  now+=1_000; state.tick()
  assert.deepEqual(state.current(),snap(20_000)) // does not invent elapsed time
  assert.equal(state.set(snap(19_000,'focus')),true)
  assert.equal(state.set(snap(19_000,'paused')),true)
  assert.deepEqual(state.current(),snap(19_000,'paused'))
  assert.equal(state.set(snap(10_000,'micro_break',true)),true)
  assert.deepEqual(sent.at(-1),snap(10_000,'micro_break',true))
})

test('a stale, invalid or cleared primary snapshot shows unavailable until fresh update',()=>{
  let now=0, sent=[]
  const state=new FloatTimerState({now:()=>now,publish:s=>sent.push(s)})
  state.set(snap())
  now=STALE_AFTER_MS; state.tick()
  assert.equal(state.current(),null)
  assert.equal(sent.at(-1),null)
  state.set(snap(15_000,'focus')); assert.equal(state.current().remainingMs,15_000)
  assert.equal(state.set({...snap(),token:'unexpected'}),false)
  assert.equal(state.current(),null)
  state.set(snap()); state.clear()
  assert.equal(state.current(),null)
})
