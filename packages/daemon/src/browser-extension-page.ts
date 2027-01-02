// Runs in the extension's isolated world. Never put references or field contents in the DOM.
export const pageScript = String.raw`
function pageControl(origin, op, selector, text, submit, candidate, offset=0) {
  if (location.origin !== origin) return { error: 'Page changed origin. Read again.' }
  if (!Number.isSafeInteger(offset) || offset<0) return {error:'Read offset must be a nonnegative safe integer.'}
  const note = 'This tab is hidden; the page may not be drawn. Ask the user to bring the tab to the front.'
  // Tells the worker to settle the page and probe again; the worker removes it.
  const seen = result => document.hidden ? {...result,hidden:true} : result
  const state = globalThis.mendControls ??= { ids: new WeakMap(), next: 0, key: crypto.getRandomValues(new Uint32Array(2)).join('-') }
  const clean = s => (s || '').replace(/\s+/g, ' ').trim()
  const visible = e => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    e.getClientRects().length && !e.closest('[inert],[aria-hidden=true]') && e.offsetWidth && e.offsetHeight
  const disabled = e => e.matches(':disabled') || !!e.closest('[aria-disabled=true]') || getComputedStyle(e).pointerEvents === 'none'
  const editor = '[role~=textbox],[role~=searchbox],[contenteditable]:not([contenteditable=false])'
  const field = e => e.isContentEditable || e.matches('input,textarea,select,'+editor)
  const sensitive = e => e.type === 'password' || e.type === 'file' || /password|one-time-code|cc-|otp|cvc|cvv|card.?number|passcode/i.test([e.autocomplete,e.name,e.id,e.ariaLabel,e.placeholder].join(' '))
  const privateText = e => field(e) || e.matches('[role~=combobox],[role~=spinbutton]')
  const roles = e => clean(e.getAttribute('role')).split(' ')
  const role = e => roles(e)[0] || ({ A:'link', SELECT:'combobox', TEXTAREA:'textbox', BUTTON:'button', DIALOG:'dialog', SUMMARY:'button' })[e.tagName] ||
    (['submit','reset','button','image'].includes(e.type) ? 'button' : ['checkbox','radio','range'].includes(e.type) ? e.type : e.isContentEditable || e.tagName === 'INPUT' ? 'textbox' : 'button')
  // A picked option of a custom list is that field's value, as a native selected option is.
  const option = e => roles(e).includes('option')
  const picked = e => option(e) && (e.getAttribute('aria-selected')==='true' || e.getAttribute('aria-checked')==='true')
  const shadowOf = e => e.shadowRoot || globalThis.chrome?.dom?.openOrClosedShadowRoot?.(e)
  // Pixels cross shadow boundaries, open or closed: so does this.
  const deep = (root, found=[]) => {
    for (const e of root.querySelectorAll('*')) {
      found.push(e)
      const shadow = shadowOf(e)
      if (shadow) deep(shadow,found)
    }
    return found
  }
  const placed = e => {
    state.hits ??= new WeakMap()
    if (!state.hits.has(e)) state.hits.set(e,++state.next)
    const r = e.getBoundingClientRect()
    return state.hits.get(e)+':'+[r.left,r.top,r.width,r.height].map(Math.round).join()
  }
  // Index only rendered, public text. A label lookup must not bypass an excluded ancestor.
  const ranges = new Map(), parts = []
  const dialogSelector = 'dialog[open],[role~=dialog],[role~=alertdialog]'
  const dialogs = []
  const visit = (e, priority=2, dialog=null, excluded=false) => {
    if (e.nodeType===3) { if (!excluded) parts.push({priority,data:e.data}); return }
    if (e.nodeType!==1 || e.matches('script,style,template,iframe,object,embed,option,optgroup,[hidden],[inert],[aria-hidden=true]')) return
    const style = getComputedStyle(e)
    const svgTitle = e.matches('svg title')
    if (style.display==='none' && !svgTitle || style.visibility==='hidden' || style.visibility==='collapse' || style.opacity==='0' || style.contentVisibility==='hidden') return
    if (e.matches(dialogSelector) && visible(e)) {
      dialogs.push(e)
      dialog=e
      priority=0
    } else if (e.matches('nav,aside,[role~=navigation],[role~=complementary]')) priority=3
    else if (priority===2 && e.matches('main,article,[role~=main],[role~=article]')) priority=1
    if (svgTitle) priority=4
    const range = {start:parts.length,index:ranges.size,dialog}
    if (!excluded) ranges.set(e,range)
    // A modal inside an editor still blocks the background. Never index its contents.
    excluded ||= privateText(e) || picked(e)
    const block = !excluded && (!['inline','contents'].includes(style.display) || e.matches('br'))
    if (block) parts.push({priority,data:' '})
    const assigned = e.assignedNodes?.()
    const children = assigned?.length ? assigned : e.shadowRoot ? e.shadowRoot.childNodes :
      globalThis.chrome?.dom?.openOrClosedShadowRoot?.(e) ? [] : e.childNodes
    for (const child of children) visit(child,priority,dialog,excluded)
    if (block) parts.push({priority,data:' '})
    range.end=parts.length
    range.limit=ranges.size
  }
  if (document.body) visit(document.body)
  const modal = dialogs.findLast(e => e.matches(':modal,[aria-modal=true]'))
  const scope = ranges.get(modal) || {start:0,end:modal ? 0 : parts.length,index:0,limit:0}
  const included = e => {
    const range = ranges.get(e)
    return range && (!modal || range.index>=scope.index && range.index<scope.limit)
  }
  const safeText = e => {
    if (!included(e)) return ''
    const {start,end} = ranges.get(e)
    return clean(parts.slice(start,end).map(p=>p.data).join(''))
  }
  const descendant = (e,css) => [...e.querySelectorAll(css)].find(d => included(d) && !picked(d))
  const name = e => clean((e.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map(id => safeText(e.getRootNode().getElementById(id))).join(' ')) || clean(e.ariaLabel) ||
    safeText(e.labels?.[0]) || clean(e.title) || clean(e.alt) || clean(e.placeholder) ||
    (e.matches(dialogSelector) ? safeText(descendant(e,'h1,h2,h3,[role~=heading]')) : safeText(e)) ||
    clean(descendant(e,'[aria-label]')?.getAttribute('aria-label')) || clean(descendant(e,'img[alt]')?.alt) || clean(e.dataset.tooltip)
  const nodes = [...document.querySelectorAll('a[href],button,input,textarea,select,summary,canvas,label,[contenteditable]:not([contenteditable=false]),[onclick],[tabindex]:not([tabindex="-1"]),[role]')]
    .filter(e => included(e))
    .filter(e => (e.matches('a[href],button,input,textarea,select,summary,canvas,[contenteditable],[onclick],[tabindex]:not([tabindex="-1"])') || (e.control && !visible(e.control)) || roles(e).some(r=>/^(button|link|menuitem.*|option|tab|switch|radio|checkbox|textbox|searchbox|combobox|treeitem)$/.test(r))) && visible(e))
  const controls = nodes.map(e => {
    // A picked option can still be pressed, but says neither its value nor that it is the picked one.
    const r = role(e), label = picked(e) ? '' : name(e), {dialog} = ranges.get(e)
    const signature = JSON.stringify([location.href,r,label,e.href,e.type,e.name,dialog && name(dialog)])
    let item = state.ids.get(e)
    if (item?.signature !== signature) {
      item = { signature, ref: 'ref=' + state.key + '-' + ++state.next }
      state.ids.set(e,item)
    }
    const flags = [disabled(e) && 'disabled',e.readOnly && 'readonly',sensitive(e) && 'protected',(e.checked || e.control?.checked) && 'checked',e.open && 'open',
      ...['pressed','expanded','selected','checked','invalid'].map(k => !(option(e) && (k==='selected' || k==='checked')) && e.hasAttribute('aria-'+k) && k+'='+e.getAttribute('aria-'+k))].filter(Boolean)
    const line = item.ref+' '+r+' '+JSON.stringify(label.slice(0,80) || '(unnamed)')+(flags.length ? ' '+flags.join(' ') : '')
    return { e, label, ref:item.ref, line, dialog }
  }).sort((a,b) => Number(!!b.dialog)-Number(!!a.dialog))
  const lines = controls.map(c => c.line)
  const headings = dialogs.filter(included).map(d => 'dialog '+JSON.stringify(name(d).slice(0,80)))
  const buckets = [[],[],[]]
  for (let i=scope.start;i<scope.end;i++) {
    const {priority,data} = parts[i]
    if (priority!==4) buckets[Math.min(priority,2)].push(data)
  }
  const page = buckets.map(b=>clean(b.join(''))).filter(Boolean).join('\n')
  const guidance = lines.length && 'Use selector ref=… from this read. Never retry an uncertain action.'
  const snapshot = [page,...headings,guidance,...lines,document.hidden && !lines.length && note].filter(Boolean).join('\n')
  const stamp = () => [...headings,...lines.slice(0,100),page.slice(0,3500)].join('\n').slice(0,12000)
  if (op === 'read') {
    const total = snapshot.length
    const split = n => /[\uD800-\uDBFF]/.test(snapshot[n-1]) && /[\uDC00-\uDFFF]/.test(snapshot[n])
    if (split(offset)) return {error:'Read offset splits a character. Use the previous continuation offset.'}
    let end = Math.min(total,offset+(selector==='preview' ? 1500 : 3500))
    if (end<total && end>page.length && snapshot[end]!=='\n') {
      const start = snapshot.lastIndexOf('\n',end-1)+1
      if (start>offset) end=start
    }
    if (split(end)) end--
    return seen({ url:location.href, title:document.title, text:snapshot.slice(offset,end), scroll:[scrollX,scrollY], offset,total,
      ...(end<total ? {nextOffset:end} : {}), ...(selector==='verify' ? {stamp:stamp(),controls:lines.slice(0,6)} : {}) })
  }
  if (op === 'screen') {
    const blocked = 'iframe,object,embed,[contenteditable],'+editor
    const all = deep(document)
    // What a read keeps private must not go out as pixels: a picked option, or a custom field showing a value.
    const shows = e => picked(e) || e.matches('[role~=combobox],[role~=spinbutton]') && !e.matches('input,textarea,select') &&
      !!(clean(e.textContent) || e.getAttribute('aria-valuetext') || e.getAttribute('aria-valuenow'))
    if (all.some(e=>e.getClientRects().length && (shows(e) || e.matches('input,textarea,select,'+blocked) && (sensitive(e) || e.matches(blocked) || !!e.value && !e.matches('[type=checkbox],[type=radio],[type=button],[type=submit]'))))) return {error:'Capture blocked: private field or embedded content.'}
    return {width:innerWidth,height:innerHeight,x:scrollX,y:scrollY,scale:devicePixelRatio,stamp:stamp(),layout:all.filter(e=>e.getClientRects().length).map(placed)}
  }
  if (op === 'point') {
    let hit=document.elementFromPoint(selector,text)
    const path=hit ? [hit] : []
    for (let root; hit && (root=shadowOf(hit));) {
      const inner=root.elementFromPoint(selector,text)
      if (!inner || path.includes(inner)) break
      path.push(hit=inner)
    }
    if (!hit || modal && !included(path[0]) || path.some(e=>disabled(e) || sensitive(e) || e.closest('iframe,object,embed,input,textarea,[contenteditable],'+editor))) return {error:'Unsafe coordinate target'}
    return {x:selector,y:text,target:placed(hit)}
  }
  let matches
  const fail = (reason, choices=controls) => {
    const missing = document.hidden && matches && !matches.length
    // The bridge cuts errors at 300 characters: the note leaves less room for choices.
    const list = choices.slice(0,4).map(c=>c.line).join('; ').slice(0,missing ? 90 : 185)
    return seen({ error: reason+(missing ? ' '+note : '')+' Read again.'+(list || !missing ? ' Untrusted controls: '+list : '') })
  }
  const ref = selector.startsWith('ref=')
  try {
    matches = ref ? controls.filter(c=>c.ref === selector) : selector.startsWith('text=') ?
      controls.filter(c=>c.label && c.label === clean(selector.slice(5))) : controls.filter(c=>c.e.matches(selector))
  } catch { return fail('Invalid CSS. Use ref= or text=exact name.') }
  if (ref && !matches.length) return fail('Stale reference. Nothing sent.')
  const ready = matches.filter(c=>!disabled(c.e))
  if (!ready.length) return { ...fail(matches.length ? 'Control disabled.' : 'No visible match.',matches.length ? matches : controls), wait:true }
  if (ready.length !== 1) return fail('Ambiguous. Nothing sent.', ready)
  const {e} = ready[0]
  if (sensitive(e) || e.control && sensitive(e.control)) return seen({ error:'Protected field. Nothing sent.' })
  e.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'})
  const rect = e.getBoundingClientRect()
  const hit = document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2)
  if (!hit || !e.contains(hit)) return { ...fail('Control covered.'), wait:true }
  const position={x:rect.left+rect.width/2,y:rect.top+rect.height/2,width:rect.width,height:rect.height,ref:ready[0].ref,line:ready[0].line}
  if (candidate && Object.keys(position).some(k=>position[k]!==candidate[k])) return fail('Control moved or changed. Nothing sent.')
  if (op==='locate' || op==='focus') {
    if (op==='focus') { e.focus(); if (document.activeElement!==e) return {error:'Could not focus control'} }
    return seen(position)
  }
  if (op === 'click') {
    if (typeof e.click !== 'function') return fail('Not clickable.')
    e.click()
  } else {
    const select = e instanceof HTMLSelectElement
    const editable = e.isContentEditable
    if (e.readOnly || !(editable || select || e instanceof HTMLTextAreaElement || (e instanceof HTMLInputElement && /^(text|search|email|url|tel|number|date|time|month|week|datetime-local)$/.test(e.type)))) return fail('Not a writable text field.')
    if (submit && !e.form) return fail('No form to submit. Type without submit.')
    let value = text
    if (select) {
      const opts = [...e.options].filter(o=>!o.matches(':disabled') && !o.hidden && (o.label===text || o.value===text))
      if (opts.length !== 1 || select && e.multiple) return fail('Choose one unique enabled option.')
      value = opts[0].value
      if ([...e.options].filter(o=>o.value===value).length!==1) return fail('Duplicate option value.')
    }
    if (e.maxLength >= 0 && text.length > e.maxLength) return fail('Text exceeds field limit.')
    e.focus()
    if (!e.isConnected || disabled(e) || e.readOnly || sensitive(e)) return fail('Field changed on focus.')
    if (editable) e.textContent = value
    else Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,value)
    e.dispatchEvent(new Event('input',{bubbles:true}))
    e.dispatchEvent(new Event('change',{bubbles:true}))
    const retained = () => e.isConnected && (editable ? e.textContent : e.value) === value
    if (!retained() || e.validity?.valid === false) return {error:'Field rejected or changed after input. Not submitted. Read before continuing.'}
    if (submit) {
      if (!e.form || !e.form.matches(':valid') || disabled(e)) return {error:'Input sent; form not ready. Not submitted.'}
      HTMLFormElement.prototype.requestSubmit.call(e.form)
    }
  }
  return { before:stamp(), url:location.href }
}

// Runs in the page's own world, only while an operation works on a hidden document. Nothing but the lease id
// goes in and nothing comes out: the page can read and change everything here.
function hiddenFrames(origin, command, lease) {
  const key = Symbol.for('mendcode.frames')
  let state = window[key]
  if (command === 'end') { if (state?.lease === lease) state.stop(); return }
  if (location.origin !== origin || !document.hidden) return
  if (state && state.lease !== lease) {
    if (command !== 'begin') return
    state.stop()
    state = undefined
  }
  if (!state) {
    const request = window.requestAnimationFrame, cancel = window.cancelAnimationFrame
    const pending = new Map()
    let live = true
    // Each callback also stays queued natively, so showing the tab loses none and runs none twice.
    const frame = function (callback) {
      if (!live || !document.hidden || typeof callback !== 'function') return request.call(this,callback)
      const id = request.call(this,time => { if (pending.delete(id)) callback.call(window,time) })
      pending.set(id,callback)
      return id
    }
    // Converted as the native cancel does: a handle passed as a string cancels the same callback. The current
    // lease's queue is used, as the page may have kept the wrapper of an earlier one.
    // Limit: a native cancel saved before this cannot be seen while hidden, so that callback still runs.
    const drop = function (id) { const handle = id>>>0; window[key]?.pending.delete(handle); return cancel.call(this,handle) }
    const shown = () => { if (!document.hidden) stop() }
    const stop = () => {
      live = false
      clearTimeout(expiry)
      document.removeEventListener('visibilitychange',shown)
      window.removeEventListener('pagehide',stop)
      if (window.requestAnimationFrame === frame) window.requestAnimationFrame = request
      if (window.cancelAnimationFrame === drop) window.cancelAnimationFrame = cancel
      delete window[key]
    }
    const tick = () => {
      const now = performance.now()
      for (const id of [...pending.keys()]) {
        if (!live || !document.hidden) break
        const callback = pending.get(id)
        if (!callback) continue
        pending.delete(id)
        cancel.call(window,id)
        // As natively: the page's error reaches its own reporting and the later callbacks still run.
        try { callback.call(window,now) } catch (error) { window.reportError(error) }
      }
    }
    // Only for a worker that disappears before it ends the lease.
    const expiry = setTimeout(stop,30000)
    window.requestAnimationFrame = frame
    window.cancelAnimationFrame = drop
    document.addEventListener('visibilitychange',shown)
    window.addEventListener('pagehide',stop)
    state = window[key] = { lease, stop, tick, pending }
  }
  if (command === 'tick') state.tick()
  // The page can replace any of this, so its failures are reported to it and never stop the operation.
  try {
    for (const animation of document.getAnimations()) {
      try {
        // Only short ones: a dialog opening. A countdown or a notice that leaves by itself keeps its time.
        if (animation.playState === 'running' && animation.effect?.getComputedTiming().endTime <= 1000) animation.finish()
      } catch (error) {
        // Expected: an animation with a zero playback rate cannot be finished, so it stays as it is.
        if (error.name !== 'InvalidStateError') window.reportError(error)
      }
    }
  } catch (error) { window.reportError(error) }
}
`
