'use strict'
const { test }=require('node:test')
const assert=require('node:assert/strict')
const { claimSingleInstance }=require('../src/single-instance.cjs')

test('secondary app quits before it can create a second controller/window',()=>{
  let quit=0, handlers=0
  const app={requestSingleInstanceLock:()=>false,quit:()=>quit++,on:()=>handlers++}
  assert.equal(claimSingleInstance(app,()=>{throw Error('secondary should never handle duplicate')}),false)
  assert.equal(quit,1)
  assert.equal(handlers,0)
})

test('primary second-instance signal invokes recovery without forwarding CLI arguments',()=>{
  let handler,received
  const app={requestSingleInstanceLock:()=>true,quit:()=>{throw Error('primary should not quit')},on:(event,fn)=>{assert.equal(event,'second-instance');handler=fn}}
  assert.equal(claimSingleInstance(app,(...args)=>{received=args}),true)
  handler({},['arbitrary','pairing-url'],'/ignored',{token:'ignored-secret'})
  assert.deepEqual(received,[])
})
