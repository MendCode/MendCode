import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createUserBrowserTool, userBrowserInput } from '@mendcode/tools'
import { createFrameDecoder, createUserBrowserBridge, encodeFrame, toWire } from '../src/browser-bridge'
import { bridgeFiles, installUserBrowser, readReceipt } from '../src/browser-bridge-install'
import { background } from '../src/browser-extension-files'
import { batchScript } from '../src/browser-extension-batch'
import { pageScript } from '../src/browser-extension-page'

const origin = 'https://example.com'

// Light DOM selectors and composed children are deliberately separate in this fixture.
class ElementFixture {
  nodeType = 1
  offsetWidth = 20
  offsetHeight = 10
  dataset = {}
  shadowRoot?: ElementFixture
  assigned: ElementFixture[] = []
  parent?: ElementFixture
  childNodes: (ElementFixture | {nodeType:number,data:string})[]
  constructor(public tagName:string, public attrs:Record<string,string>, children:(ElementFixture|string)[]) {
    this.childNodes = children.map(c => {
      if (typeof c === 'string') return {nodeType:3,data:c}
      c.parent = this
      return c
    })
  }
  get type() { return this.attrs.type }
  get id() { return this.attrs.id }
  get autocomplete() { return this.attrs.autocomplete }
  get ariaLabel() { return this.attrs['aria-label'] }
  get role() { return this.attrs.role }
  get value() { return this.attrs.value }
  get innerText():string { return this.childNodes.map(c=>c instanceof ElementFixture ? c.innerText : c.data).join(' ') }
  get textContent() { return this.innerText }
  getRootNode():ElementFixture { return this.parent?.getRootNode() ?? this }
  getElementById(id:string) { return this.querySelector('[id='+id+']') }
  getAttribute(key:string) { return this.attrs[key] ?? null }
  hasAttribute(key:string) { return key in this.attrs }
  assignedNodes() { return this.assigned }
  checkVisibility() { return !this.hasAttribute('hidden') }
  getClientRects() { return [this.getBoundingClientRect()] }
  getBoundingClientRect() { return {left:0,top:0,width:20,height:10} }
  scrollIntoView() { return undefined }
  contains(e:ElementFixture) { return this===e }
  closest(css:string):ElementFixture|undefined { return this.matches(css) ? this : this.parent?.closest(css) }
  matches(css:string):boolean {
    if (css==='*') return true
    return css.split(',').some(part=>{
      const [base,not] = part.trim().split(':not(')
      if (not && this.matches(not.slice(0,-1))) return false
      const match = /^([\w-]*)(?:\[([\w-]+)(?:~?="?([^"\]]+)"?)?\])?$/.exec(base!)
      if (!match) return false
      const [,tag,key,value] = match
      if (key && value && base!.includes('~=')) return this.attrs[key]?.split(/\s+/).includes(value) ?? false
      return (!tag || tag.toUpperCase()===this.tagName) && (!key || (value===undefined ? this.hasAttribute(key) : this.attrs[key]===value))
    })
  }
  querySelectorAll(css:string):ElementFixture[] {
    return this.childNodes.flatMap(c=>c instanceof ElementFixture ? [...(c.matches(css)?[c]:[]),...c.querySelectorAll(css)] : [])
  }
  querySelector(css:string) { return this.querySelectorAll(css)[0] }
}
const el = (tag:string,attrs:Record<string,string>={},...children:(ElementFixture|string)[]) => new ElementFixture(tag.toUpperCase(),attrs,children)
function page(...children:(ElementFixture|string)[]) {
  const body = el('body',{},...children)
  const document = Object.assign(el('document',{},body),{body,title:'Example',elementFromPoint:()=>body.querySelector('button[aria-labelledby]')})
  const style = (e:ElementFixture)=>({display:e.tagName==='SPAN'?'inline':'block',visibility:'visible',opacity:'1'})
  return new Function('document','location','globalThis','getComputedStyle',
    'const scrollX=0,scrollY=0,innerWidth=100,innerHeight=100,devicePixelRatio=1;'+pageScript+';return pageControl')(document,{origin,href:origin},{},style).bind(null,origin)
}

test('an empty or filled composer does not hide the conversation or expose a draft',()=>{
  for (const composer of [el('div'),el('div',{contenteditable:''}),el('div',{role:'textbox'},'PRIVATE')]) {
    const result=page('Conversation',composer)('read')
    expect(result.text).toContain('Conversation')
    expect(JSON.stringify(result)).not.toContain('PRIVATE')
  }
})

