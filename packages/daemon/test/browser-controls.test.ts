import { expect, test } from 'bun:test'
import { createUserBrowserTool, userBrowserInput } from '@mendcode/tools'
import { toWire } from '../src/browser-bridge'
import { batchScript } from '../src/browser-extension-batch'
import { manifest } from '../src/browser-extension-files'

const input = {action:'batch',tabId:7,origin:'https://example.org',steps:[{op:'capture'},{op:'click',selector:'text=Choose',expect:'text=Ready'}]} as const
test('visual access is not a default and batch and visual install always require approval', async()=>{
  expect(JSON.parse(manifest).permissions).not.toContain('debugger')
  const tool=createUserBrowserTool({port:{run:async()=>({ok:true,text:'ok'})}})
  expect(tool.approvalFor!({action:'install',visual:true},{mode:'full'} as never)).toBe(true)
  const args=tool.args.parse(input)
  expect(tool.approvalFor!(args,{mode:'full'} as never)).toBe(true)
  expect(tool.permissionFor!(args)).toBe('execute')
  expect(await tool.preview!(args,{} as never)).toContain('text=Choose')
  const parsed=userBrowserInput(args)
  if(typeof parsed==='string') throw Error(parsed)
  expect(toWire(parsed,4)).toMatchObject({op:'batch',tabId:7,origin:input.origin,id:4,steps:input.steps})
  expect(tool.args.safeParse({...input,steps:[{op:'evaluate',text:'1'}]}).success).toBe(false)
  expect(userBrowserInput({...args,steps:[{op:'navigate',url:'https://other.test'}]})).toContain('approved origin')
  expect(userBrowserInput({...args,steps:[{op:'click',x:5,y:5}]})).toContain('needs selector')
})

test('a verified batch image reaches the same tool image channel as browser screenshots',async()=>{
  const images=[{mime:'image/jpeg' as const,bytes:new Uint8Array([255,216,255])}]
  const tool=createUserBrowserTool({port:{run:async()=>({ok:true,text:'image 1',images})}})
  const result=await tool.execute(tool.args.parse(input),{signal:new AbortController().signal} as never)
  expect(result.images).toEqual(images)
  expect(result.output).toBe('image 1')
})

// The batch worker on a page that answers from `on`; `sent` is every debugger command.
function visual(on:Partial<Record<'read'|'screen'|'point'|'locate',()=>object>>={}) {
  let now=0, document='a'
  const sent:{type:string,x?:number,y?:number}[]=[], url='https://example.org/'
  // The picture is a string: `at` is what is drawn around a point, the rest of it is elsewhere on the page.
  const page={url,picture:'at|rest',released:()=>{}}
  class Canvas { drawn=''; getContext() { return {drawImage:(bitmap:string)=>{this.drawn=bitmap},getImageData:()=>({data:[this.drawn.split('|')[0]]})} } }
  const job={channel:null,cancel:false}
  const answers={read:()=>({url,stamp:'s',text:'page'}),screen:()=>({width:100,height:100,x:0,y:0,scale:1,stamp:'s',layout:['1:0,0,20,10']}),
    point:()=>({x:5,y:5,target:'1:0,0,20,10'}),locate:()=>({x:5,y:5,ref:'go'}),...on}
  const state={pause:(_ms:number)=>{}}
  const chrome={
    debugger:{attach:async()=>{},detach:async()=>{},sendCommand:async(_:unknown,method:string,params:any)=>{
      if (method==='Page.captureScreenshot') return {data:btoa(page.picture)}
      sent.push(params)
      if (params.type==='mouseReleased') page.released()
    }},
    tabs:{update:async()=>{document='b'}},
    open:(next:string)=>{document='b';page.url=next},
    scripting:{executeScript:async({args}:{args?:unknown[]})=>[{documentId:document,result:args ? answers[args[1] as 'read']() : true}]},
  }
  const batch=new Function('chrome','owned','allowed','port','pageControl','pause','Date','createImageBitmap','OffscreenCanvas',batchScript+';return batch')(
    chrome,async()=>({url:page.url}),async()=>true,null,()=>{},async(ms:number)=>{now+=ms;state.pause(ms)},{now:()=>now},(blob:Blob)=>blob.text(),Canvas)
  const run=(steps:object[])=>batch({tabId:7,origin:'https://example.org',timeoutMs:24000,steps},job)
  return {run,sent,job,state,url,page,open:chrome.open,types:()=>sent.map(e=>e.type)}
}
const captureId=(report:string)=>report.match(/capture=([\w-]+)/)![1]

