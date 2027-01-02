// All debugger commands are fixed here. No page script, protocol command or target id comes from a step.
export const batchScript = String.raw`
const screenshots = new Map()
// A hidden document draws no frames. One lease per operation drives them, pinned to the document an authorized probe named.
// The guard runs before every frame. batch passes its own, which also pins the address and the step's deadline.
function frameLease(tabId, job, guard=async()=>{
  const check=()=>{ if (job.cancel || job.channel!==port) throw Error('Cancelled') }
  check()
  const tab=await owned(tabId)
  check()
  return tab
}) {
  const id=crypto.randomUUID()
  let documentId, origin
  // Frames are a help, never the operation: a failure here must not replace the operation's own result or error.
  const inject=command=>chrome.scripting.executeScript({target:{tabId,documentIds:[documentId]},world:'MAIN',func:hiddenFrames,args:[origin,command,id]}).catch(error=>{
    // Expected when the document navigated away or the tab closed: nothing is left to drive or restore.
    if (!/^(No tab with id|No document with id|No frame with id|Frame with ID .* was removed|The tab was closed)/.test(error.message)) console.warn('Hidden frames '+command+' failed: '+error.message)
  })
  async function drive(command) {
    const tab=await guard()
    if (!tab.pendingUrl && tab.status!=='loading' && new URL(tab.url).origin===origin) await inject(command)
  }
  return {
    get hidden() { return !!documentId },
    // Takes a probe's hidden mark. True when the page was just settled for the first time, so the probe must run again.
    async see(frame, site) {
      const hidden=frame.result.hidden
      delete frame.result.hidden
      if (!hidden) documentId=undefined
      if (!hidden || documentId===frame.documentId) return false
      documentId=frame.documentId;origin=site
      await drive('begin')
      return true
    },
    async wait(ms) {
      await pause(ms)
      // After the sleep, so what the page asked for during it is drawn before it is looked at or released.
      if (documentId) await drive('tick')
    },
    async release() {
      if (!documentId) return
      try { await owned(tabId) }
      catch (error) {
        // The tab closed or access was withdrawn: inject nothing. The page's own expiry restores its frames.
        console.warn('Hidden frames left to expire: '+error.message)
        return
      }
      await inject('end')
    },
  }
}
async function batch(request, job) {
  const {tabId,origin,steps,timeoutMs} = request
  const target={tabId}, report=[], images=[]
  const end=Date.now()+Math.min(timeoutMs,24000)
  let deadline=end, attached=false, index=0, sent=false, documentId, url
  const frames=frameLease(tabId,job,guard)
  // A wait on a hidden page shrinks with the step's budget, so short steps still get several frames.
  const share=ms=>Math.max(10,Math.min(ms,(deadline-Date.now())/4))
  const check=()=>{
    if (job.cancel || job.channel!==port) throw Error('Cancelled')
    if (Date.now()>=deadline) throw Error('Timeout')
  }
  async function guard() {
    check()
    const tab=await owned(tabId)
    if (new URL(tab.url).origin!==origin || tab.pendingUrl || url && url!==tab.url) throw Error('Target changed')
    check()
    return tab
  }
  async function probe(op,selector='',value='') {
    const tab=await guard()
    const [frame]=await chrome.scripting.executeScript({target:documentId?{tabId,documentIds:[documentId]}:{tabId},func:pageControl,args:[origin,op,selector,value,false]})
    if (!frame?.result || documentId && documentId!==frame.documentId) throw Error('Document changed')
    documentId=frame.documentId;url=tab.url
    check()
    if ((op==='read'||op==='locate') && await frames.see(frame,origin)) {
      // Settling can ask for a frame: a batch that only reads draws it here.
      try {
        await frames.wait(share(100))
        return await probe(op,selector,value)
      } catch (error) {
        // Time that runs out while settling must not hide why the control was not there.
        if (frame.result.wait && error.message==='Timeout') throw Error(frame.result.error)
        throw error
      }
    }
    if (frame.result.error && !frame.result.wait) throw Error(frame.result.error)
    return frame.result
  }
  async function stable(selector) {
    let prev, miss
    try {
      for (;;) {
        const pos=await probe('locate',selector)
        miss=pos.wait && pos.error
        if (!pos.wait && prev===JSON.stringify(pos)) return pos
        // These rounds draw a hidden page, so they go on until its budget is nearly spent.
        if (pos.wait && Date.now()+(frames.hidden?20:150)>=deadline) throw Error(pos.error)
        prev=JSON.stringify(pos);await frames.wait(frames.hidden ? share(100) : 100)
      }
    } catch (error) {
      // Time that runs out between two rounds must not hide why the control was not there.
      if (miss && error.message==='Timeout') throw Error(miss)
      throw error
    }
  }
  async function attach() {
    if (attached) return
    await guard()
    if (!chrome.debugger) throw Error('Visual controls require explicit debugger permission')
    await chrome.debugger.attach(target,'1.3');attached=true
  }
  async function command(method,params) {
    await guard()
    return chrome.debugger.sendCommand(target,method,params)
  }
  // The control places are compared one by one at the click: something else moving does not spoil a picture.
  const still=({layout,...view})=>JSON.stringify(view)
  // A cancel or a deadline must not leave the button down: back where it was pressed, and only on the approved origin.
  async function release(pos,clickCount) {
    try {
      if (new URL((await owned(tabId)).url).origin===origin) await chrome.debugger.sendCommand(target,'Input.dispatchMouseEvent',{type:'mouseReleased',x:pos.x,y:pos.y,button:'left',clickCount,buttons:0})
    } catch (error) { console.warn('Mouse release failed: '+error.message) }
  }
  // A reload keeps the address and replaces the document.
  async function replaced() {
    try {
      const [frame]=await chrome.scripting.executeScript({target:{tabId},func:()=>true})
      return !!frame?.documentId && frame.documentId!==documentId
    } catch { return false } // Refused while the next document loads: keep waiting.
  }
  // Places and texts can stay while another control comes on top: what is drawn around the point must be what was approved.
  async function shows(saved,x,y) {
    const pixels=async picture=>{
      const bitmap=await createImageBitmap(new Blob([Uint8Array.from(atob(picture),c=>c.charCodeAt(0))],{type:'image/jpeg'}))
      const draw=new OffscreenCanvas(48,48).getContext('2d')
      draw.drawImage(bitmap,Math.floor(x)-24,Math.floor(y)-24,48,48,0,0,48,48)
      return draw.getImageData(0,0,48,48).data.join()
    }
    let approved,last
    // A blinking cursor gets a second picture, about half a blink later.
    for (let n=0;n<2;n++) {
      if (n) await pause(share(500))
      const {data}=await command('Page.captureScreenshot',saved.shot)
      if (data===saved.data) return
      const now=await pixels(data)
      approved ??= await pixels(saved.data)
      if (now===approved) return
      if (n && now!==last) throw Error('Stale capture: the area keeps animating; use a ref or text selector')
      last=now
    }
    throw Error('Stale capture')
  }
  async function capture(step) {
    const p=step.scope==='element' ? await stable(step.selector) : null
    const view=await probe('screen')
    let clip={x:view.x,y:view.y,width:view.width,height:view.height,scale:1/view.scale}
    if (p) clip={...clip,x:view.x+p.x-p.width/2,y:view.y+p.y-p.height/2,width:p.width,height:p.height}
    if (step.scope==='page') {
      const {cssContentSize}=await command('Page.getLayoutMetrics',{})
      clip={...cssContentSize,scale:1/view.scale}
    }
    if (clip.width*clip.height>12000000 || Math.max(clip.width,clip.height)>16000) throw Error('Capture too large; choose viewport or element')
    const shot={format:'jpeg',quality:70,captureBeyondViewport:true,clip}
    const {data}=await command('Page.captureScreenshot',shot)
    if (still(view)!==still(await probe('screen'))) throw Error('Page changed during capture')
    if (images.join('').length+data.length>850000) throw Error('Image budget exceeded')
    images.push(data)
    const id=crypto.randomUUID()
    if (!p && step.scope!=='page') {
      screenshots.clear()
      screenshots.set(tabId,{id,documentId,url,view,shot,data,until:Date.now()+60000})
    }
    return 'image '+images.length+' '+clip.width+'x'+clip.height+(!p && step.scope!=='page' ? ' capture='+id : '')
  }
  async function pointer(s) {
    let p
    if (s.capture) {
      const saved=screenshots.get(tabId), view=await probe('screen')
      if (!saved || saved.id!==s.capture || saved.documentId!==documentId || saved.url!==url || Date.now()>saved.until || still(view)!==still(saved.view)) throw Error('Stale capture')
      p=await probe('point',s.x,s.y); screenshots.delete(tabId)
      // What is under the point was there, at that place, when the picture was taken.
      if (!saved.view.layout?.includes(p.target)) throw Error('Stale capture')
      await shows(saved,s.x,s.y)
    } else p=await stable(s.selector)
    const mouse=(type,pos,button='none',clickCount=0)=>command('Input.dispatchMouseEvent',{type,x:pos.x,y:pos.y,button,clickCount,buttons:type==='mousePressed'||type==='mouseMoved'&&button==='left'?1:0})
    sent=true
    await mouse('mouseMoved',p)
    if (s.op==='hover') {await pause(s.ms||350);return}
    const same=async()=>JSON.stringify(s.capture ? await probe('point',s.x,s.y) : await probe('locate',s.selector))===JSON.stringify(p)
    if (!await same()) throw Error('Target moved after hover')
    const destination=s.op==='drag' ? await stable(s.to) : p
    if (s.op==='drag' && JSON.stringify(await probe('locate',s.selector))!==JSON.stringify(p)) throw Error('Drag source moved')
    for (let n=1;n<=(s.op==='double'?2:1);n++) {
      if (n===2 && !await same()) throw Error('Double click target changed')
      await mouse('mousePressed',p,'left',n)
      let released=false
      try {
        if (s.op==='hold') await pause(s.ms||600)
        if (s.op==='drag') for (let i=1;i<=8;i++) {
          await mouse('mouseMoved',{x:p.x+(destination.x-p.x)*i/8,y:p.y+(destination.y-p.y)*i/8},'left');await pause(25)
        }
        await mouse('mouseReleased',destination,'left',n)
        released=true
      } finally {
        if (!released) await release(p,n)
      }
    }
  }
  try {
    for (const s of steps) {
      index++;sent=false;deadline=Math.min(end,Date.now()+(s.timeoutMs||4500))
      const before=await probe('read',s.op==='read'?'preview':'verify')
      let result, navigation=false
      if (s.op==='wait') result='ready '+(await stable(s.selector)).line
      else if (s.op==='read') {
        result=before.text || '(empty page)'
        if (before.nextOffset!==undefined) result+='\nPage cut at offset '+before.nextOffset+' of '+before.total+'. Continue with user_browser {action:"read",tabId:'+tabId+',offset:'+before.nextOffset+'}'
      }
      else if (s.op==='pause') {await frames.wait(s.ms);result='paused'}
      else if (s.op==='type') {
        const p=await stable(s.selector);sent=true
        const typed=await probe('type',p.ref,s.text)
        if (!typed.before) throw Error('Input not confirmed')
        result='field accepted input'
      } else if (s.op==='navigate'||s.op==='back'||s.op==='forward') {
        await guard()
        if (s.op==='navigate' && (new URL(s.url).origin!==origin || !await allowed(s.url))) throw Error('Destination refused')
        if (s.op!=='navigate') {
          await attach()
          const {entries,currentIndex}=await command('Page.getNavigationHistory',{})
          const entry=entries[currentIndex+(s.op==='back'?-1:1)]
          if (!entry || new URL(entry.url).origin!==origin || !await allowed(entry.url)) throw Error('History destination refused')
          sent=true;navigation=true
          await command('Page.navigateToHistoryEntry',{entryId:entry.id})
        } else {
        sent=true;navigation=true
        await chrome.tabs.update(tabId,{url:s.url})
        }
      } else {
        await attach()
        if (s.op==='capture') result=await capture(s)
        else if (s.op==='scroll') {
          sent=true;await command('Input.dispatchMouseEvent',{type:'mouseWheel',x:5,y:5,deltaX:0,deltaY:s.y})
        } else if (s.op==='key') {
          const p=await stable(s.selector);const focused=await probe('focus',p.ref)
          if (focused.ref!==p.ref) throw Error('Focus target changed')
          sent=true
          const code=({Enter:13,Escape:27,Tab:9,Space:32,ArrowUp:38,ArrowDown:40,ArrowLeft:37,ArrowRight:39,Home:36,End:35,PageDown:34,PageUp:33})[s.key]
          if (!code) throw Error('Unsupported key')
          for (const type of ['rawKeyDown','keyUp']) await command('Input.dispatchKeyEvent',{type,key:s.key==='Space'?' ':s.key,code:s.key,windowsVirtualKeyCode:code})
        } else if (['click','hover','double','hold','drag'].includes(s.op)) await pointer(s)
        else throw Error('Unknown step')
      }
      if (sent) {
        await pause(frames.hidden ? share(150) : 150)
        let tab=await owned(tabId)
        while (tab.pendingUrl || tab.status==='loading' || navigation && tab.url===url && !await replaced()) {
          check();await pause(100);tab=await owned(tabId)
        }
        if (new URL(tab.url).origin!==origin) throw Error('Target changed origin')
        // A click may open another page of the approved site: followed only when the batch says what it waits for there.
        const moved=s.op==='click' && (s.expect || steps[index]?.op==='wait') && (tab.url!==url || await replaced())
        if (navigation || moved) {url=undefined;documentId=undefined;result=navigation?'navigation observed':'page opened'}
        // Hidden pages delay their own timers to about a second: keep drawing until what the step started can show.
        else for (const until=Date.now()+Math.min(1500,(deadline-Date.now())/2), gap=share(150); frames.hidden && Date.now()<until;) await frames.wait(gap)
      }
      if (s.expect) result=(s.op==='read'||s.op==='capture'?result+'\n':'')+'confirmed '+(await stable(s.expect)).line
      const after=await probe('read','verify')
      if (s.op==='scroll' && String(before.scroll)!==String(after.scroll)) result='scroll '+after.scroll
      if (!result && before.stamp!==after.stamp) result='page changed; verify effect'
      if (!result) throw Error('Effect unconfirmed; add an expected selector')
      report.push(index+' '+s.op+': '+result)
    }
    return {report:report.join('\n'),images}
  } catch (error) {
    throw Error('Stopped at step '+index+(sent?' (may have acted; do not replay)':'')+': '+error.message+'\nUntrusted completed steps:\n'+report.join('\n').slice(-1800))
  } finally {
    await frames.release()
    if (attached) await chrome.debugger.detach(target).catch(()=>{})
  }
}
`