function whole(run:ReturnType<typeof page>) {
  let text=''
  for (;;) {
    const part=run('read','','',false,null,text.length)
    expect(part.offset).toBe(text.length)
    expect(part.text.length).toBeLessThanOrEqual(3500)
    expect(JSON.stringify(part)).not.toContain('PRIVATE')
    text+=part.text
    if (!('nextOffset' in part)) {
      expect(text.length).toBe(part.total)
      return text
    }
    expect(part.nextOffset).toBeGreaterThan(part.offset)
    expect(part.nextOffset).toBe(text.length)
  }
}

test('private text cannot become a name, dialog heading, choice or later control',()=>{
  const editor=el('div',{contenteditable:'plaintext-only'},el('h1',{},'PRIVATE'),
    el('button',{id:'draft',contenteditable:'false','aria-label':'PRIVATE'},'PRIVATE'))
  const run=page(el('dialog',{open:''},editor,el('h2',{},'Review'),
    el('button',{'aria-labelledby':'draft'},'Send',el('span',{role:'textbox'},'PRIVATE')),
    el('button',{},'Send'),el('textarea',{},'PRIVATE'),el('select',{},el('option',{selected:''},'PRIVATE')),
    el('input',{type:'password',value:'PRIVATE'}),el('input',{autocomplete:'one-time-code',value:'PRIVATE'}),
    el('input',{autocomplete:'cc-number',value:'PRIVATE'}),el('input',{type:'submit',value:'PRIVATE'}),
    el('div',{hidden:'',contenteditable:''},'PRIVATE'),el('label',{},'Name',el('textarea',{},'PRIVATE')),
    'x'.repeat(4000)))
  const text=whole(run)
  expect(text).toContain('dialog "Review"')
  expect(text.match(/protected/g)).toHaveLength(3)
  expect(run('locate','input[type=password]').error).toContain('Protected')
  const choices=run('locate','text=Send')
  expect(choices.error).toContain('Ambiguous')
  expect(choices.error).not.toContain('PRIVATE')
  const ref=text.match(/(ref=\S+) button "Send"/)![1]
  expect(run('locate',ref).line).toBe(ref+' button "Send"')
  expect(whole(run)).toBe(text)
})

test('rendered shadow and slotted text appears once, with privacy inherited through slots',()=>{
  const safe=el('span',{},'Slotted'), draft=el('span',{id:'draft'},'PRIVATE')
  const slot=el('slot',{},'PRIVATE'), privateSlot=el('slot')
  slot.assigned=[safe]; privateSlot.assigned=[draft]
  const host=el('example-host',{},safe,draft,'PRIVATE')
  host.shadowRoot=el('root',{},'Shadow',slot,el('input',{value:'PRIVATE'}),el('div',{role:'textbox'},privateSlot,'PRIVATE'))
  const text=whole(page(host,el('button',{'aria-labelledby':'draft'},'Safe')))
  expect(text).toContain('Shadow Slotted Safe')
  expect(text.match(/Slotted/g)).toHaveLength(1)
  expect(text).toContain('button "Safe"')
})

test('dialogs and main precede sidebars and controls; a modal excludes its background',()=>{
  const run=page(el('nav',{},'Menu'),el('aside',{},'Aside'),el('main',{},el('aside',{},'Nested'),el('article',{},'Story')),
    el('dialog',{open:''},'Notice'),el('div',{'aria-hidden':'true'},'PRIVATE'),el('iframe',{},'PRIVATE'),
    ...Array.from({length:120},(_,i)=>el('button',{},'Choice '+i)))
  const text=whole(run)
  expect(text.startsWith('Notice\nStory\nMenu Aside Nested')).toBe(true)
  expect(text.match(/Story/g)).toHaveLength(1)
  expect(text.match(/^ref=/gm)).toHaveLength(120)
  expect(text).toEndWith('button "Choice 119"')
  expect(whole(page('PRIVATE',el('dialog',{open:'','aria-modal':'true'},'Scope')))).toStartWith('Scope')
  expect(whole(page('PRIVATE',el('dialog',{open:'','aria-modal':'true',contenteditable:''},'PRIVATE')))).toContain('dialog')
  const privateModal=el('div',{role:'textbox'},el('dialog',{open:'','aria-modal':'true'},'PRIVATE'))
  expect(whole(page('Background',privateModal))).toBe('')
})

