import { expect, test } from 'bun:test'
import { background } from '../src/browser-extension-files'
import { pageScript } from '../src/browser-extension-page'

const origin = 'https://example.com'
const note = 'This tab is hidden; the page may not be drawn. Ask the user to bring the tab to the front.'
type Frame = (time:number)=>void

// A document that draws no frames: the native queue only runs when the test says so.
function world() {
  let next=0, time=0
  const native = new Map<number,Frame>(), listeners = new Map<string,()=>void>(), timers = new Map<number,()=>void>()
  const animations:unknown[] = []
  const request = (callback:Frame) => {
    if (typeof callback !== 'function') throw TypeError('not a function')
    native.set(++next,callback)
    return next
  }
  // As natively, the handle is converted to an unsigned integer.
  const cancel = (id:number) => { native.delete(id>>>0) }
  const reported:string[] = []
  const window:Record<string|symbol,any> = { requestAnimationFrame:request, cancelAnimationFrame:cancel,
    reportError:(error:Error)=>reported.push(error.message),
    addEventListener:(k:string,f:()=>void)=>listeners.set(k,f), removeEventListener:(k:string)=>listeners.delete(k) }
  const document = { hidden:true, getAnimations:()=>animations,
    addEventListener:window.addEventListener, removeEventListener:window.removeEventListener }
  const frames = new Function('window','document','location','performance','setTimeout','clearTimeout',pageScript+';return hiddenFrames')(
    window,document,{origin},{now:()=>time+=16},(f:()=>void)=>{timers.set(++next,f);return next},(id:number)=>timers.delete(id))
  return {
    window, document, animations, native, listeners, timers, request, cancel, reported,
    run:(command:string,lease='a',site=origin)=>frames(site,command,lease),
    raf:(f:Frame):number=>window.requestAnimationFrame(f),
    drop:(id:number)=>window.cancelAnimationFrame(id),
    draw:()=>{for (const [id,f] of [...native]) {native.delete(id);f(time+=16)}},
  }
}

function animation(playState:string,endTime:unknown,finish?:()=>void) {
  const a = { playState, effect:{getComputedTiming:()=>({endTime})}, done:false, finish:()=>{finish?.();a.done=true} }
  return a
}

test('finishes running finite animations and leaves every other one alone',()=>{
  const w=world()
  const broken=animation('running',200,()=>{throw Error('cannot finish')})
  const list=[broken,{playState:'running',effect:null},animation('running',200),animation('running',Infinity),
    animation('paused',200),animation('idle',200),animation('finished',200),animation('running',{unit:'percent'}),animation('running',8000)]
  w.animations.push(...list)
  w.run('begin')
  expect(list.map(a=>'done' in a && a.done)).toEqual([false,false,true,false,false,false,false,false,false])
  expect(w.reported).toEqual(['cannot finish'])
  w.animations.splice(0,w.animations.length,animation('running',200,()=>{throw new DOMException('stopped','InvalidStateError')}))
  w.run('tick')
  expect(w.reported).toEqual(['cannot finish'])
  w.document.getAnimations=()=>{throw Error('unavailable')}
  expect(()=>w.run('tick')).not.toThrow()
  expect(w.reported).toEqual(['cannot finish','unavailable'])
})

test('each frame callback runs once, cancelled ones never, nested ones on a later tick',()=>{
  const w=world(), seen:string[]=[], times:number[]=[]
  const early=w.raf(()=>seen.push('parked'))
  w.run('begin')
  w.drop(early)
  w.raf(t=>{seen.push('first');times.push(t);w.drop(second);w.raf(()=>seen.push('nested'))})
  const second=w.raf(()=>seen.push('second'))
  const dropped=w.raf(()=>seen.push('dropped'))
  w.drop(dropped)
  w.raf(()=>{throw Error('page bug')})
  w.raf(t=>{seen.push('last');times.push(t)})
  w.run('tick')
  expect(seen).toEqual(['first','last'])
  expect(w.reported).toEqual(['page bug'])
  expect(times[0]).toBe(times[1]!)
  w.run('tick')
  w.draw()
  expect(seen).toEqual(['first','last','nested'])
  w.raf(()=>seen.push('native'))
  w.draw()
  w.run('tick')
  expect(seen).toEqual(['first','last','nested','native'])
  expect(()=>w.window.requestAnimationFrame(null)).toThrow(TypeError)
})

