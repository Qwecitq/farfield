'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { ShieldController, parseShieldRequest, isOverrideKey, MAX_DURATION } = require('../src/shield.cjs')
const msg = (durationMs=20_000, phase='lookAway') => ({ active: true, durationMs, phase })
function fixture() {
  let time=0, starts=0, stops=0, overrides=0
  const shield = new ShieldController({
    now: () => time, start: () => starts++, stop: () => stops++, override: () => overrides++,
  })
  return { shield, advance(ms) { time+=ms; shield.tick() }, counts() {return { starts, stops, overrides }} }
}
test('only exact finite native shield messages; cap independently of renderer', () => {
  assert.deepEqual(parseShieldRequest({active:false}), {active:false})
  assert.equal(parseShieldRequest(msg(Infinity)),null)
  assert.equal(parseShieldRequest(msg(-1)),null)
  assert.equal(parseShieldRequest(msg(20,'focus')),null)
  assert.equal(parseShieldRequest({...msg(),cmd:'anything'}),null)
  assert.equal(parseShieldRequest({active:'true'}),null)
  assert.equal(parseShieldRequest(msg(3_600_000)).durationMs, MAX_DURATION.lookAway)
  assert.equal(parseShieldRequest(msg(86_400_000,'walkAway')).durationMs, MAX_DURATION.walkAway)
})
test('never extend initial local deadline even if remote duration increases', () => {
  const {shield, advance, counts}=fixture()
  shield.apply(msg(4_000))
  advance(2_000)
  shield.apply(msg(30_000))
  assert.equal(shield.current.deadline,4_000)
  advance(2_000)
  assert.equal(shield.current,null)
  assert.equal(shield.apply(msg()),false)
  assert.deepEqual(counts(), {starts:1,stops:1,overrides:0})
})
test('watchdog releases on renderer heartbeat loss; false and invalid release',()=>{
  const {shield,advance,counts}=fixture()
  shield.apply(msg()); advance(5_001)
  assert.equal(shield.current,null)
  assert.equal(shield.apply(msg()),false)
  shield.apply({active:false}); advance(20_000); shield.apply(msg()); shield.apply({active:false})
  shield.apply(msg()); shield.apply({active:true,durationMs:NaN,phase:'lookAway'})
  assert.deepEqual(counts(),{starts:3,stops:3,overrides:0})
})
test('override releases all and latches until inactive',()=>{
  const {shield,advance,counts}=fixture()
  shield.apply(msg()); shield.override()
  assert.equal(shield.apply(msg()),false)
  shield.apply({active:false}); assert.equal(shield.apply(msg()),false)
  advance(20_000); assert.equal(shield.apply(msg()),true)
  assert.deepEqual(counts(),{starts:2,stops:1,overrides:1})
})
test('pause/phase mismatch and local time decrease fail open',()=>{
  const {shield,advance}=fixture()
  shield.apply(msg()); advance(1_000); shield.apply(msg(100))
  advance(101); assert.equal(shield.current,null)
  shield.apply({active:false}); shield.apply(msg()); shield.apply(msg(60_000,'walkAway'))
  assert.equal(shield.current,null)
})
test('only Ctrl+Delete, Ctrl+Backspace, or Escape on focused window',()=>{
  assert.equal(isOverrideKey({type:'keyDown',key:'Delete',control:true}),true)
  assert.equal(isOverrideKey({type:'keyDown',key:'Backspace',control:true}),true)
  assert.equal(isOverrideKey({type:'keyDown',key:'Escape'}),true)
  assert.equal(isOverrideKey({type:'keyDown',key:'Delete'}),false)
  assert.equal(isOverrideKey({type:'keyUp',key:'Escape'}),false)
  assert.equal(isOverrideKey({type:'keyDown',key:'Escape',isAutoRepeat:true}),false)
})

test('an idle minimized or reloaded main window does not prevent a later break',()=>{
  const {shield}=fixture()
  shield.release(true)
  assert.equal(shield.apply(msg()),true)
})