for (const shadow of [false,true]) {
  test('modal reads its article before navigation and sidebar'+(shadow?' in a shadow root':''),()=>{
    const modal=el('dialog',{open:'','aria-modal':'true'},
      el('nav',{},'Menu'),el('aside',{},'Sidebar'),el('article',{},'Story'))
    const host=el('example-host')
    if (shadow) host.shadowRoot=el('root',{},'PRIVATE',modal)
    expect(whole(page('PRIVATE',shadow?host:modal))).toStartWith('Story\nMenu Sidebar')
  })
}

test('a menu-only modal remains readable',()=>{
  const modal=el('dialog',{open:'','aria-modal':'true'},el('nav',{},'Menu'))
  expect(whole(page('PRIVATE',modal))).toStartWith('Menu')
})

for (const role of ['combobox','spinbutton']) {
  test(role+' keeps its name but not its displayed or ARIA value',()=>{
    const run=page(el('span',{id:'quantity'},'Quantity'),
      el('div',{role,tabindex:'0','aria-labelledby':'quantity','aria-valuenow':'987654'},'PRIVATE'),
      el('div',{role:'button '+role,'aria-label':'Size','aria-valuetext':'PRIVATE'},el('span',{},'PRIVATE')),
      el('div',{role:'listbox'},el('div',{role:'option'},'Available')))
    const result=run('read','verify')
    expect(JSON.stringify(result)).not.toContain('PRIVATE')
    expect(JSON.stringify(result)).not.toContain('987654')
    expect(result.text).toContain(role+' "Quantity"')
    expect(result.text).toContain('button "Size"')
    expect(result.text).toStartWith('Quantity Available')
  })
}

test('output publishes a readable result in text and control names',()=>{
  const text=whole(page(el('output',{id:'total'},'Total 42'),el('button',{'aria-labelledby':'total'})))
  expect(text).toStartWith('Total 42')
  expect(text).toContain('button "Total 42"')
})

test('editor role tokens exclude drafts from text, labels and effect reports across roots',()=>{
  const host=el('example-host')
  host.shadowRoot=el('root',{},el('div',{role:'generic searchbox'},'PRIVATE'))
  const run=page(host,el('div',{role:' textbox  generic '},el('span',{id:'draft'},'PRIVATE')),
    el('button',{'aria-labelledby':'draft'},'Send'))
  expect(whole(run)).toContain('button "Send"')
  expect(JSON.stringify(run('read','verify'))).not.toContain('PRIVATE')
})

test('a shadow modal scopes text, labels, slotted controls and previews',()=>{
  const action=el('button',{'aria-labelledby':'outside'},'Continue'), slot=el('slot')
  slot.assigned=[action]
  const host=el('example-host',{},action)
  host.shadowRoot=el('root',{},el('div',{role:'dialog generic','aria-modal':'true'},
    el('div',{role:'heading generic'},'Review'),slot,el('button',{},'Inside')))
  const run=page(el('span',{id:'outside'},'PRIVATE'),el('button',{'aria-label':'PRIVATE'}),host)
  const text=whole(run)
  expect(text).toContain('dialog "Review"')
  expect(text).toContain('button "Continue"')
  expect(text.match(/^ref=/gm)).toHaveLength(1)
  expect(run('read','preview').text).toBe(text)
  expect(run('read','verify').controls).toEqual([text.split('\n').at(-1)])
})

test('a screenshot is refused for private fields and frames inside shadow roots',()=>{
  for (const hidden of [el('input',{type:'password'}),el('textarea',{value:'PRIVATE'}),el('iframe'),el('div',{contenteditable:''})]) {
    const host=el('example-host')
    host.shadowRoot=el('root',{},el('div',{},hidden))
    expect(page(el('div',{},host))('screen').error).toContain('Capture blocked')
  }
})

test('a screenshot is refused while a selection or a custom value is on screen',()=>{
  for (const shown of [el('select',{value:'PRIVATE'}),el('div',{role:'combobox'},'PRIVATE'),el('div',{role:'spinbutton','aria-valuenow':'7'}),el('div',{role:'option','aria-selected':'true'},'PRIVATE')])
    expect(page(shown)('screen').error).toContain('Capture blocked')
  expect(page(el('select',{value:''}),el('div',{role:'combobox'}),el('div',{role:'option','aria-selected':'false'},'Savings'))('screen').error).toBeUndefined()
})

