// Runs in the extension's isolated world. Never put references or field contents in the DOM.
export const pageScript = String.raw`
function pageControl(origin, op, selector, text, submit, candidate) {
  if (location.origin !== origin) return { error: 'Page changed origin. Read again.' }
  const state = globalThis.mendControls ??= { ids: new WeakMap(), next: 0, key: crypto.getRandomValues(new Uint32Array(2)).join('-') }
  const clean = s => (s || '').replace(/\s+/g, ' ').trim()
  const visible = e => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    e.getClientRects().length && !e.closest('[inert],[aria-hidden=true]') && e.offsetWidth && e.offsetHeight
  const disabled = e => e.matches(':disabled') || !!e.closest('[aria-disabled=true]') || getComputedStyle(e).pointerEvents === 'none'
  const sensitive = e => e.type === 'password' || e.type === 'file' || /password|one-time-code|cc-|otp|cvc|cvv|card.?number|passcode/i.test([e.autocomplete,e.name,e.id,e.ariaLabel,e.placeholder].join(' '))
  const role = e => e.getAttribute('role') || ({ A:'link', SELECT:'combobox', TEXTAREA:'textbox', BUTTON:'button', DIALOG:'dialog', SUMMARY:'button' })[e.tagName] ||
    (['submit','reset','button','image'].includes(e.type) ? 'button' : ['checkbox','radio','range'].includes(e.type) ? e.type : e.isContentEditable || e.tagName === 'INPUT' ? 'textbox' : 'button')
  const name = e => clean((e.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => document.getElementById(id)?.textContent).join(' ')) || clean(e.ariaLabel) ||
    clean(e.labels?.[0]?.innerText) || clean(e.title) || clean(e.alt) || clean(e.placeholder) ||
    (e.type === 'submit' && e.tagName === 'INPUT' ? clean(e.value) : '') ||
    (e.matches('dialog,[role=dialog],[role=alertdialog]') ? clean(e.querySelector('h1,h2,h3,[role=heading]')?.innerText) :
    !e.isContentEditable && !e.matches('input,textarea,select,[role=textbox]') && clean(e.innerText)) ||
    clean(e.querySelector('svg title')?.textContent) || clean(e.querySelector('[aria-label]')?.getAttribute('aria-label')) || clean(e.querySelector('img[alt]')?.alt) || clean(e.dataset.tooltip)
  const dialogs = [...document.querySelectorAll('dialog[open],[role=dialog],[role=alertdialog]')].filter(visible)
  const modal = dialogs.findLast(e => e.matches(':modal,[aria-modal=true]'))
  const root = modal || document
  const nodes = [...root.querySelectorAll('a[href],button,input,textarea,select,summary,canvas,label,[contenteditable]:not([contenteditable=false]),[onclick],[tabindex]:not([tabindex="-1"]),[role]')]
    .filter(e => (e.matches('a[href],button,input,textarea,select,summary,canvas,[contenteditable],[onclick],[tabindex]:not([tabindex="-1"])') || (e.control && !visible(e.control)) || /^(button|link|menuitem.*|option|tab|switch|radio|checkbox|textbox|combobox|treeitem)$/.test(e.role)) && visible(e))
  const controls = nodes.map(e => {
    const r = role(e), label = name(e), dialog = e.closest('dialog,[role=dialog],[role=alertdialog]')
    const signature = JSON.stringify([location.href,r,label,e.href,e.type,e.name,dialog && name(dialog)])
    let item = state.ids.get(e)
    if (item?.signature !== signature) {
      item = { signature, ref: 'ref=' + state.key + '-' + ++state.next }
      state.ids.set(e,item)
    }
    const flags = [disabled(e) && 'disabled',e.readOnly && 'readonly',sensitive(e) && 'protected',(e.checked || e.control?.checked) && 'checked',e.open && 'open',
      ...['pressed','expanded','selected','checked','invalid'].map(k => e.hasAttribute('aria-'+k) && k+'='+e.getAttribute('aria-'+k))].filter(Boolean)
    const line = item.ref+' '+r+' '+JSON.stringify(label.slice(0,80) || '(unnamed)')+(flags.length ? ' '+flags.join(' ') : '')
    return { e, label, ref:item.ref, line, dialog }
  }).sort((a,b) => Number(!!b.dialog)-Number(!!a.dialog))
  const lines = controls.slice(0,100).map(c => c.line)
  const headings = dialogs.map(d => 'dialog '+JSON.stringify(name(d).slice(0,80)))
  const page = document.querySelector('[contenteditable]:not([contenteditable=false]),[role=textbox]') ? '' : clean((modal || document.body)?.innerText).slice(0,3500)
  const snapshot = ['Use selector ref=… from this read. Never retry an uncertain action.', ...headings, ...lines,
    controls.length > lines.length ? 'More controls not shown' : '', page].filter(Boolean).join('\n').slice(0,12000)
  if (op === 'read') return { url:location.href, title:document.title, text:snapshot, scroll:[scrollX,scrollY] }
  if (op === 'screen') {
    if ([...document.querySelectorAll('iframe,object,embed,input,textarea,[contenteditable],[role=textbox]')].some(e=>e.getClientRects().length && (sensitive(e) || e.matches('iframe,object,embed,[contenteditable],[role=textbox]') || !!e.value && !e.matches('[type=checkbox],[type=radio],[type=button],[type=submit]')))) return {error:'Capture blocked: private field or embedded content.'}
    return {width:innerWidth,height:innerHeight,x:scrollX,y:scrollY,scale:devicePixelRatio,stamp:snapshot}
  }
  if (op === 'point') {
    const hit=document.elementFromPoint(selector,text)
    if (!hit || modal && !modal.contains(hit) || disabled(hit) || sensitive(hit) || hit.closest('iframe,object,embed,input,textarea,[contenteditable],[role=textbox]')) return {error:'Unsafe coordinate target'}
    return {x:selector,y:text}
  }
  const fail = (reason, choices=controls) => ({ error: reason+' Read again. Untrusted controls: '+choices.slice(0,4).map(c=>c.line).join('; ').slice(0,185) })
  const ref = selector.startsWith('ref=')
  let matches
  try {
    matches = ref ? controls.filter(c=>c.ref === selector) : selector.startsWith('text=') ?
      controls.filter(c=>c.label && c.label === clean(selector.slice(5))) : controls.filter(c=>c.e.matches(selector))
  } catch { return fail('Invalid CSS. Use ref= or text=exact name.') }
  if (ref && !matches.length) return fail('Stale reference. Nothing sent.')
  const ready = matches.filter(c=>!disabled(c.e))
  if (!ready.length) return { ...fail(matches.length ? 'Control disabled.' : 'No visible match.',matches.length ? matches : controls), wait:true }
  if (ready.length !== 1) return fail('Ambiguous. Nothing sent.', ready)
  const {e} = ready[0]
  if (sensitive(e) || e.control && sensitive(e.control)) return { error:'Protected field. Nothing sent.' }
  e.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'})
  const rect = e.getBoundingClientRect()
  const hit = document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2)
  if (!hit || !e.contains(hit)) return { ...fail('Control covered.'), wait:true }
  const position={x:rect.left+rect.width/2,y:rect.top+rect.height/2,width:rect.width,height:rect.height,ref:ready[0].ref,line:ready[0].line}
  if (candidate && Object.keys(position).some(k=>position[k]!==candidate[k])) return fail('Control moved or changed. Nothing sent.')
  if (op==='locate' || op==='focus') {
    if (op==='focus') { e.focus(); if (document.activeElement!==e) return {error:'Could not focus control'} }
    return position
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
  return { before:snapshot, url:location.href }
}
`