test('a frame cancelled with its handle as a string never runs',()=>{
  const w=world(), seen:string[]=[]
  const parked=w.raf(()=>seen.push('parked'))
  w.run('begin')
  const late=w.raf(()=>seen.push('late'))
  for (const id of [parked,late]) w.window.cancelAnimationFrame(String(id))
  w.run('tick')
  w.draw()
  expect(seen).toEqual([])
})

test('a page that saved both native functions never enters the fallback',()=>{
  const w=world(), seen:string[]=[]
  const {request,cancel}=w
  w.run('begin')
  request(()=>seen.push('kept'))
  cancel(request(()=>seen.push('cancelled')))
  w.run('tick');w.run('tick')
  expect(seen).toEqual([])
  w.draw()
  w.run('tick')
  expect(seen).toEqual(['kept'])
})

test('a cancel through window.cancelAnimationFrame always wins and no callback runs twice',()=>{
  const w=world(), seen:string[]=[]
  w.run('begin')
  const saved=w.window.cancelAnimationFrame
  w.drop(w.request(()=>seen.push('saved request')))
  w.run('end')
  w.run('begin','b')
  // A wrapper the page kept from an earlier operation cancels in the later one too.
  saved(w.raf(()=>seen.push('saved wrapper')))
  // A lease that ends in the middle of a frame leaves the rest to the native queue.
  w.raf(()=>{seen.push('first');w.listeners.get('pagehide')?.();w.drop(later)})
  const later=w.raf(()=>seen.push('later'))
  w.raf(()=>seen.push('once'))
  w.run('tick','b')
  expect(seen).toEqual(['first'])
  w.draw()
  w.run('tick','b')
  expect(seen).toEqual(['first','once'])
})

test('an endless frame loop gets one frame per tick and its cleanup leaves no timer or listener',()=>{
  const w=world()
  let count=0
  const loop=()=>{count++;w.raf(loop)}
  w.run('begin')
  const wrapped=w.window.requestAnimationFrame
  w.raf(loop)
  w.run('begin')
  expect(w.window.requestAnimationFrame).toBe(wrapped)
  w.run('tick');w.run('tick')
  expect(count).toBe(2)
  w.run('end','stale');w.run('tick','stale')
  expect(count).toBe(2)
  w.run('end')
  expect(w.window.requestAnimationFrame).toBe(w.request)
  expect(w.window.cancelAnimationFrame).toBe(w.cancel)
  expect([w.listeners.size,w.timers.size]).toEqual([0,0])
  // The retained wrapper and the parked callback stay native.
  wrapped(()=>count+=100)
  w.draw()
  expect(count).toBe(103)
})

test('showing the tab or losing the worker restores native frames without dropping callbacks',()=>{
  for (const reason of ['visibilitychange','pagehide','expiry']) {
    const w=world(), seen:number[]=[]
    w.run('begin')
    w.raf(()=>{seen.push(1);if (reason!=='expiry') {w.document.hidden=false;w.listeners.get(reason)?.()}})
    w.raf(()=>seen.push(2))
    w.run('tick')
    if (reason==='expiry') {
      for (const expire of [...w.timers.values()]) expire()
      expect(seen).toEqual([1,2])
    } else {
      expect(seen).toEqual([1])
      w.draw()
      expect(seen).toEqual([1,2])
    }
    expect(w.window.requestAnimationFrame).toBe(w.request)
  }
})

test('a visible document or another origin is never touched',()=>{
  const w=world()
  w.document.hidden=false
  w.run('begin')
  w.document.hidden=true
  w.run('begin','a','https://other.example')
  expect(w.window.requestAnimationFrame).toBe(w.request)
  expect(w.window.cancelAnimationFrame).toBe(w.cancel)
  expect([w.listeners.size,w.timers.size]).toEqual([0,0])
})

