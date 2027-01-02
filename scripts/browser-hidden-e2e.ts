// macOS: set CHROME_TEST to Chrome for Testing. Chrome is started with no debugger at all, because an attached
// one forces a page visible. Only the disposable profile gets a native host and a loopback-only fixture grant.
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createUserBrowserBridge } from '../packages/daemon/src/browser-bridge'
import { installUserBrowser, readReceipt } from '../packages/daemon/src/browser-bridge-install'
import type { UserBrowserInput } from '../packages/tools/src/user-browser'

const chrome = process.env.CHROME_TEST
if (!chrome || !existsSync(chrome)) {
  console.log('UNVERIFIED: set CHROME_TEST to the Chrome for Testing executable')
  process.exit(2)
}

const fixture = `<!doctype html><title>Hidden form</title><style>
@keyframes fade{from{opacity:0}to{opacity:1}} .keyframes{animation:fade .2s both}
.transition,.nested{opacity:0;transition:opacity .2s} .on{opacity:1}
</style><main><p>Local form</p></main><script>
const name = new URL(location.href).searchParams.get('case')
const report = (kind,value='') => fetch('/report',{method:'POST',body:JSON.stringify({name,kind,value}),keepalive:true})
report('visibility',document.visibilityState)
document.onvisibilitychange = () => report('visibility',document.visibilityState)
const add = (cls) => {
  const box = document.createElement('div'), input = document.createElement('input')
  box.className = cls
  input.setAttribute('aria-label','Field')
  input.oninput = () => report('input',input.value)
  box.append(input)
  document.querySelector('main').append(box)
  return box
}
const open = {
  plain: () => {
    add('')
    document.querySelector('main').insertAdjacentHTML('beforeend',
      '<p style="animation:fade 1s infinite">Busy</p><input aria-label="Paused" style="animation:fade 1s paused both">')
  },
  keyframes: () => add('keyframes'),
  transition: () => { const box = add('transition'); box.offsetWidth; box.classList.add('on') },
  nested: () => { const box = add('nested'); requestAnimationFrame(() => requestAnimationFrame(() => box.classList.add('on'))) },
  mount: () => requestAnimationFrame(() => add('')),
  batch: () => requestAnimationFrame(() => add('')),
  loop: () => {
    const box = add(''), start = performance.now()
    box.style.opacity = 0
    const step = now => {
      box.style.opacity = Math.max(0,Math.min(1,(now-start)/200))
      if (now-start<200) requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  },
}
if (open[name]) {
  const button = document.createElement('button')
  button.textContent = 'Add field'
  button.onclick = () => { report('click'); setTimeout(open[name],50) }
  document.querySelector('main').append(button)
}
</script>`

