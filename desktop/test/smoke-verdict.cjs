'use strict'

const TRUE_FLAGS = Object.freeze([
  'cleanTeardown','floatRendered','floatSingleWindow','floatStaleUnavailable','floatDismissed','floatActualAppMirror',
  'hiddenFullDisplayCoverage','nativeUpgradeRequiresReenable','hiddenWorkAreaRefit',
  'rendered','bridge','inactive','accepted','retired','replayRejected',
])

function parseSmokeResult(stdout) {
  for (const line of stdout.trim().split(/\r?\n/).reverse()) {
    if (!line.trim().startsWith('{')) continue
    try {
      const value=JSON.parse(line)
      if (value && typeof value.packaged==='boolean') return value
    } catch { /* non-result log */ }
  }
  return null
}

function validSmokeResult(result,{packaged,skipHealth,platform=process.platform}) {
  if (!result || result.packaged!==packaged || !TRUE_FLAGS.every(key=>result[key]===true)) return false
  const expectedCoverage=platform==='darwin'||platform==='win32'?'display':'workArea'
  if (result.acceptedOverlayCoverage!==expectedCoverage || result.armed!==1 ||
      result.released!==1 || result.node!=='undefined' || result.relaySkipped!==skipHealth) return false
  return skipHealth || (result.relay===true && result.relayStatus===200 && result.relayTimerSync===1)
}

function smokeExitCode({code,signal,terminating,failureCode,result,expected}) {
  // A hung process, nonzero exit, or missing/invalid flags never passes,
  // even if its last output happens to contain a successful JSON object.
  if (terminating) return failureCode
  if (signal || code!==0) return Number.isInteger(code) && code!==0 ? code : 1
  return validSmokeResult(result,expected)?0:1
}
module.exports={TRUE_FLAGS,parseSmokeResult,validSmokeResult,smokeExitCode}