function element(tagName:string,children:(string|object)[],label?:string) {
  return { nodeType:1, tagName, offsetWidth:20, offsetHeight:10, dataset:{}, ariaLabel:label,
    childNodes:children.map(c=>typeof c==='string' ? {nodeType:3,data:c} : c),
    matches:(css:string)=>css.split(',').includes(tagName.toLowerCase()), closest:()=>null, querySelectorAll:()=>[],
    getAttribute:()=>null, hasAttribute:()=>false, getRootNode:()=>null, checkVisibility:()=>true, getClientRects:()=>[1] }
}

function page(hidden:boolean,text:string,...buttons:string[]) {
  const controls=buttons.map(label=>element('BUTTON',[],label))
  // As in a browser, a selector that is not CSS throws.
  for (const control of controls) {
    const matches=control.matches
    control.matches=css=>{ if (css==='[') throw Error(css); return matches(css) }
  }
  const document={hidden,title:'Example',body:element('BODY',[text,...controls]),querySelectorAll:()=>controls}
  return new Function('document','location','globalThis','getComputedStyle',
    'const scrollX=0,scrollY=0;'+pageScript+';return pageControl')(document,{origin,href:origin},{},()=>({display:'block',opacity:'1'}))
    .bind(null,origin)
}

test('a hidden page with text and no controls is read, with the note once and the stamp unchanged',()=>{
  for (const text of ['','Only text','x'.repeat(3499)+'😀'+'y'.repeat(100)]) {
    const run=page(true,text)
    let all='', offset=0
    for (;;) {
      const part=run('read','','',false,null,offset)
      expect(part.error).toBeUndefined()
      expect(part.hidden).toBe(true)
      all+=part.text
      if (part.nextOffset===undefined) {expect(all.length).toBe(part.total);break}
      offset=part.nextOffset
    }
    expect(all).toBe(text ? text+'\n'+note : note)
    expect(run('read','verify').stamp).toBe(page(false,text)('read','verify').stamp)
    expect(text).toStartWith(page(false,text)('read').text)
    expect(page(false,text)('read').hidden).toBeUndefined()
  }
  expect(page(true,'x'.repeat(4000),'Save')('read').text).not.toContain(note)
  expect(page(true,'Text','Save')('read','','',false,null,0).text).not.toContain(note)
})

test('a missing control in a hidden tab says why, and never lists nothing',()=>{
  for (const op of ['locate','click','type']) {
    const alone=page(true,'Text')(op,'text=Add')
    expect(alone.error).toBe('No visible match. '+note+' Read again.')
    expect(alone.wait).toBe(true)
    const others=page(true,'Text','Save')(op,'text=Add')
    expect(others.error).toStartWith('No visible match. '+note)
    expect(others.error).toContain('Untrusted controls: ref=')
    expect(others.error.length).toBeLessThanOrEqual(300)
    expect(page(true,'Text')(op,'ref=old').error).toBe('Stale reference. Nothing sent. '+note+' Read again.')
  }
  expect(page(false,'Text')('click','text=Add').error).toBe('No visible match. Read again. Untrusted controls: ')
  const run=page(true,'Text','Save','Save')
  expect(run('click','text=Save').error).toStartWith('Ambiguous. Nothing sent. Read again.')
  const invalid=page(true,'Text','Save')('click','[').error
  expect(invalid).toStartWith('Invalid CSS.')
  expect(invalid).not.toContain(note)
})