test('the picked option of a custom list and its mark stay out of a read',()=>{
  const run=page(el('div',{role:'listbox'},
    el('div',{role:'option','aria-selected':'true'},'PRIVATE'),
    el('div',{role:'option','aria-checked':'true','aria-label':'PRIVATE'},el('button',{},'PRIVATE')),
    el('div',{role:'option','aria-selected':'false'},'Savings')))
  const result=run('read','verify')
  expect(JSON.stringify(result)).not.toContain('PRIVATE')
  expect(result.text).toContain('option "Savings"')
  expect(result.text).not.toContain('selected=')
  // Both picked options are still there to press, each with its own ref.
  expect(result.text.match(/ref=\S+ option "\(unnamed\)"$/gm)).toHaveLength(2)
})

test('a control around a picked option does not borrow its label',()=>{
  const run=page(el('div',{role:'listbox',tabindex:'0'},el('div',{role:'option','aria-selected':'true','aria-label':'PRIVATE'},el('span',{},'PRIVATE'))))
  expect(JSON.stringify(run('read','verify'))).not.toContain('PRIVATE')
})

test('a coordinate target names the element and its place, and the picture keeps both',()=>{
  const first=el('button',{'aria-labelledby':'x'},'Keep'), second=el('button',{'aria-labelledby':'x'},'Delete')
  let left=0
  first.getBoundingClientRect=()=>({left,top:0,width:20,height:10})
  const run=page(first,second)
  const picture=run('screen').layout, target=run('point',5,5).target
  expect(picture).toContain(target)
  left=50
  expect(picture).not.toContain(run('point',5,5).target)
  left=0
  first.parent!.childNodes.reverse()
  expect(run('point',5,5).target).not.toBe(target)
})

test('sensitive names protect fields, not public help articles',()=>{
  const run=page(el('article',{id:'password-help'},'Public help',el('input',{id:'passcode',value:'PRIVATE'})),
    el('button',{id:'passcode','aria-labelledby':'label'},'Continue'),el('select',{id:'otp'}))
  expect(whole(run)).toStartWith('Public help')
  expect(run('point',5,5).error).toBe('Unsafe coordinate target')
  expect(run('locate','input').error).toContain('Protected')
  for (const op of ['click','locate','focus']) expect(run(op,'button').error).toBe('Protected field. Nothing sent.')
  for (const selector of ['input','select']) expect(run('type',selector,'test').error).toBe('Protected field. Nothing sent.')
})

test('exact UTF-16 reassembly, boundaries, terminal and repeated offsets',()=>{
  const body=Array.from({length:3000},(_,i)=>String(i).padStart(4,'0')).join('')
  for (const length of [0,3500,3501,12000]) {
    const text=body.slice(0,length),run=page(text)
    expect(whole(run)).toBe(text)
    for (const offset of [length,length+1]) expect(run('read','','',false,null,offset)).toEqual({
      offset,total:length,url:origin,title:'Example',scroll:[0,0],text:'',
    })
  }
  for (const middle of [' ','😀']) {
    const text=body.slice(0,3499)+middle+'end',run=page(text)
    expect(whole(run)).toBe(text)
    expect(run('read','','',false,null,3499).text).toBe(middle+'end')
    expect(run('read').nextOffset).toBe(middle===' '?3500:3499)
    if (middle==='😀') expect(run('read','','',false,null,3500).error).toContain('character')
  }
})

