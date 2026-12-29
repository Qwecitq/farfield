'use strict'
const { test }=require('node:test')
const assert=require('node:assert/strict')
const { TRUE_FLAGS,validSmokeResult,smokeExitCode }=require('./smoke-verdict.cjs')
const { runWatchedSmoke }=require('./run-smoke.cjs')
const expected={packaged:true,skipHealth:true,platform:'darwin'}
const result={packaged:true,...Object.fromEntries(TRUE_FLAGS.map(flag=>[flag,true])),
  acceptedOverlayCoverage:'display',armed:1,released:1,node:'undefined',relaySkipped:true}
test('successful status requires all real functional flags and actual zero exit',()=>{
  assert.equal(validSmokeResult(result,expected),true)
  assert.equal(smokeExitCode({code:0,result,expected}),0)
  assert.equal(smokeExitCode({code:0,result:null,expected}),1)
  assert.equal(smokeExitCode({code:0,result:{...result,hiddenFullDisplayCoverage:false},expected}),1)
  assert.equal(smokeExitCode({code:0,result:{...result,cleanTeardown:false},expected}),1)
  assert.equal(smokeExitCode({code:0,result:{...result,nativeUpgradeRequiresReenable:false},expected}),1)
  assert.equal(smokeExitCode({code:3,result,expected}),3)
  assert.equal(smokeExitCode({code:null,signal:'SIGTERM',result,expected}),1)
  assert.equal(smokeExitCode({code:0,terminating:true,failureCode:124,result,expected}),124)
  assert.equal(validSmokeResult({...result,acceptedOverlayCoverage:'workArea'},expected),false)
  assert.equal(validSmokeResult(result,{...expected,skipHealth:false}),false)
})
test('actual outer child watchdog never passes after successful-looking output followed by hang',async()=>{
  // A harmless test-only Node child prints valid flags and deliberately waits.
  // It owns the isolated test process group/profile and no user app is touched.
  const fake=`console.log(${JSON.stringify(JSON.stringify(result))});setInterval(()=>{},1000)`
  const run=await runWatchedSmoke({executable:process.execPath,args:['-e',fake],timeoutMs:1500,expected,streamOutput:false})
  assert.equal(run.result?.hiddenFullDisplayCoverage,true)
  assert.equal(run.timedOut,true)
  assert.equal(run.code,124)
  assert.equal(run.profileRemoved,true)
})
test('actual outer child accepts real zero exit and valid flags, rejects missing flags',async()=>{
  const fake=`console.log(${JSON.stringify(JSON.stringify(result))})`
  const good=await runWatchedSmoke({executable:process.execPath,args:['-e',fake],timeoutMs:5000,expected,streamOutput:false})
  assert.equal(good.childExitCode,0);assert.equal(good.timedOut,false);assert.equal(good.code,0);assert.equal(good.profileRemoved,true)
  const bad=await runWatchedSmoke({executable:process.execPath,args:['-e','console.log("no result")'],timeoutMs:5000,expected,streamOutput:false})
  assert.equal(bad.childExitCode,0);assert.equal(bad.code,1)
})