// The packed worker against a page whose control appears after two nested frames.
function browser({hidden=true}={}) {
  let now=0
  const w=world()
  w.document.hidden=hidden
  const log:{command:string,selector:string,at:number,mounted:boolean,world?:string,documents?:string[]}[]=[]
  const state={mounted:false,clicks:0,group:1,allowed:true,url:origin,onTab:()=>{}}
  const lines=()=>state.mounted ? ['ref=field textbox "Field"'] : []
  const event={addListener:()=>undefined}
  const look=(op:string,selector:string)=>{
    const flag=w.document.hidden ? {hidden:true} : {}
    const missing=selector==='text=Missing' || selector==='text=Field' && !state.mounted
    if (op==='locate') return missing ? {error:'No visible match. '+note,wait:true,...flag} : {ref:'go',...flag}
    if (op==='click') {
      state.clicks++
      const mount=()=>w.raf(()=>w.raf(()=>state.mounted=true))
      mount()
      return {before:'old',url:origin}
    }
    return {url:origin,text:lines().join('\n'),stamp:state.clicks ? 'new'+lines().length : 'old',controls:lines(),...flag}
  }
  const chrome={runtime:{getURL:()=>'',onStartup:event,onInstalled:event},alarms:{create:()=>undefined,onAlarm:event},
    storage:{session:{get:async()=>({tabs:[7],group:state.group})},local:{get:async()=>({sites:state.allowed ? [origin] : []})}},
    tabs:{get:async()=>{state.onTab();return {groupId:1,url:state.url}}},permissions:{contains:async()=>true},
    scripting:{executeScript:async({target,func,args,world:main}:any)=>{
      const command:string=args[1]
      log.push({command,selector:args[2],at:now,mounted:state.mounted,world:main,documents:target.documentIds})
      if (func.name==='hiddenFrames') {w.run(command,args[2],args[0]);return [{documentId:'doc'}]}
      if (!w.document.hidden) w.draw()
      return [{documentId:'doc',result:look(command,args[2])}]
    }}}
  const worker=new Function('chrome','fetch','setTimeout','Date',background+';return {inPage,batch}')(
    chrome,()=>new Promise(()=>undefined),(f:()=>void,ms:number)=>{now+=ms;f()},{now:()=>now})
  return {w,log,state,worker,chrome,job:{channel:null,cancel:false},elapsed:()=>now,advance:(ms:number)=>{now+=ms},
    main:()=>log.filter(e=>e.world==='MAIN')}
}

test('a hidden click installs frames before dispatch, settles the nested mount and releases',async()=>{
  const b=browser()
  const result=await b.worker.inPage({op:'click',tabId:7,selector:'button'},b.job)
  expect(result.controls).toEqual(['ref=field textbox "Field"'])
  expect(result).not.toHaveProperty('hidden')
  expect(b.state.clicks).toBe(1)
  const commands=b.log.map(e=>e.command)
  expect(commands.indexOf('begin')).toBeLessThan(commands.indexOf('click'))
  expect(commands.slice(commands.indexOf('click')).filter(c=>c==='tick').length).toBeGreaterThanOrEqual(2)
  expect(commands.at(-1)).toBe('end')
  expect(b.main().every(e=>e.documents?.[0]==='doc')).toBe(true)
  expect(b.w.window.requestAnimationFrame).toBe(b.w.request)
  expect(b.elapsed()).toBeGreaterThanOrEqual(1500)
  const read=await b.worker.inPage({op:'read',tabId:7},b.job)
  expect(read).not.toHaveProperty('hidden')
})

test('a visible click injects nothing into the page world and keeps its timing',async()=>{
  const b=browser({hidden:false})
  await b.worker.inPage({op:'click',tabId:7,selector:'button'},b.job)
  expect(b.main()).toEqual([])
  expect(b.log.map(e=>e.command)).toEqual(['locate','click','read'])
  expect(b.elapsed()).toBe(250)
})

test('failure, cancel, disconnect and lost access release or stop without replaying',async()=>{
  const b=browser()
  await expect(b.worker.inPage({op:'click',tabId:7,selector:'text=Missing'},b.job)).rejects.toThrow(note)
  expect(b.log.at(-1)?.command).toBe('end')
  expect(b.state.clicks).toBe(0)

  for (const stop of [(job:{cancel:boolean})=>{job.cancel=true},(job:{channel:unknown})=>{job.channel={}}]) {
    const c=browser(), run=c.chrome.scripting.executeScript
    c.chrome.scripting.executeScript=async input=>{
      const out=await run(input)
      if (input.args[1]==='click') stop(c.job)
      return out
    }
    await expect(c.worker.inPage({op:'click',tabId:7,selector:'button'},c.job)).rejects.toThrow('Cancelled')
    expect([c.state.clicks,c.log.at(-1)?.command]).toEqual([1,'end'])
  }

  for (const lose of ['group','allowed','foreign'] as const) {
    const c=browser(), run=c.chrome.scripting.executeScript
    c.chrome.scripting.executeScript=async input=>{
      const out=await run(input)
      if (lose==='group') c.state.group=2
      if (lose==='allowed') c.state.allowed=false
      return out
    }
    await expect(c.worker.inPage({op:'click',tabId:lose==='foreign'?8:7,selector:'button'},c.job)).rejects.toThrow()
    expect([c.main(),c.state.clicks]).toEqual([[],0])
  }
})