const reports: {name:string,kind:string,value:string}[] = []
const site = Bun.serve({ hostname:'127.0.0.1',port:0,fetch: async req => {
  if (req.method === 'POST') { reports.push(await req.json()); return new Response() }
  return new Response(fixture,{headers:{'content-type':'text/html'}})
} })
const root = mkdtempSync('/tmp/mc-hidden-'), profile = root+'/profile', home = root+'/home', dataDir = root+'/data'
const bridge = createUserBrowserBridge({enabled:true,home,dataDir})
let browser
try {
  mkdirSync(home+'/Library/Application Support/Google/Chrome',{recursive:true})
  mkdirSync(profile+'/NativeMessagingHosts',{recursive:true})
  const install = installUserBrowser({home,dataDir,execPath:process.env.MENDCODE_BIN || process.execPath})
  assert(install.ok)
  copyFileSync(readReceipt(dataDir)!.manifests[0]!,profile+'/NativeMessagingHosts/com.mendcode.browser.json')
  const ext = install.extensionDir
  const manifest = await Bun.file(ext+'/manifest.json').json()
  manifest.host_permissions=['http://127.0.0.1/*']
  assert(!manifest.permissions.includes('debugger'))
  await Bun.write(ext+'/manifest.json',JSON.stringify(manifest))
  bridge.sites.add(site.url.origin);bridge.start()
  // The about:blank tab stays in front; every target opens behind it.
  browser=Bun.spawn([chrome,'--headless=new','--user-data-dir='+profile,'--no-first-run','--use-mock-keychain','--password-store=basic',
    '--disable-background-networking','--disable-extensions-except='+ext,'--load-extension='+ext,'about:blank'],
    {env:{HOME:home,PATH:'/usr/bin:/bin'},stdout:'ignore',stderr:'ignore'})
  const send=(input:UserBrowserInput)=>bridge.port().run(input,new AbortController().signal)
  const run=async (input:UserBrowserInput)=>{
    const result=await send(input)
    if (!result.ok) throw Error(input.action+': '+result.error)
    return result.text
  }
  const open=async (name:string)=>{
    const url=site.url.href+'?case='+name, end=Date.now()+20000
    let result=await send({action:'open',url})
    // The host connects and receives the allowed sites a moment after the browser starts.
    while (!result.ok && /not connected|site not allowed/.test(result.error) && Date.now()<end) {
      await Bun.sleep(200);result=await send({action:'open',url})
    }
    if (!result.ok) throw Error(result.error)
    const tabId=Number(result.text.match(/tab (\d+)/)?.[1]);assert(tabId)
    while (!reports.some(r=>r.name===name && r.kind==='visibility') && Date.now()<end) await Bun.sleep(100)
    return tabId
  }
  const values=(name:string,kind:string)=>reports.filter(r=>r.name===name && r.kind===kind).map(r=>r.value)
  const field=(text:string)=>{
    const ref=text.split('\n').find(l=>l.startsWith('ref=') && l.includes('textbox "Field"'))?.split(' ')[0]
    assert(ref,'Field is missing in:\n'+text)
    return ref
  }
  const received=async (name:string,value:string)=>{
    for (const end=Date.now()+5000;!values(name,'input').includes(value) && Date.now()<end;) await Bun.sleep(100)
    assert.deepEqual(values(name,'input'),[value],name)
    assert.equal(values(name,'click').length,1,name+': dispatched once')
    assert.deepEqual(values(name,'visibility'),['hidden'],name+': hidden throughout')
  }

  for (const name of ['plain','keyframes','transition','nested','mount','loop']) {
    const tabId=await open(name)
    await run({action:'click',tabId,selector:'text=Add field'})
    const read=await run({action:'read',tabId})
    assert(!read.includes('textbox "Paused"'),'A paused animation was finished')
    await run({action:'type',tabId,selector:field(read),text:name,submit:false})
    await received(name,name)
    console.log('PASS: '+name+' is read and typed while hidden')
  }

  const batched=await open('batch')
  await run({action:'click',tabId:batched,selector:'text=Add field'})
  const report=await run({action:'batch',origin:site.url.origin,tabId:batched,timeoutMs:18000,
    steps:[{op:'wait',selector:'input'},{op:'type',selector:'input',text:'batched'},{op:'read'}]})
  assert.match(report,/textbox "Field"/)
  await received('batch','batched')
  console.log('PASS: nonvisual batch while hidden')

  const textOnly=await open('text')
  const read=await run({action:'read',tabId:textOnly})
  assert.match(read,/Local form/)
  assert.equal(read.split('This tab is hidden').length,2,read)
  const missing=await send({action:'click',tabId:textOnly,selector:'text=Add field'})
  assert(!missing.ok)
  assert.match(missing.error,/No visible match\. This tab is hidden.*bring the tab to the front/)
  assert.deepEqual(values('text','visibility'),['hidden'])
  console.log('PASS: text-only read and missing control explain the hidden tab')
} finally {
  browser?.kill();await browser?.exited
  bridge.stop();site.stop(true);rmSync(root,{recursive:true,force:true})
}
