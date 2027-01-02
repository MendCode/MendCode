// The browser extension and its native host, as text. They live in this module, which is imported only when the extension is
// installed or enabled, so a MendCode that never uses it holds none of them (an embedded file would be loaded by every process).

import { packedWorker } from './browser-extension-pack' with { type: 'macro' }

/** manifest.json */
export const manifest = String.raw`{
  "manifest_version": 3,
  "name": "MendCode",
  "description": "Lets MendCode work in its own tab group, in background tabs, on sites you allow, and (if you turn it on) organize your tabs.",
  "version": "0.2.3",
  "key": "__KEY__",
  "minimum_chrome_version": "116",
  "permissions": ["tabs", "tabGroups", "scripting", "nativeMessaging", "storage", "alarms", "bookmarks", "sessions"],
  "optional_host_permissions": ["http://*/*", "https://*/*"],
  "background": { "service_worker": "background.js" },
  "action": { "default_title": "MendCode", "default_popup": "popup.html" }
}
`

/** background.js */
export const background = new TextDecoder().decode(Bun.gunzipSync(Buffer.from(packedWorker(`// MendCode MV3 worker. Page access requires both the daemon's site list and the browser grant.
const HOST = "com.mendcode.browser"
const GROUP_TITLE = "MendCode"
let port = null
let config = null

async function loadConfig() {
  if (!config) config = await (await fetch(chrome.runtime.getURL("config.json"))).json()
  return config
}

async function connect() {
  if (port) return
  const { token } = await loadConfig()
  // Startup and installation can both run while config loads.
  if (port) return
  let channel
  try {
    channel = chrome.runtime.connectNative(HOST)
  } catch {
    return
  }
  port = channel
  channel.onMessage.addListener(onMessage)
  channel.onDisconnect.addListener(() => {
    if (port === channel) port = null
    void chrome.runtime.lastError
  })
  channel.postMessage({ type: "hello", token, version: 1 })
}

async function sites() {
  const { sites: list } = await chrome.storage.local.get("sites")
  return Array.isArray(list) ? list : []
}

async function groupIds() {
  const { tabs } = await chrome.storage.session.get("tabs")
  return Array.isArray(tabs) ? tabs : []
}

async function remember(ids) {
  await chrome.storage.session.set({ tabs: ids })
}

async function allowed(url) {
  let origin
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false
    origin = parsed.origin
  } catch {
    return false
  }
  if (!(await sites()).includes(origin)) return false
  return chrome.permissions.contains({ origins: [new URL(origin).protocol + '//' + new URL(origin).hostname + "/*"] })
}

async function owned(tabId) {
  const ids = await groupIds()
  if (!ids.includes(tabId)) throw new Error("not a tab MendCode opened")
  const tab = await chrome.tabs.get(tabId).catch(() => null)
  if (!tab) {
    await remember(ids.filter((id) => id !== tabId))
    throw new Error("the tab is gone")
  }
  if (tab.groupId < 0 || tab.groupId !== (await chrome.storage.session.get('group')).group) throw new Error('Tab left the MendCode group.')
  if (!(await allowed(tab.url || ""))) throw new Error("the tab is on a site that is not allowed")
  return tab
}

async function open(url) {
  if (!(await allowed(url))) throw new Error("site not allowed: allow it in MendCode and in the extension popup")
  const ids = await groupIds()
  const { group } = await chrome.storage.session.get('group')
  const existing = group >= 0 && await chrome.tabGroups.get(group).catch(() => null)
  const tab = await chrome.tabs.create({ url, active: false, ...(existing ? { windowId: existing.windowId } : {}) })
  const groupId = await chrome.tabs.group({ tabIds: [tab.id], ...(existing ? { groupId: group } : {}) })
  await chrome.tabGroups.update(groupId, { title: GROUP_TITLE, color: "purple" })
  await chrome.storage.session.set({group:groupId,tabs:[...(existing ? ids : []),tab.id]})
  return { tabId: tab.id, url: tab.pendingUrl || tab.url || url, title: tab.title || "" }
}

async function list() {
  const out = []
  const { group } = await chrome.storage.session.get('group')
  for (const id of await groupIds()) {
    const tab = await chrome.tabs.get(id).catch(() => null)
    if (tab && tab.groupId === group && group >= 0) {
      const url = tab.pendingUrl || tab.url || ''
      out.push({ tabId:id, url, title:await allowed(url) ? tab.title || '' : '(not allowed)' })
    }
  }
  await remember(out.map((tab) => tab.tabId))
  return out
}

const pause = ms => new Promise(resolve=>setTimeout(resolve,ms))
async function inPage(request, job) {
  const frames = frameLease(request.tabId,job)
  try { return await operate(request,job,frames) } finally { await frames.release() }
}
async function operate({ tabId, op, selector='', text='', submit=false, offset }, job, frames) {
  let end = Date.now()+3000
  let previous, sent, lastError, destination, candidate
  do {
    if (job.cancel || job.channel!==port) throw Error('Cancelled')
    const tab = await owned(tabId)
    if (tab.pendingUrl || tab.status === 'loading') { await pause(120); continue }
    if (destination && destination!==tab.url && !sent && op!=='read') throw Error('Destination changed. Read again.')
    destination=tab.url
    const origin = new URL(tab.url).origin
    const action = sent || op==='read' ? 'read' : candidate ? op : 'locate'
    if (job.cancel || job.channel!==port) throw Error('Cancelled')
    const args = sent ? [origin,action,'verify'] : op!=='read' ? [origin,action,selector,text,submit,candidate?.result || null] :
      offset===undefined ? [origin,action] : [origin,action,'','',false,null,offset]
    let frame
    try {
      const target = candidate && !sent ? {tabId,documentIds:[candidate.documentId]} : {tabId}
      ;[frame] = await chrome.scripting.executeScript({target,func:pageControl,args})
    } catch (error) {
      if (job.cancel || job.channel!==port) throw Error('Cancelled')
      if (/cannot access|host permission|(?:permission|access) (?:was )?(?:denied|refused)|missing permission/i.test(error?.message ?? error)) {
        if (sent || (action!=='read' && action!=='locate')) throw Error('Browser denied page access. Action outcome unknown; do not repeat.')
        throw Error('Browser denied page access. Check the extension site permission.')
      }
      if (action!=='read') throw Error('Action outcome unknown. Read the tab; do not repeat.',{cause:error})
      lastError='Browser could not run the page reader. Read again.'
    }
    if (job.cancel || job.channel!==port) throw Error('Cancelled')
    const result = frame?.result
    if (!result) {
      if (action !== 'read') throw new Error('Action outcome unknown. Read the tab; do not repeat.')
      previous=undefined; await pause(120); continue
    }
    if (action==='read') lastError=undefined
    // Seen before any frame is driven: a destination is reported, not settled.
    if (action==='read' && sent && (sent.documentId !== frame.documentId || sent.url !== result.url)) return {effect:'Navigation observed. Read again.'}
    if ((action==='read' || action==='locate') && await frames.see(frame,origin)) { await frames.wait(100); continue }
    if (result.wait && Date.now()<end-150) { lastError=result.error; candidate=null; await frames.wait(150); continue }
    if (result.error) throw new Error(result.error)
    if (action==='locate') {candidate=frame;await frames.wait(100);continue}
    if (action !== 'read') {
      sent = { ...result, documentId:frame.documentId, at:Date.now() }
    } else if (sent) {
      // Hidden pages delay their own timers to about a second: an early change may not be the one that was asked for.
      if (frames.hidden && Date.now()<sent.at+1500) { end=Math.max(end,sent.at+2000); await frames.wait(150); continue }
      if (sent.before !== result.stamp) return {effect:'Page changed. Read to verify the result.',controls:result.controls,untrusted:true}
      if (op==='type' && !submit) return {effect:'Input accepted; verify before submitting.'}
    } else {
      const probe=JSON.stringify([frame.documentId,result.url,result.text,result.offset,result.total,result.nextOffset])
      if (previous === probe) return result
      previous = probe
    }
    await frames.wait(150)
  } while (Date.now()<end)
  if (sent) throw Error('Sent once. No visible change confirmed. Read; do not repeat.')
  throw new Error(lastError || 'Page not ready or changing. Read again.')
}

async function perform(request, job) {
  switch (request.op) {
    case "ping":
      return { version: 1 }
    case "open":
      return open(request.url)
    case "tabs":
      return list()
    case "read": case "click": case "type": return inPage(request,job)
    case "close": {
      await owned(request.tabId)
      await chrome.tabs.remove(request.tabId)
      await remember((await groupIds()).filter((id) => id !== request.tabId))
      return { closed: request.tabId }
    }
    default:
      if (TAB_OPS.has(request.op)) return performTabs(request)
      throw new Error("unknown operation")
  }
}

async function onMessage(message, channel) {
  if (channel !== port) return
  if (message && message.type === "sites" && Array.isArray(message.sites)) {
    await chrome.storage.local.set({ sites: message.sites.filter((site) => typeof site === "string") })
    return
  }
  if (!message || typeof message.id !== "number") return
  if (message.type==='cancel') {
    const job=jobs.get(message.id)
    if (job?.channel===channel) job.cancel=true
    return
  }
  const reply = { id: message.id, ok: false }
  try {
    if (jobs.size) throw Error('Browser operation in progress. Read again when finished.')
    const job={channel,cancel:false}
    jobs.set(message.id,job)
    try {reply.data=await (message.op==='batch' ? batch(message,job) : perform(message,job))} finally {jobs.delete(message.id)}
    reply.ok = true
  } catch (error) {
    reply.error = error instanceof Error ? error.message : String(error)
  }
  if (channel === port) channel.postMessage(reply)
}

// Retry on the existing alarm after a disconnect.
chrome.runtime.onStartup.addListener(() => void connect())
chrome.runtime.onInstalled.addListener(() => void connect())
chrome.alarms.create("mendcode-reconnect", { periodInMinutes: 1 })
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "mendcode-reconnect") void connect()
})
void connect()
const jobs = new Map()
`), 'base64')))

