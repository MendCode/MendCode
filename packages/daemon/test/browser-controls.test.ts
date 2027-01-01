import { expect, test } from 'bun:test'
import { createUserBrowserTool, userBrowserInput } from '@mendcode/tools'
import { toWire } from '../src/browser-bridge'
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
