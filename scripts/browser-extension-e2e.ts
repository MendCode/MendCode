// macOS: set PLAYWRIGHT_CORE to playwright-core's absolute path and CHROME_TEST to Chrome for Testing.
// Only the disposable profile gets a native host and a loopback-only fixture grant.
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createUserBrowserBridge } from '../packages/daemon/src/browser-bridge'
import { installUserBrowser, readReceipt } from '../packages/daemon/src/browser-bridge-install'
import type { BrowserStep, UserBrowserInput } from '../packages/tools/src/user-browser'

const { chromium } = require(process.env.PLAYWRIGHT_CORE!)
const root = mkdtempSync('/tmp/mc-page-'), profile = root+'/profile', home = root+'/home', dataDir = root+'/data'
const site = Bun.serve({ hostname:'127.0.0.1',port:0,fetch: req => new Response(new URL(req.url).pathname === '/next' ? '<title>Next</title>Done' : `<!doctype html>
<title>Local dashboard</title><main><button hidden>Choose</button><button id=start>Choose</button>
<button>Duplicate</button><button>Duplicate</button><button disabled>Blocked</button>
<button id=icon><svg><title>Settings</title></svg></button><button id=replace>Replace</button>
<form><label>Notes<input id=notes required></label><input type=password value=secretFixture><input autocomplete=one-time-code>
<select id=mode><option>One</option><option value=b>Two</option></select></form>
<a href=/next>Next</a><button id=noop>No effect</button><button id=menu>Menu</button><button hidden id=pick>Pick</button><canvas width=100 height=50></canvas><output></output></main>
<button id=dbl>Double</button><button id=hold>Hold</button><button id=drag>Drag</button><button id=drop>Drop</button><button id=key>Key</button><div style="height:1200px"></div>
<script>
window.actions=0;window.submits=0;document.querySelector('form').onsubmit=e=>{e.preventDefault();submits++}
document.querySelector('#replace').onclick=e=>e.target.outerHTML='<button id=replace>Replace</button>'
document.querySelector('#noop').onclick=()=>actions++
const menu=document.querySelector('#menu'),pick=document.querySelector('#pick');let timer
menu.onmouseenter=e=>{if(e.isTrusted)timer=setTimeout(()=>pick.hidden=false,350)};menu.onmouseleave=()=>clearTimeout(timer)
pick.onclick=()=>document.querySelector('#start').click()
document.querySelector('canvas').onclick=e=>{if(e.isTrusted)document.querySelector('output').textContent='Canvas clicked'}
const output=document.querySelector('output');let down
document.querySelector('#dbl').ondblclick=()=>output.textContent='Double ok'
document.querySelector('#hold').onmousedown=()=>down=performance.now()
document.querySelector('#hold').onmouseup=()=>{if(performance.now()-down>=300)output.textContent='Hold ok'}
document.querySelector('#drop').onmousemove=e=>{if(e.buttons===1)output.textContent='Drag ok'}
document.querySelector('#key').onkeydown=e=>{if(e.key==='Enter')output.textContent='Key ok'}
document.querySelector('#start').onclick=()=>setTimeout(()=>{
 const d=document.createElement('dialog');d.innerHTML='<h2>Pick a format</h2><button role=radio aria-checked=false><svg></svg><span>Physical</span></button><button role=radio aria-checked=false><svg></svg><span><b>SoftSIM</b></span></button><button disabled>Continue</button><button>Cancel</button>'
 document.body.append(d);d.showModal();const [a,b,c,x]=d.querySelectorAll('button');
 b.onclick=()=>{actions++;setTimeout(()=>{b.setAttribute('aria-checked','true');c.disabled=false},250)}
 a.onclick=c.onclick=()=>actions+=100;x.onclick=()=>d.remove()
},300)
</script>`,{headers:{'content-type':'text/html'}}) })
const bridge = createUserBrowserBridge({enabled:true,home,dataDir})
let context
try {
  mkdirSync(home+'/Library/Application Support/Google/Chrome',{recursive:true})
  mkdirSync(profile+'/NativeMessagingHosts',{recursive:true})
  const visualMode=process.env.BASIC_ONLY!=='1'
  const install = installUserBrowser({home,dataDir,visual:visualMode,execPath:process.env.MENDCODE_BIN || process.execPath})
  assert(install.ok)
  copyFileSync(readReceipt(dataDir)!.manifests[0]!,profile+'/NativeMessagingHosts/com.mendcode.browser.json')
  const ext = install.extensionDir
  const manifest = await Bun.file(ext+'/manifest.json').json()
  manifest.host_permissions=['http://127.0.0.1/*']
  assert.equal(manifest.permissions.includes('debugger'),visualMode)
  await Bun.write(ext+'/manifest.json',JSON.stringify(manifest))
  bridge.sites.add(site.url.origin);bridge.start()
  context=await chromium.launchPersistentContext(profile,{executablePath:process.env.CHROME_TEST,headless:true,env:{HOME:home,PATH:'/usr/bin:/bin'},args:['--disable-extensions-except='+ext,'--load-extension='+ext,'--disable-background-networking']})
  const worker=context.serviceWorkers()[0] || await context.waitForEvent('serviceworker',{timeout:12000})
  await worker.evaluate(`new Promise(async (ok,fail)=>{chrome.storage.local.onChanged.addListener(()=>ok(true));if((await chrome.storage.local.get('sites')).sites)ok(true);setTimeout(()=>fail(Error('no native host')),15000)})`)
  const run=async (input:UserBrowserInput, failure?:RegExp)=>{
    const result=await bridge.port().run(input,new AbortController().signal)
    if (!result.ok) { if(!failure) throw Error(result.error);assert.match(result.error,failure);return result.error }
    assert(!failure,'Unexpected success: '+result.text);return result.text
  }
  const opened=await run({action:'open',url:site.url.href})
  const tabId=Number(opened.match(/tab (\d+)/)?.[1]);assert(tabId)
  const read=()=>run({action:'read',tabId})
  const click=(selector:string,failure?:RegExp)=>run({action:'click',tabId,selector},failure)
  const type=(selector:string,text:string,submit=false,failure?:RegExp)=>run({action:'type',tabId,selector,text,submit},failure)
  const ref=(s:string,name:string)=>{const r=s.split('\n').find(l=>l.startsWith('ref=') && l.includes('"'+name+'"'))?.split(' ')[0];assert(r,'Missing '+name+' in '+s);return r}
  const initial=await read();assert(!initial.includes('secretFixture'));ref(initial,'Settings')
  assert.equal(ref(initial,'Choose'),ref(await read(),'Choose'))
  const page=context.pages().find((p:{url():string})=>p.url()===site.url.href);assert(page)
  await click('text=Duplicate',/Ambiguous/);await click('main button:has(svg):first-of-type',/No visible/)
  await click('text=Choose');const dialog=await read();assert.match(dialog,/dialog "Pick a format"/);assert.match(dialog,/"Continue" disabled/)
  console.log(dialog.split('\n').filter(l=>l.startsWith('ref=')).join('\n'))
  const digital=ref(dialog,'SoftSIM');const effect=await click(digital);const selected=await read()
  console.log(effect,selected.split('\n').filter(l=>l.startsWith('ref=')).join('\n'))
  assert.match(selected,/"SoftSIM" checked=true/);assert.match(selected,/"Continue"\n/);assert.equal(await page.evaluate('actions'),1)
  await click(ref(selected,'Cancel'));const old=ref(await read(),'Replace');await click(old);await click(old,/Stale/)
  await type('[type=password]','x',false,/Protected/);await type('[autocomplete=one-time-code]','x',false,/Protected/)
  await type('#mode','Two');assert.equal(await page.locator('#mode').inputValue(),'b')
  await type('#notes','Local',true,/No visible change/);assert.equal(await page.evaluate('submits'),1)
  await click('#noop',/No visible change/);assert.equal(await page.evaluate('actions'),2)
  await click('text=Next');assert.match(await read(),/Done/);assert.match(await run({action:'tabs'}),/next/)
  const batch=(steps:BrowserStep[],signal=new AbortController().signal)=>bridge.port().run({action:'batch',origin:site.url.origin,tabId,steps,timeoutMs:18000},signal)
  const ok=async(steps:BrowserStep[])=>{const r=await batch(steps);if(!r.ok)throw Error(r.error);return r}
  if (!visualMode) {
    await assert.rejects(ok([{op:'capture'}]),/debugger permission/)
    console.log('PASS: default extension refuses visual access')
  } else {
  await ok([{op:'back'},{op:'wait',selector:'#menu'}])
  await assert.rejects(ok([{op:'capture'}]),/private field/)
  await page.evaluate(`document.querySelector('form').remove();actions=0`)
  const visual=await ok([{op:'capture'},{op:'hover',selector:'#menu',ms:500,expect:'#pick'},{op:'click',selector:'#pick',expect:'text=SoftSIM'},
    {op:'click',selector:'text=SoftSIM',expect:'text=Continue'},{op:'wait',selector:'[role=radio][aria-checked=true]'},{op:'capture',scope:'element',selector:'text=SoftSIM'},{op:'capture',scope:'page'}])
  assert.equal(visual.images?.length,3);assert(visual.images.every(i=>i.bytes.length>200 && i.bytes[0]===255));console.log(visual.text,visual.images.map(i=>i.bytes.length))
  assert.equal(await page.evaluate('actions'),1);assert.match(await read(),/"SoftSIM" checked=true/)
  await click('text=Cancel')
  const shot=await ok([{op:'capture'}]);const capture=shot.text.match(/capture=([\w-]+)/)?.[1];assert(capture)
  const {x,y}=await page.locator('canvas').boundingBox();await ok([{op:'click',capture,x:Math.ceil(x)+5,y:Math.ceil(y)+5}]);assert.match(await read(),/Canvas clicked/)
  await assert.rejects(ok([{op:'click',capture,x:1,y:1}]),/Stale capture/)
  await ok([{op:'double',selector:'#dbl'},{op:'hold',selector:'#hold',ms:400},{op:'drag',selector:'#drag',to:'#drop'},{op:'key',selector:'#key',key:'Enter'},{op:'scroll',y:300}])
  assert.match(await read(),/Key ok/)
  await ok([{op:'forward'},{op:'navigate',url:site.url.href}]);await page.evaluate('actions=1')
  await assert.rejects(ok([{op:'wait',selector:'#menu'},{op:'click',selector:'text=Duplicate'},{op:'click',selector:'#noop'}]),/step 2.*Ambiguous/)
  const controller=new AbortController(),waiting=batch([{op:'pause',ms:500},{op:'click',selector:'#noop'}],controller.signal)
  setTimeout(()=>controller.abort(),100);assert.deepEqual(await waiting,{ok:false,error:'cancelled'});await Bun.sleep(600)
  const changed=ok([{op:'pause',ms:500},{op:'click',selector:'#noop'}]);await Bun.sleep(200);await page.evaluate('history.pushState({},"","/changed")')
  await assert.rejects(changed,/Target changed/);assert.equal(await page.evaluate('actions'),1)
  console.log('PASS: image bytes, trusted delayed hover, dialog, selection, canvas, stale image, failure, cancel and changed target')
  }
  await worker.evaluate('chrome.tabs.ungroup('+tabId+')');await run({action:'read',tabId},/left the MendCode group/)
  assert.equal(await run({action:'tabs'}),'(no MendCode tabs)')
  console.log('PASS: native host, dialog, one selection, no Continue, stale/ambiguous, fields, navigation and group boundary')
} finally {
  await context?.close();bridge.stop();site.stop(true);rmSync(root,{recursive:true,force:true})
}