const signal=new AbortController().signal
test('only valid read offsets reach the port and wire, with unchanged approval rules',async()=>{
  const calls:unknown[]=[]
  const tool=createUserBrowserTool({port:{run:async input=>{calls.push(toWire(input,1));return {ok:true,text:'ok'}}}})
  const read={action:'read',tabId:7} as const
  for (const offset of [undefined,0,25]) {
    const args=tool.args.parse({...read,offset})
    expect(tool.permissionFor!(args)).toBe('read')
    expect(tool.approvalFor!(args,{} as never)).toBe(false)
    await tool.execute(args,{signal} as never)
    expect(calls.pop()).toStrictEqual({op:'read',tabId:7,id:1,...(offset===undefined?{}:{offset})})
  }
  for (const offset of [-1,1.5,Number.MAX_SAFE_INTEGER+1,NaN,Infinity,null,'1']) {
    const args={...read,offset}
    expect(tool.args.safeParse(args).success).toBe(false)
    expect(userBrowserInput(args as never)).toContain('offset')
    expect((await tool.execute(args as never,{signal} as never)).isError).toBe(true)
    expect(page('body')('read','','',false,null,offset).error).toContain('offset')
  }
  expect(calls).toHaveLength(0)
  expect(userBrowserInput({action:'read'})).toContain('needs tabId')
  expect(userBrowserInput({action:'close',tabId:7})).toEqual({action:'close',tabId:7})
  expect(tool.approvalFor!({action:'batch'},{} as never)).toBe(true)
})

test('the worker retries changed documents and metadata, cancels, and verifies a click at zero',async()=>{
  const calls:unknown[][]=[]
  const data={url:origin,text:'part',offset:10,total:20,nextOffset:14}
  const frames=[{documentId:'a',result:data},{documentId:'b',result:data},
    ...Array(2).fill({documentId:'b',result:{...data,total:21}}),
    {documentId:'b',result:{ref:'safe'}},{documentId:'b',result:{url:origin,before:'old'}},
    {documentId:'b',result:{url:origin,text:'ref=forged',stamp:'new',controls:['ref=safe']}}]
  const event={addListener:()=>undefined}
  const chrome={runtime:{getURL:()=>'',onStartup:event,onInstalled:event},alarms:{create:()=>undefined,onAlarm:event},
    storage:{session:{get:async()=>({tabs:[7],group:1})},local:{get:async()=>({sites:[origin]})}},
    tabs:{get:async()=>({groupId:1,url:origin})},permissions:{contains:async()=>true},
    scripting:{executeScript:async({args}:{args:unknown[]})=>{calls.push(args);return [frames.shift()]}}}
  const run=new Function('chrome','fetch','setTimeout',background+';return inPage')(chrome,()=>new Promise(()=>undefined),(cb:()=>void)=>cb())
  const job={channel:null,cancel:false}
  expect((await run({op:'read',tabId:7,offset:10},job)).total).toBe(21)
  expect(calls.map(args=>args[6])).toEqual([10,10,10,10])
  expect((await run({op:'click',tabId:7,selector:'button'},job)).controls).toEqual(['ref=safe'])
  expect(calls.slice(4).map(args=>args[1])).toEqual(['locate','click','read'])
  expect(calls.at(-1)?.[6]).toBeUndefined()
  await expect(run({op:'read',tabId:7},{...job,cancel:true})).rejects.toThrow('Cancelled')

  let attempts=0
  chrome.scripting.executeScript=async()=>{
    attempts++
    throw Error('Cannot access contents of the page')
  }
  const denied=new Function('chrome','fetch','Date',background+';return inPage')(chrome,()=>new Promise(()=>undefined),{now:()=>attempts*3000})
  await expect(denied({op:'read',tabId:7},job)).rejects.toThrow('Browser denied page access')
  expect(attempts).toBe(1)

  let elapsed=0
  const timed=new Function('chrome','fetch','Date','setTimeout',background+';return inPage')(
    chrome,()=>new Promise(()=>undefined),{now:()=>elapsed},(cb:()=>void,ms:number)=>{elapsed+=ms;cb()})
  chrome.scripting.executeScript=async()=>{throw Error('Permission denied')}
  await expect(timed({op:'read',tabId:7},job)).rejects.toThrow('Browser denied page access')
  expect(elapsed).toBe(0)
  chrome.scripting.executeScript=async({args})=>{
    if (args[1]==='read') throw Error('Cannot access contents of the page')
    return [{documentId:'b',result:{url:origin,before:'old'}}]
  }
  await expect(timed({op:'click',tabId:7,selector:'button'},job)).rejects.toThrow(/denied.*do not repeat/i)
  expect(elapsed).toBe(250)

  elapsed=0; attempts=0
  chrome.scripting.executeScript=async()=>{attempts++;throw Error('Frame removed')}
  await expect(timed({op:'read',tabId:7},job)).rejects.toThrow('Browser could not run the page reader')
  expect(elapsed).toBe(3000)
  expect(attempts).toBe(25)
})

