'use strict'
const { test }=require('node:test')
const assert=require('node:assert/strict')
const { EventEmitter }=require('node:events')
const { FloatTimerWindow }=require('../src/float-window.cjs')
const snap=(remainingMs=20_000,phase='focus',uncertain=false,actionToken='0123456789abcdef01234567')=>({remainingMs,phase,uncertain,actionToken})

class FakeWindow extends EventEmitter{
  constructor(options){
    super();this.options=options;this.visible=false;this.destroyed=false;this.minimized=false
    this.messages=[];this.webContents=new EventEmitter()
    this.webContents.send=(channel,data)=>this.messages.push({channel,data})
    this.webContents.setWindowOpenHandler=fn=>{this.popup=fn}
    this.webContents.mainFrame={parent:null,url:'file:///mini'}
  }
  isDestroyed(){return this.destroyed}
  isMinimized(){return this.minimized}
  isVisible(){return this.visible}
  showInactive(){this.visible=true}
  restore(){this.minimized=false}
  hide(){this.visible=false}
  setAlwaysOnTop(){}
  setVisibleOnAllWorkspaces(){}
  async loadFile(){return}
  destroy(){this.destroyed=true;this.visible=false;this.emit('closed')}
}
function setup({present=true}={}){
  let now=0,closed=0,actions=[]
  const screen={getPrimaryDisplay:()=>({workArea:{x:0,y:0,width:1200,height:800}})}
  const floating=new FloatTimerWindow({BrowserWindow:FakeWindow,screen,sourceRoot:'/isolated',now:()=>now,getMainWindow:()=>null,onClosed:()=>closed++,onAction:phase=>actions.push(phase),present})
  return {floating,advance(ms){now+=ms;floating.tick(false)},closed:()=>closed,actions}
}
test('one native mini window, authoritative snapshots and no generic popup or Node access',async()=>{
  const {floating,advance,closed}=setup()
  assert.equal(await floating.show(snap()),true)
  const win=floating.window
  assert.equal(win.options.show,false)
  assert.equal(win.options.webPreferences.sandbox,true)
  assert.equal(win.options.webPreferences.nodeIntegration,false)
  assert.equal(win.options.webPreferences.contextIsolation,true)
  assert.deepEqual(win.popup(),{action:'deny'})
  assert.ok(win.visible)
  assert.equal(await floating.show(snap(19_000)),true)
  assert.equal(floating.window,win)
  assert.equal(floating.update(snap(19_000,'paused',true)),true)
  assert.deepEqual(win.messages.at(-1).data,snap(19_000,'paused',true))
  advance(3_001)
  assert.equal(win.messages.at(-1).data,null)
  assert.equal(floating.update(snap(18_000,'focus')),true)
  assert.deepEqual(win.messages.at(-1).data,snap(18_000,'focus'))
  assert.equal(floating.close(),true)
  assert.equal(closed(),1)
  assert.equal(floating.update(snap()),false)
  assert.equal(floating.close(),false)
})
test('shield suspension hides only existing mini window and preserves closure/minimize',async()=>{
  const {floating}=setup()
  await floating.show(snap())
  const win=floating.window
  floating.setSuspended(true)
  assert.equal(win.visible,false)
  floating.update(snap(10_000,'micro_break'))
  floating.setSuspended(false)
  assert.equal(win.visible,true)
  win.minimized=true;win.visible=false
  floating.setSuspended(true);floating.setSuspended(false)
  assert.equal(win.visible,false) // no automatic un-minimize
  floating.close()
  floating.setSuspended(true);floating.setSuspended(false)
  assert.equal(floating.window,null)
})
test('hidden integration flag never displays a window; close IPC only local mini top frame',async()=>{
  const {floating,closed}=setup({present:false})
  await floating.show(snap())
  const win=floating.window
  assert.equal(win.visible,false)
  const frame=win.webContents.mainFrame
  frame.url=floating.url
  assert.equal(floating.closeFrom({sender:{},senderFrame:frame}),false)
  assert.equal(floating.closeFrom({sender:win.webContents,senderFrame:{parent:frame,url:floating.url}}),false)
  assert.equal(floating.closeFrom({sender:win.webContents,senderFrame:frame}),true)
  assert.equal(closed(),1)
})

test('optional mini window failure closes it without throwing into the primary shield',async()=>{
  const {floating,closed}=setup()
  await floating.show(snap())
  const win=floating.window
  win.hide=()=>{throw Error('window manager unavailable')}
  assert.doesNotThrow(()=>floating.setSuspended(true))
  assert.equal(floating.window,null)
  assert.equal(closed(),1)
})

test('float actions require current trustworthy phase, top frame and no active shield', async()=>{
  const {floating,advance,actions}=setup()
  await floating.show(snap(20000,'idle'))
  const win=floating.window, frame=win.webContents.mainFrame
  frame.url=floating.url
  const event={sender:win.webContents,senderFrame:frame}
  assert.equal(floating.actionFrom(event,'idle','0123456789abcdef01234567'),true)
  assert.equal(floating.actionFrom(event,'focus','0123456789abcdef01234567'),false)
  assert.equal(floating.actionFrom({sender:{},senderFrame:frame},'idle','0123456789abcdef01234567'),false)
  floating.update(snap(19000,'focus'))
  assert.equal(floating.actionFrom(event,'focus','0123456789abcdef01234567'),true)
  floating.update(snap(19000,'focus',false,'1123456789abcdef01234567'))
  assert.equal(floating.actionFrom(event,'focus','0123456789abcdef01234567'),false)
  assert.equal(floating.actionFrom(event,'focus','1123456789abcdef01234567'),true)
  floating.setSuspended(true)
  assert.equal(floating.actionFrom(event,'focus','1123456789abcdef01234567'),false)
  floating.setSuspended(false)
  floating.update(snap(18000,'paused',true))
  assert.equal(floating.actionFrom(event,'paused','0123456789abcdef01234567'),false)
  floating.update(snap(18000,'paused'))
  assert.equal(floating.actionFrom(event,'paused','0123456789abcdef01234567'),true)
  advance(3001)
  assert.equal(floating.actionFrom(event,'paused','0123456789abcdef01234567'),false)
  floating.update(snap(10000,'micro_break'))
  assert.equal(floating.actionFrom(event,'micro_break','0123456789abcdef01234567'),false)
  assert.deepEqual(actions,['idle','focus','focus','paused'])
})
