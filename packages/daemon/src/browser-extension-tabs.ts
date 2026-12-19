// The tab-organizing half of the browser extension, as text appended to background.js (see browser-extension-files.ts: loaded only
// when the extension is installed). `tabLogic` is pure (no chrome.*), so tests evaluate it; `tabActions` runs it against chrome.*.
// It sees titles and URLs only: no scripting, no cookies, no page content.

/** Pure functions: listing, plan validation, step order, snapshot and restore layout. */
export const tabLogic = String.raw`
const TAB_OPS = new Set(["all_tabs", "organize_tabs", "undo_tabs", "bookmark_tabs"])
const GROUP_COLORS = ["grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"]
const MAX_TABS = 1500
const MAX_URL = 300
const MAX_FOLDER_DEPTH = 8
const OFF_MESSAGE = 'Organizing tabs is off. Next: ask the user to click the MendCode extension button and turn on "Let MendCode organize my tabs", then try again.'

function normalizeUrl(url) {
  try {
    const parsed = new URL(url)
    parsed.hash = ""
    return parsed.pathname === "/" && !parsed.search ? parsed.origin : parsed.toString()
  } catch {
    return url
  }
}

function findDuplicates(tabs) {
  const seen = new Map()
  for (const tab of tabs) {
    if (!tab.url || !/^https?:/.test(tab.url)) continue
    const key = normalizeUrl(tab.url)
    seen.set(key, [...(seen.get(key) || []), tab.tabId])
  }
  return [...seen.values()].filter((ids) => ids.length > 1)
}

function describeTabs(tabs, groups) {
  const list = tabs.slice(0, MAX_TABS).map((tab) => ({
    tabId: tab.id,
    windowId: tab.windowId,
    index: tab.index,
    pinned: tab.pinned === true,
    groupId: typeof tab.groupId === "number" ? tab.groupId : -1,
    active: tab.active === true,
    title: String(tab.title || "").slice(0, 200),
    url: String(tab.url || "").slice(0, MAX_URL),
  }))
  return {
    tabs: list,
    groups: groups.map((group) => ({ groupId: group.id, windowId: group.windowId, title: group.title || "", color: group.color, collapsed: group.collapsed === true })),
    // By the whole address: two long ones that differ only past the shown part are two pages.
    duplicates: findDuplicates(tabs.slice(0, MAX_TABS).map((tab) => ({ tabId: tab.id, url: String(tab.url || "") }))),
    truncated: tabs.length > MAX_TABS,
  }
}

/** Problems with a plan against the tabs and groups that exist now; empty means it can run. */
function validatePlan(plan, tabs, groups) {
  const errors = []
  if (!plan || typeof plan !== "object") return ["the plan is missing"]
  const byId = new Map(tabs.map((tab) => [tab.id, tab]))
  const groupIds = new Set(groups.map((group) => group.id))
  const known = (id, where) => {
    if (!byId.has(id)) errors.push("tab " + id + " in " + where + " does not exist (list the tabs again)")
  }
  const closing = new Set(plan.close || [])
  const pinning = new Set(plan.pin || [])
  const unpinning = new Set(plan.unpin || [])
  for (const id of closing) known(id, "close")
  for (const id of pinning) known(id, "pin")
  for (const id of unpinning) known(id, "unpin")
  for (const id of pinning) if (unpinning.has(id)) errors.push("tab " + id + " is both pinned and unpinned")
  for (const id of pinning) if (closing.has(id)) errors.push("tab " + id + " is both pinned and closed")
  const grouped = new Set()
  // A group ends with its last tab, so what is closed or put in another group first may leave nothing to add to.
  const members = new Map()
  for (const tab of tabs) if (tab.groupId >= 0 && !closing.has(tab.id)) members.set(tab.id, tab.groupId)
  for (const group of plan.groups || []) {
    if (group.color !== undefined && !GROUP_COLORS.includes(group.color)) errors.push("unknown group color " + group.color)
    if (group.groupId !== undefined && !groupIds.has(group.groupId)) errors.push("group " + group.groupId + " does not exist")
    else if (group.groupId !== undefined && ![...members.values()].includes(group.groupId)) errors.push("group " + group.groupId + " is empty by then, its tabs are closed or moved first: give a title instead of its groupId")
    for (const id of group.tabIds || []) members.set(id, group.groupId)
    if (!Array.isArray(group.tabIds) || !group.tabIds.length) errors.push("a group has no tabs")
    for (const id of group.tabIds || []) {
      known(id, "a group")
      if (closing.has(id)) errors.push("tab " + id + " is both grouped and closed")
      if (pinning.has(id)) errors.push("tab " + id + " is both grouped and pinned: pinned tabs cannot be in a group")
      const tab = byId.get(id)
      if (tab && tab.pinned && !unpinning.has(id)) errors.push("tab " + id + " is pinned: unpin it before grouping")
      if (grouped.has(id)) errors.push("tab " + id + " is in two groups")
      grouped.add(id)
    }
  }
  for (const move of plan.move || []) {
    known(move.tabId, "move")
    if (closing.has(move.tabId)) errors.push("tab " + move.tabId + " is both moved and closed")
  }
  return errors
}

/** The steps for a plan, in the order they run: unpin, close, group, move, pin. */
function planSteps(plan) {
  const steps = []
  if (plan.unpin && plan.unpin.length) steps.push({ op: "unpin", tabIds: plan.unpin })
  if (plan.close && plan.close.length) steps.push({ op: "close", tabIds: plan.close })
  for (const group of plan.groups || []) steps.push({ op: "group", title: group.title, color: group.color, collapsed: group.collapsed, groupId: group.groupId, tabIds: group.tabIds })
  for (const move of plan.move || []) steps.push({ op: "move", tabId: move.tabId, index: move.index, windowId: move.windowId })
  if (plan.pin && plan.pin.length) steps.push({ op: "pin", tabIds: plan.pin })
  return steps
}

function snapshotOf(tabs, groups) {
  return {
    takenAt: Date.now(),
    tabs: tabs.map((tab) => ({ id: tab.id, windowId: tab.windowId, index: tab.index, pinned: tab.pinned === true, groupId: typeof tab.groupId === "number" ? tab.groupId : -1, url: tab.url || tab.pendingUrl || "", title: String(tab.title || "").slice(0, 200) })),
    groups: groups.map((group) => ({ id: group.id, windowId: group.windowId, title: group.title || "", color: group.color, collapsed: group.collapsed === true })),
  }
}

/** Snapshot tabs that no longer exist, in snapshot order. */
function missingTabs(snapshot, currentIds) {
  return snapshot.tabs.filter((tab) => !currentIds.has(tab.id))
}

/**
 * What puts the browser back to the snapshot. idMap sends a snapshot tab id to the id it has now (a reopened tab has a new one). The
 * windows are the snapshot's: one closed since is opened again when its first tab goes back (undo).
 */
function restoreLayout(snapshot, idMap) {
  const now = (id) => idMap.get(id)
  const present = snapshot.tabs.filter((tab) => now(tab.id) !== undefined)
  const pins = present.map((tab) => ({ tabId: now(tab.id), pinned: tab.pinned }))
  const ungroup = present.map((tab) => now(tab.id))
  const moves = [...present].sort((a, b) => a.windowId - b.windowId || a.index - b.index).map((tab) => ({ tabId: now(tab.id), windowId: tab.windowId, index: tab.index, pinned: tab.pinned }))
  const groups = snapshot.groups
    .map((group) => ({
      title: group.title,
      color: group.color,
      collapsed: group.collapsed,
      windowId: group.windowId,
      tabIds: present.filter((tab) => tab.groupId === group.id).sort((a, b) => a.index - b.index).map((tab) => now(tab.id)),
    }))
    .filter((group) => group.tabIds.length)
  return { pins, ungroup, moves, groups }
}

/** "Reading / Docs" -> ["Reading", "Docs"]; null when empty or deeper than allowed. */
function splitFolderPath(raw) {
  const parts = String(raw || "").split("/").map((part) => part.trim().slice(0, 120)).filter(Boolean)
  return parts.length && parts.length <= MAX_FOLDER_DEPTH ? parts : null
}
`