test('a hidden batch settles under one lease, reports its steps and releases',async()=>{
  const b=browser()
  const request={origin,tabId:7,timeoutMs:12000,steps:[{op:'read'},{op:'wait',selector:'button'},{op:'wait',selector:'text=Missing'}]}
  const error=await b.worker.batch(request,b.job).catch((e:Error)=>e.message)
  expect(error).toContain('Stopped at step 3')
  expect(error).toContain(note)
  expect(error).toContain('1 read:')
  expect(b.main().filter(e=>e.command==='begin')).toHaveLength(1)
  expect(b.log.at(-1)?.command).toBe('end')
})

// A browser whose typing starts the given page work.
function typing(input:(b:ReturnType<typeof browser>)=>void) {
  const b=browser(), run=b.chrome.scripting.executeScript
  b.chrome.scripting.executeScript=async call=>{
    if (call.args[1]!=='type') return run(call)
    b.state.clicks++
    input(b)
    return [{documentId:'doc',result:{before:'old',url:origin}}]
  }
  return b
}
const typeThen=(timeoutMs?:number)=>({origin,tabId:7,timeoutMs:12000,steps:[{op:'type',selector:'input',text:'a',expect:'text=Field',timeoutMs}]})

test('a hidden batch draws the frames typing scheduled before it confirms, within short deadlines too',async()=>{
  for (const timeoutMs of [undefined,500,200]) {
    const ran:number[]=[]
    const b=typing(b=>{
      const ticks=()=>b.log.filter(e=>e.command==='tick').length
      b.w.raf(()=>{ran.push(ticks());b.w.raf(()=>{ran.push(ticks());b.state.mounted=true})})
    })
    const {report}=await b.worker.batch(typeThen(timeoutMs),b.job)
    expect(report).toStartWith('1 type: confirmed')
    expect(b.log.find(e=>e.command==='locate' && e.selector==='text=Field')?.mounted).toBe(true)
    expect(ran).toHaveLength(2)
    expect(ran[1]!).toBeGreaterThan(ran[0]!)
    expect(b.elapsed()).toBeLessThan(timeoutMs ?? 4500)
    expect([b.state.clicks,b.log.at(-1)?.command]).toEqual([1,'end'])
  }
})

test('a hidden batch draws no frame after the page changed its address, was cancelled or ran out of time',async()=>{
  for (const [stop,reason] of [
    [(b:ReturnType<typeof browser>)=>{b.state.url=origin+'/next'},'Target changed'],
    [(b:ReturnType<typeof browser>)=>{b.job.cancel=true},'Cancelled'],
  ] as const) {
    let later=false
    const b=typing(b=>b.w.raf(()=>{stop(b);b.w.raf(()=>later=true)}))
    await expect(b.worker.batch(typeThen(),b.job)).rejects.toThrow(reason)
    expect(later).toBe(false)
    expect(b.log.at(-1)?.command).toBe('end')
  }
  // The deadline passes while the tab's ownership is being checked for the next frame.
  let asked=0
  const b=typing(b=>{b.state.onTab=()=>{if (++asked===2) b.advance(10000)}})
  await expect(b.worker.batch(typeThen(),b.job)).rejects.toThrow('may have acted')
  expect(b.main().filter(e=>e.command==='tick' && e.at>=4500)).toEqual([])
})

test('a hidden batch that runs out of time keeps the reason of its last miss',async()=>{
  const short={origin,tabId:7,timeoutMs:12000,steps:[{op:'wait',selector:'text=Missing',timeoutMs:200}]}
  const b=browser()
  await expect(b.worker.batch(short,b.job)).rejects.toThrow(note)
  const c=browser(), run=c.chrome.scripting.executeScript
  c.chrome.scripting.executeScript=async call=>{
    const out=await run(call)
    if (call.args[1]==='locate') c.state.onTab=()=>c.advance(10000)
    return out
  }
  await expect(c.worker.batch(short,c.job)).rejects.toThrow(note)
})