test('a coordinate click is refused when another control took that place, before or after the hover',async()=>{
  for (const changesAt of [1,2,3]) {
    let probes=0
    const b=visual({point:()=>({x:5,y:5,target:++probes>=changesAt ? '2:0,0,20,10' : '1:0,0,20,10'})})
    const {report}=await b.run([{op:'capture'}])
    const error=await b.run([{op:changesAt===3 ? 'double' : 'click',capture:captureId(report),x:5,y:5}]).catch((e:Error)=>e.message)
    expect(error).toContain(['Stale capture','Target moved after hover','Double click target changed'][changesAt-1]!)
    expect(b.types().filter(t=>t==='mousePressed')).toHaveLength(changesAt===3 ? 1 : 0)
  }
})

test('a coordinate click needs the picture around the point to be the approved one, whatever moves elsewhere',async()=>{
  for (const [picture,presses] of [['other on top|rest',0],['at|a clock ticked',1]] as const) {
    const b=visual()
    const {report}=await b.run([{op:'capture'}])
    b.page.picture=picture
    await b.run([{op:'click',capture:captureId(report),x:5,y:5,expect:'button'}]).catch((e:Error)=>expect(e.message).toContain('Stale capture'))
    expect(b.types().filter(t=>t==='mousePressed')).toHaveLength(presses)
  }
})

test('a zone that blinks is clicked when it comes back, and one that keeps animating says so',async()=>{
  for (const [pictures,presses,message] of [[['cursor|rest','at|rest'],1,''],[['one|rest','two|rest'],0,'keeps animating'],[['other|rest','other|rest'],0,'Stale capture']] as const) {
    const b=visual()
    const {report}=await b.run([{op:'capture'}])
    let next=0
    b.page.picture=pictures[0]
    b.state.pause=()=>{if (!next++) b.page.picture=pictures[1]}
    const error=await b.run([{op:'click',capture:captureId(report),x:5,y:5,expect:'button'}]).then(()=>'',(e:Error)=>e.message)
    expect(error).toContain(message)
    expect(b.types().filter(t=>t==='mousePressed')).toHaveLength(presses)
  }
})

test('a click that opens another page of the approved site goes on when the batch waits there',async()=>{
  for (const steps of [[{op:'click',selector:'a',expect:'button'}],[{op:'click',selector:'a'},{op:'wait',selector:'button'}]]) {
    const b=visual()
    b.page.released=()=>b.open('https://example.org/next')
    expect((await b.run(steps)).report).toContain('1 click: ')
  }
  const b=visual()
  b.page.released=()=>b.open('https://example.org/next')
  await expect(b.run([{op:'click',selector:'a'},{op:'click',selector:'button'}])).rejects.toThrow('may have acted')
})

test('only a click may go on to another page: a drag that opens one stops the batch there',async()=>{
  const b=visual()
  b.page.released=()=>b.open('https://example.org/next')
  await expect(b.run([{op:'drag',selector:'button',to:'button'},{op:'wait',selector:'button'}])).rejects.toThrow('may have acted')
})

test('a hold or drag cut by a cancel or its deadline still releases the button where it was pressed',async()=>{
  for (const [step,cancel] of [[{op:'hold',selector:'button',ms:5000},false],[{op:'drag',selector:'button',to:'button'},true]] as const) {
    const b=visual()
    b.state.pause=()=>{if (cancel && b.sent.some(e=>e.type==='mousePressed')) b.job.cancel=true}
    await expect(b.run([step])).rejects.toThrow('may have acted')
    expect(b.sent.at(-1)).toMatchObject({type:'mouseReleased',x:5,y:5})
    expect(b.types().filter(t=>t==='mouseReleased')).toHaveLength(1)
  }
})

test('a confirmed capture keeps its id, and navigating to the current address completes',async()=>{
  expect((await visual().run([{op:'capture',expect:'button'}])).report).toMatch(/capture=[\w-]+\nconfirmed/)
  const b=visual()
  expect((await b.run([{op:'navigate',url:b.url,timeoutMs:1000}])).report).toBe('1 navigate: navigation observed')
})