/** chrome.* side: the opt-in check, the snapshot in storage, and the four operations. */
export const tabActions = String.raw`
async function requireOrganizing() {
  const { organizeTabs } = await chrome.storage.local.get("organizeTabs")
  if (organizeTabs !== true) throw new Error(OFF_MESSAGE)
}

async function readAll() {
  const [tabs, groups] = await Promise.all([chrome.tabs.query({}), chrome.tabGroups.query({})])
  return { tabs, groups }
}

async function saveSnapshot() {
  const { tabs, groups } = await readAll()
  await chrome.storage.local.set({ tabSnapshot: snapshotOf(tabs, groups) })
}

async function applyStep(step) {
  switch (step.op) {
    case "unpin":
      for (const tabId of step.tabIds) await chrome.tabs.update(tabId, { pinned: false })
      return
    case "close":
      await chrome.tabs.remove(step.tabIds)
      return
    case "group": {
      const groupId = await chrome.tabs.group({ tabIds: step.tabIds, ...(step.groupId !== undefined ? { groupId: step.groupId } : {}) })
      const props = {}
      if (step.title !== undefined) props.title = step.title
      if (step.color !== undefined) props.color = step.color
      if (step.collapsed !== undefined) props.collapsed = step.collapsed
      if (Object.keys(props).length) await chrome.tabGroups.update(groupId, props)
      return
    }
    case "move":
      await chrome.tabs.move(step.tabId, { index: step.index, ...(step.windowId !== undefined ? { windowId: step.windowId } : {}) })
      return
    case "pin": {
      for (const tabId of step.tabIds) {
        const tab = await chrome.tabs.get(tabId)
        if (tab.groupId >= 0) await chrome.tabs.ungroup(tabId)
        await chrome.tabs.update(tabId, { pinned: true })
      }
    }
  }
}

async function organize(plan) {
  const { tabs, groups } = await readAll()
  const errors = validatePlan(plan, tabs, groups)
  if (errors.length) throw new Error("plan refused, nothing changed: " + errors.slice(0, 5).join("; "))
  await saveSnapshot()
  const steps = planSteps(plan)
  let done = 0
  try {
    for (const step of steps) {
      await applyStep(step)
      done++
    }
  } catch (error) {
    throw new Error("stopped after " + done + " of " + steps.length + " steps (" + (error instanceof Error ? error.message : String(error)) + "); undo_tabs restores the snapshot")
  }
  return { applied: steps.length, undo: "undo_tabs restores the tabs as they were before this change" }
}

async function reopen(tab, recent) {
  const index = recent.findIndex((entry) => entry.tab && entry.tab.url === tab.url)
  if (index >= 0 && chrome.sessions) {
    const restored = await chrome.sessions.restore(recent[index].tab.sessionId).catch(() => null)
    recent.splice(index, 1)
    if (restored && restored.tab) return restored.tab.id
  }
  if (!tab.url) return undefined
  const created = await chrome.tabs.create({ url: tab.url, active: false, pinned: tab.pinned }).catch(() => null)
  return created ? created.id : undefined
}

async function undo() {
  const { tabSnapshot: snapshot } = await chrome.storage.local.get("tabSnapshot")
  if (!snapshot || !Array.isArray(snapshot.tabs)) throw new Error("nothing to undo: no snapshot was saved")
  const { tabs } = await readAll()
  const currentIds = new Set(tabs.map((tab) => tab.id))
  const idMap = new Map(snapshot.tabs.filter((tab) => currentIds.has(tab.id)).map((tab) => [tab.id, tab.id]))
  const recent = chrome.sessions ? await chrome.sessions.getRecentlyClosed({ maxResults: 25 }).catch(() => []) : []
  let reopened = 0
  let lost = 0
  for (const tab of missingTabs(snapshot, currentIds)) {
    const id = await reopen(tab, recent)
    if (id === undefined) lost++
    else {
      idMap.set(tab.id, id)
      reopened++
    }
  }
  const layout = restoreLayout(snapshot, idMap)
  for (const { tabId, pinned } of layout.pins) await chrome.tabs.update(tabId, { pinned }).catch(() => {})
  for (const tabId of layout.ungroup) await chrome.tabs.ungroup(tabId).catch(() => {})
  let misplaced = 0
  const windowMap = new Map()
  for (const move of layout.moves) if (!(await putBack(move, windowMap))) misplaced++
  for (const group of layout.groups) {
    const groupId = await chrome.tabs.group({ tabIds: group.tabIds, createProperties: { windowId: windowMap.get(group.windowId) ?? group.windowId } }).catch(() => undefined)
    if (groupId !== undefined) await chrome.tabGroups.update(groupId, { title: group.title, color: group.color, collapsed: group.collapsed }).catch(() => {})
  }
  // The snapshot is spent: its tabs have new ids now, and a second undo would open them all again.
  await chrome.storage.local.remove("tabSnapshot")
  return { restored: layout.moves.length - misplaced, reopened, notRecoverable: lost, ...(misplaced ? { misplaced } : {}), note: "bookmarks created by bookmark_tabs stay" }
}

/**
 * Moves one tab back to its window. A window without tabs is gone, and it may go at any point of an undo (its last tab just went back to
 * another window), so this is asked at each move: another is opened around the first of its tabs, and the rest go there.
 */
async function putBack({ tabId, windowId, index, pinned }, windowMap) {
  const target = windowMap.get(windowId) ?? windowId
  if ((await chrome.tabs.query({})).some((tab) => tab.windowId === target)) return chrome.tabs.move(tabId, { windowId: target, index }).then(() => true, () => false)
  const created = await chrome.windows.create({ tabId, focused: false }).catch(() => null)
  if (!created) return false
  windowMap.set(windowId, created.id)
  if (pinned) await chrome.tabs.update(tabId, { pinned: true }).catch(() => {})
  return true
}

async function folderUnder(root, segments) {
  let parent = root
  for (const title of segments) {
    const children = await chrome.bookmarks.getChildren(parent.id)
    parent = children.find((child) => !child.url && child.title === title) || (await chrome.bookmarks.create({ parentId: parent.id, title }))
  }
  return parent
}

async function bookmark(request) {
  const segments = splitFolderPath(request.folder)
  if (!segments) throw new Error("folder is empty or nested too deep")
  const ids = Array.isArray(request.tabIds) ? request.tabIds : []
  const tabs = (await Promise.all(ids.map((id) => chrome.tabs.get(id).catch(() => null)))).filter((tab) => tab && tab.url)
  if (!tabs.length) throw new Error("none of those tabs exist (list the tabs again)")
  const [tree] = await chrome.bookmarks.getTree()
  const roots = tree.children || []
  const named = roots.find((child) => child.title.toLowerCase() === segments[0].toLowerCase())
  const root = named || roots.find((child) => child.folderType === "other") || roots[roots.length - 1]
  const folder = await folderUnder(root, named ? segments.slice(1) : segments)
  const existing = new Set((await chrome.bookmarks.getChildren(folder.id)).map((child) => child.url))
  let added = 0
  for (const tab of tabs) {
    if (existing.has(tab.url)) continue
    await chrome.bookmarks.create({ parentId: folder.id, title: tab.title || tab.url, url: tab.url })
    existing.add(tab.url)
    added++
  }
  if (request.close === true) {
    await saveSnapshot()
    await chrome.tabs.remove(tabs.map((tab) => tab.id))
  }
  return { bookmarked: added, alreadyThere: tabs.length - added, closed: request.close === true ? tabs.length : 0, folder: segments.join("/") }
}

let tabWork = Promise.resolve()

/** One change at a time: each saves, or spends, the one snapshot that undo reads. */
function performTabs(request) {
  if (request.op === "all_tabs") return runTabs(request)
  const run = tabWork.then(() => runTabs(request))
  tabWork = run.catch(() => {})
  return run
}

async function runTabs(request) {
  await requireOrganizing()
  switch (request.op) {
    case "all_tabs": {
      const { tabs, groups } = await readAll()
      return describeTabs(tabs, groups)
    }
    case "organize_tabs":
      return organize(request.plan)
    case "undo_tabs":
      return undo()
    default:
      return bookmark(request)
  }
}
`