/** popup.html */
export const popupHtml = String.raw`<!doctype html>
<html lang="en"><meta charset="utf-8">
<title>MendCode · Browser access</title>
<style>
  :root { color-scheme: light dark; --bg: #f8faf9; --ink: #17201e; --muted: #52605c; --line: #dce3df; --track: #727e79; --green: #08734c }
  @media(prefers-color-scheme:dark) { :root { --bg:#171b1a; --ink:#eef4f1; --muted:#aab7b2; --line:#333b38; --track:#74807c; --green:#67deb0 } }
  * { box-sizing:border-box }
  body { width:340px; margin:0; padding:16px 18px; font:13px/1.45 system-ui,sans-serif; color:var(--ink); background:var(--bg) }
  header,label { display:flex; align-items:center; gap:10px }
  header { font-size:15px; font-weight:650; padding-bottom:12px }
  svg { color:var(--green) }
  label { padding:13px 0; border-top:1px solid var(--line); cursor:pointer }
  span { min-width:0; flex:1; overflow-wrap:anywhere; font-weight:600 }
  small,footer,output { display:block; font:400 12px/1.45 system-ui,sans-serif; color:var(--muted) }
  small { margin-top:3px }
  footer { padding-top:12px; border-top:1px solid var(--line) }
  input { appearance:none; margin:0; width:40px; height:24px; padding:3px; background:var(--track); border-radius:14px; cursor:pointer }
  input:before { content:''; display:block; width:18px; height:18px; background:var(--bg); border-radius:50% }
  input:checked { background:var(--green) }
  input:checked:before { transform:translateX(16px) }
  input:disabled { opacity:.55; cursor:default }
  input:focus-visible { outline:2px solid var(--green); outline-offset:3px }
  output:not(:empty) { margin-top:8px; color:var(--ink) }
  @media(forced-colors:active) { input { appearance:auto } input:before { display:none } }
</style>
<header><svg aria-hidden="true" width="26" height="22" viewBox="0 0 26 22" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M13 11C9 5 8 5 6 5C0 5 0 17 6 17C11 17 15 5 20 5C26 5 26 17 20 17C18 17 17 17 13 11"/></svg>MendCode</header>
<label><span><bdi id="site">This site</bdi><small id="scope">Browser access for this site</small></span><input type="checkbox" role="switch" id="grant" disabled></label>
<label><span>All websites<small>Grant browser access to every HTTP and HTTPS site.</small></span><input type="checkbox" role="switch" id="all" disabled></label>
<label><span>Let MendCode organize my tabs<small>Shares tab titles and URLs, not content. You approve each plan.</small></span><input type="checkbox" role="switch" id="organize" disabled></label>
<footer>Page control stays in the MendCode tab group. Sites still need approval in MendCode.</footer>
<output id="note" role="status"></output>
<script src="popup.js"></script></html>
`