test('batch previews resume at their actual boundary and retain completed steps on failure',async()=>{
  for (const text of ['x'.repeat(1500),'x'.repeat(1501),'x'.repeat(1499)+'😀'+'y'.repeat(3000)]) {
    const run=page(text)
    const chrome={scripting:{executeScript:async({args}:{args:unknown[]})=>[{documentId:'a',result:run(...args.slice(1))}]}}
    const batch=new Function('chrome','owned','port','pageControl',batchScript+';return batch')(chrome,async()=>({url:origin}),null,run)
    const request={origin,tabId:7,timeoutMs:2000,steps:[{op:'read'}]}, job={channel:null}
    const {report}=await batch(request,job)
    if (text.length===1500) expect(report).toBe('1 read: '+text)
    else {
      const offset=Number(report.match(/tabId:7,offset:(\d+)/)?.[1])
      expect(offset).toBe(text.length===1501?1500:1499)
      expect(report.split('\n')[0].slice(8)+run('read','','',false,null,offset).text).toBe(text)
    }
    await expect(batch({...request,steps:[...request.steps,{op:'click'}]},job)).rejects.toThrow(/Stopped at step 2.*\nUntrusted completed steps:\n1 read:/)
  }
})

test('the bridge matches concurrent reads, validates ranges and supports legacy first reads',async()=>{
  const home=mkdtempSync(path.join(tmpdir(),'read-')), dataDir=path.join(home,'data')
  const options={home,dataDir,platform:'darwin',enabled:true} as const
  const bridge=createUserBrowserBridge(options)
  const socket=new net.Socket()
  try {
    mkdirSync(path.join(home,'Library/Application Support/Google/Chrome'),{recursive:true})
    installUserBrowser(options)
    bridge.start()
    await bridge.port().run({action:'allow_site',origin},signal)
    const files=bridgeFiles(dataDir), decoder=createFrameDecoder()
    const inbox:unknown[]=[]
    socket.on('data',(chunk:Buffer)=>inbox.push(...decoder.push(chunk)))
    socket.connect(files.socket)
    socket.write(encodeFrame({type:'hello',token:readReceipt(dataDir)!.token,version:1}))
    async function next() {
      while (!inbox.length) await new Promise(resolve=>socket.once('data',resolve))
      const message=inbox.shift()
      if (!message || typeof message!=='object') throw Error('Invalid frame')
      return 'id' in message ? message.id : undefined
    }
    const reply=(id:unknown,data:unknown)=>socket.write(encodeFrame({id,ok:true,data}))
    await next()
    const read=(offset:number)=>bridge.port().run({action:'read',tabId:7,offset},signal)
    expect(await read(2)).toMatchObject({ok:false})
    const open=bridge.port().run({action:'open',url:origin},signal)
    reply(await next(),{tabId:7,url:origin})
    expect((await open).ok).toBe(true)
    const first=read(0), last=read(2), a=await next(), b=await next()
    const legacy={url:origin,title:'Example',text:'ab'}
    reply(b,{...legacy,offset:2,total:4})
    reply(a,{...legacy,offset:0,total:4,nextOffset:2})
    expect(await first).toMatchObject({ok:true,text:expect.stringContaining('Page cut at offset 2 of 4. Continue with user_browser {action:"read",tabId:7,offset:2}')})
    expect(await last).toMatchObject({ok:true,text:expect.stringContaining('[2,4) of 4.\n\nab')})
    for (const offset of [0,2]) {
      const pending=read(offset)
      reply(await next(),legacy)
      expect(await pending).toMatchObject(offset?{ok:false,error:expect.stringContaining('reload')}:{ok:true,text:expect.stringContaining('Example\n\nab')})
    }
    for (const meta of [{offset:0},{offset:1,total:3},{offset:0,total:1},{offset:0,total:3,nextOffset:1},
      {offset:0,total:2,nextOffset:2},{offset:0,total:4},{offset:0,total:3,text:'',nextOffset:0}]) {
      const pending=read(0)
      reply(await next(),{...legacy,...meta})
      expect(await pending).toEqual({ok:false,error:'Invalid browser read response. Read again.'})
    }
    rmSync(files.sitesFile)
    expect(await read(2)).toMatchObject({ok:false,error:expect.stringContaining('no longer an allowed site')})
  } finally {
    socket.destroy()
    bridge.stop()
    rmSync(home,{recursive:true,force:true})
  }
})
