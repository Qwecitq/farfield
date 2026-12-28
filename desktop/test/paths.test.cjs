'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {trustedRoute,bundledAsset,isAllowedRelay,isTopFrame,APP_URL,RELAY_ORIGIN,CSP}=require('../src/paths.cjs')
test('navigation is exact origin and known local page only',()=>{
  assert.equal(trustedRoute(APP_URL+'#join=token'),true)
  assert.equal(trustedRoute(APP_URL+'stats?stats=1'),true)
  for (const url of ['file:///tmp/private', 'https://qwecitq.github.io.attacker.example/farfield/', APP_URL+'unexpected', APP_URL+'assets/index.js','https://user@qwecitq.github.io/farfield/']) assert.equal(trustedRoute(url),false)
})
test('local bundle asset resolution and traversal defense',()=>{
  assert.deepEqual(bundledAsset(APP_URL),{filename:'index.html',mime:'text/html; charset=utf-8'})
  assert.equal(bundledAsset(APP_URL+'assets/index-123.js').filename,'assets/index-123.js')
  for (const url of [APP_URL+'../other.js',APP_URL+'assets/%2e%2e/%2e%2e/.git/config',APP_URL+'assets/%2fetc/passwd',APP_URL+'assets/%5c..%5csecrets.js',APP_URL+'assets/x%252fsecrets.js',APP_URL+'package.json',APP_URL+'assets/hidden.txt','https://evil.example/farfield/']) assert.equal(bundledAsset(url),null)
})
test('relay restricted by exact HTTPS host/method/path',()=>{
  assert.equal(isAllowedRelay(RELAY_ORIGIN+'/health','GET'),true)
  assert.equal(isAllowedRelay(RELAY_ORIGIN+'/v1/timer','POST'),true)
  assert.equal(isAllowedRelay(RELAY_ORIGIN+'/v1/timer','OPTIONS'),true)
  for (const url of [RELAY_ORIGIN+'.evil.example/health',RELAY_ORIGIN+'/evil',RELAY_ORIGIN+'/v1/unknown','http://farfield-relay.qwecitq.workers.dev/health','https://localhost/health','file:///private']) assert.equal(isAllowedRelay(url,'GET'),false)
  assert.equal(isAllowedRelay(RELAY_ORIGIN+'/health','DELETE'),false)
  assert.match(CSP,/object-src 'none'/)
  assert.doesNotMatch(CSP,/unsafe-eval/)
})

test('IPC sender must be the real window top frame',()=>{
  const frame={parent:null}
  const sender={mainFrame:frame}
  const window={isDestroyed:()=>false,webContents:sender}
  assert.equal(isTopFrame({sender,senderFrame:frame},window),true)
  assert.equal(isTopFrame({sender,senderFrame:{parent:frame}},window),false)
  assert.equal(isTopFrame({sender:{mainFrame:frame},senderFrame:frame},window),false)
  assert.equal(isTopFrame({sender,senderFrame:null},window),false)
})