test('a frame asked for during the last wait is drawn before the page is let go',async()=>{
  const b=browser()
  let asked=false, drawn=false
  const run=b.chrome.scripting.executeScript
  let sleeps=0
  const worker=new Function('chrome','fetch','setTimeout','Date',background+';return {batch}')(
    b.chrome,()=>new Promise(()=>undefined),(f:()=>void,ms:number)=>{
      b.advance(ms)
      // A page timer that fires during the last sleep of the read.
      if (++sleeps && !asked) {asked=true;b.w.raf(()=>drawn=true)}
      f()
    },{now:()=>b.elapsed()})
  b.chrome.scripting.executeScript=run
  await worker.batch({origin,tabId:7,timeoutMs:12000,steps:[{op:'read'}]},b.job)
  expect(drawn).toBe(true)
})

test('a frame asked for during a pause step is drawn, also when it is the last step',async()=>{
  const b=browser()
  let asked=false, drawn=false
  const worker=new Function('chrome','fetch','setTimeout','Date',background+';return {batch}')(
    b.chrome,()=>new Promise(()=>undefined),(f:()=>void,ms:number)=>{
      b.advance(ms)
      if (ms===777 && !asked) {asked=true;b.w.raf(()=>drawn=true)}
      f()
    },{now:()=>b.elapsed()})
  await worker.batch({origin,tabId:7,timeoutMs:12000,steps:[{op:'pause',ms:777}]},b.job)
  expect([asked,drawn]).toEqual([true,true])
})

test('a tab hidden after the first read keeps the reason of a miss that runs out of time',async()=>{
  const short={origin,tabId:7,timeoutMs:12000,steps:[{op:'wait',selector:'text=Missing',timeoutMs:200}]}
  const b=browser({hidden:false}), run=b.chrome.scripting.executeScript
  b.chrome.scripting.executeScript=async call=>{
    if (call.args[1]==='locate') b.w.document.hidden=true
    const out=await run(call)
    if (call.args[1]==='begin') b.advance(10000)
    return out
  }
  await expect(b.worker.batch(short,b.job)).rejects.toThrow(note)
})

test('a navigation or a new document is never acted on again',async()=>{
  const c=browser(), inject=c.chrome.scripting.executeScript
  c.chrome.scripting.executeScript=async input=>{
    const out:any=await inject(input)
    if (input.args[1]==='read' && input.world!=='MAIN') out[0]={...out[0],documentId:'next'}
    return out
  }
  expect(await c.worker.inPage({op:'click',tabId:7,selector:'button'},c.job)).toEqual({effect:'Navigation observed. Read again.'})
  expect(c.state.clicks).toBe(1)
  // The destination is only reported: no frame of it is started or drawn.
  expect(c.main().filter(e=>e.documents?.[0]==='next')).toEqual([])
})

test('a hidden batch that only reads draws the frame its own settling asked for',async()=>{
  const b=browser()
  b.w.animations.push(animation('running',200,()=>b.w.raf(()=>b.state.mounted=true)))
  const {report}=await b.worker.batch({origin,tabId:7,timeoutMs:12000,steps:[{op:'read'}]},b.job)
  expect(report).toContain('textbox "Field"')
})

test('a browser access failure is not reported as a hidden page, and a failed frame injection does not stop a read',async()=>{
  const b=browser(), run=b.chrome.scripting.executeScript
  b.chrome.scripting.executeScript=async input=>{
    if (input.world==='MAIN') throw Error('unsupported')
    return run(input)
  }
  expect((await b.worker.inPage({op:'read',tabId:7},b.job)).url).toBe(origin)
  b.chrome.scripting.executeScript=async()=>{throw Error('Permission denied')}
  const error=await b.worker.inPage({op:'click',tabId:7,selector:'button'},b.job).catch((e:Error)=>e.message)
  expect(error).toContain('Browser denied page access')
  expect(error).not.toContain(note)
})