/** popup.js */
export const popupScript = String.raw`// The per-site grant in this browser: chrome.permissions.request needs this click. MendCode must also have the site on its own list.
async function currentOrigin() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  try {
    const url = new URL(tab.url)
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null
  } catch {
    return null
  }
}

async function main() {
  const origin = await currentOrigin()
  const note = document.getElementById("note")
  const grant = document.getElementById("grant")
  const all = document.getElementById("all")
  const organize = document.getElementById("organize")
  const web = { origins: ["http://*/*", "https://*/*"] }
  const site = origin && { origins: [origin + "/*"] }
  document.getElementById("site").textContent = origin || "This site"
  async function refresh() {
    const [global, local, prefs] = await Promise.all([chrome.permissions.contains(web), site && chrome.permissions.contains(site), chrome.storage.local.get("organizeTabs")])
    all.checked = global
    grant.checked = !!site && (global || local)
    grant.disabled = !site || global
    document.getElementById("scope").textContent = !site ? "Open an HTTP or HTTPS page first." : global ? "Included in all websites" : "Browser access for this site"
    organize.checked = prefs.organizeTabs === true
    all.disabled = organize.disabled = false
  }
  for (const control of [grant, all, organize]) {
    control.onchange = async () => {
      const enable = control.checked
      note.textContent = ""
      grant.disabled = all.disabled = organize.disabled = true
      try {
        if (control === organize) await chrome.storage.local.set({ organizeTabs: enable })
        else {
          const permission = control === all ? web : site
          const ok = enable ? await chrome.permissions.request(permission) : await chrome.permissions.remove(permission)
          if (!ok) note.textContent = enable ? "Access not granted." : "Check site access in your browser."
        }
      } catch {
        note.textContent = "Could not change access. Check your browser settings."
      }
      await refresh()
    }
  }
  await refresh()
}
void main().catch(() => { document.getElementById("note").textContent = "Could not read access. Reopen MendCode." })
`

/** host.mjs */
export const host = String.raw`// MendCode native messaging host: the browser starts this with stdio; frames are the same on both sides
// (4-byte little-endian length + JSON), so the host only joins stdio to the daemon's local socket.
import net from "node:net"

const socket = net.connect(__SOCKET__)
socket.on("error", () => process.exit(1))
socket.on("close", () => process.exit(0))
process.stdin.on("end", () => socket.end())
process.stdin.pipe(socket)
socket.pipe(process.stdout)
`
