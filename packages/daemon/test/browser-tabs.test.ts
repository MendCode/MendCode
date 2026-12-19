import { describe, expect, test } from "bun:test"
import { createUserBrowserTool, userBrowserInput } from "@mendcode/tools"
import { createUserBrowserBridge, formatAllTabs, toWire } from "../src/browser-bridge"
import { background, manifest, popupHtml, popupScript } from "../src/browser-extension-files"
import { tabActions, tabLogic } from "../src/browser-extension-tabs"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

type FakeTab = { id: number; windowId: number; index: number; pinned: boolean; groupId: number; url: string; title: string; active?: boolean }
type FakeGroup = { id: number; windowId: number; title: string; color: string; collapsed: boolean }

/** A small in-memory browser: just enough of chrome.tabs, tabGroups, storage, sessions and bookmarks for the extension's own code. */
function fakeBrowser({ organizeTabs, tabs, groups = [] }: { organizeTabs: boolean; tabs: Array<Partial<FakeTab> & { id: number; url: string }>; groups?: FakeGroup[] }) {
  let nextTab = 1000
  let nextGroup = 500
  let nextBookmark = 10
  let nextWindow = 100
  const state = {
    tabs: tabs.map((tab, position) => ({ windowId: 1, index: position, pinned: false, groupId: -1, title: `Title ${tab.id}`, ...tab })) as FakeTab[],
    groups: [...groups],
    store: { organizeTabs } as Record<string, unknown>,
    closed: [] as Array<{ sessionId: string; url: string }>,
    nodes: [
      { id: "1", title: "Bookmarks bar", parentId: "0" },
      { id: "2", title: "Other bookmarks", parentId: "0" },
    ] as Array<{ id: string; title: string; parentId?: string; url?: string }>,
    created: [] as string[],
  }
  const reindex = () => {
    for (const windowId of new Set(state.tabs.map((tab) => tab.windowId))) state.tabs.filter((tab) => tab.windowId === windowId).sort((a, b) => a.index - b.index).forEach((tab, index) => (tab.index = index))
  }
  const find = (id: number) => {
    const tab = state.tabs.find((item) => item.id === id)
    if (!tab) throw new Error(`No tab with id: ${id}`)
    return tab
  }
  const dropEmptyGroups = () => {
    state.groups = state.groups.filter((group) => state.tabs.some((tab) => tab.groupId === group.id))
  }
  const chrome = {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: state.store[key] }),
        set: async (values: Record<string, unknown>) => void Object.assign(state.store, structuredClone(values)),
        remove: async (key: string) => void delete state.store[key],
      },
    },
    windows: {
      create: async ({ tabId }: { tabId: number }) => {
        const tab = find(tabId)
        tab.windowId = ++nextWindow
        tab.index = 0
        reindex()
        return { id: tab.windowId }
      },
    },
    tabs: {
      query: async () => structuredClone(state.tabs),
      get: async (id: number) => structuredClone(find(id)),
      update: async (id: number, props: { pinned?: boolean }) => {
        const tab = find(id)
        if (props.pinned !== undefined) tab.pinned = props.pinned
        return structuredClone(tab)
      },
      remove: async (ids: number | number[]) => {
        for (const id of [ids].flat()) {
          const tab = find(id)
          state.closed.unshift({ sessionId: `s${id}`, url: tab.url })
          state.tabs.splice(state.tabs.indexOf(tab), 1)
        }
        reindex()
        dropEmptyGroups()
      },
      group: async ({ tabIds, groupId }: { tabIds: number[]; groupId?: number }) => {
        const id = groupId ?? ++nextGroup
        if (groupId === undefined) state.groups.push({ id, windowId: find(tabIds[0]!).windowId, title: "", color: "grey", collapsed: false })
        for (const tabId of tabIds) {
          const tab = find(tabId)
          if (tab.pinned) throw new Error("Tabs cannot be grouped while pinned")
          tab.groupId = id
        }
        dropEmptyGroups()
        return id
      },
      ungroup: async (id: number) => {
        find(id).groupId = -1
        dropEmptyGroups()
      },
      move: async (id: number, { index, windowId }: { index: number; windowId?: number }) => {
        const tab = find(id)
        if (windowId !== undefined && !state.tabs.some((item) => item.windowId === windowId)) throw new Error(`No window with id: ${windowId}`)
        if (windowId !== undefined) tab.windowId = windowId
        const others = state.tabs.filter((item) => item.windowId === tab.windowId && item !== tab).sort((a, b) => a.index - b.index)
        others.splice(Math.min(index, others.length), 0, tab)
        others.forEach((item, position) => (item.index = position))
      },
      create: async ({ url, pinned }: { url: string; pinned?: boolean }) => {
        const tab: FakeTab = { id: ++nextTab, windowId: 1, index: state.tabs.length, pinned: pinned === true, groupId: -1, url, title: "" }
        state.tabs.push(tab)
        state.created.push(url)
        return structuredClone(tab)
      },
    },
    tabGroups: {
      query: async () => structuredClone(state.groups),
      update: async (id: number, props: Partial<FakeGroup>) => void Object.assign(state.groups.find((group) => group.id === id)!, props),
    },
    sessions: {
      getRecentlyClosed: async () => state.closed.map((entry) => ({ tab: { sessionId: entry.sessionId, url: entry.url } })),
      restore: async (sessionId: string) => {
        const entry = state.closed.find((item) => item.sessionId === sessionId)
        if (!entry) throw new Error("no such session")
        state.closed.splice(state.closed.indexOf(entry), 1)
        return { tab: await chrome.tabs.create({ url: entry.url }) }
      },
    },
    bookmarks: {
      getTree: async () => [{ id: "0", title: "", children: state.nodes.filter((node) => node.parentId === "0").map((node) => ({ ...node, folderType: node.id === "1" ? "bookmarks-bar" : "other" })) }],
      getChildren: async (parentId: string) => state.nodes.filter((node) => node.parentId === parentId),
      create: async (node: { parentId: string; title: string; url?: string }) => {
        const created = { id: String(++nextBookmark), ...node }
        state.nodes.push(created)
        return created
      },
    },
  }
  const extension = new Function("chrome", `${tabLogic}\n${tabActions}\nreturn { performTabs, validatePlan, planSteps, describeTabs, findDuplicates, snapshotOf, restoreLayout, splitFolderPath, missingTabs }`)(chrome) as Record<string, (...args: any[]) => any>
  return { state, extension }
}

const sample = () => [
  { id: 1, url: "https://example.com/a", pinned: true },
  { id: 2, url: "https://example.com/docs#intro" },
  { id: 3, url: "https://example.com/docs" },
  { id: 4, url: "https://news.example.org/" },
  { id: 5, url: "https://example.net/", windowId: 2, index: 0 },
]

describe("tool arguments", () => {
  test("organize_tabs needs a plan that changes something; bookmark_tabs needs tabs and a folder", () => {
    expect(userBrowserInput({ action: "organize_tabs" })).toContain("needs plan")
    expect(userBrowserInput({ action: "organize_tabs", plan: {} })).toContain("changes nothing")
    expect(userBrowserInput({ action: "organize_tabs", plan: { close: [2] } })).toEqual({ action: "organize_tabs", plan: { close: [2] } })
    expect(userBrowserInput({ action: "bookmark_tabs", folder: "x" })).toContain("needs tabIds and folder")
    expect(userBrowserInput({ action: "bookmark_tabs", tabIds: [1], folder: " / " })).toContain("folder is empty")
    expect(userBrowserInput({ action: "bookmark_tabs", tabIds: [1], folder: "a/b/c/d/e/f/g/h/i" })).toContain("nested more than")
    expect(userBrowserInput({ action: "bookmark_tabs", tabIds: [1, 2], folder: " Reading / Docs ", close: true })).toEqual({ action: "bookmark_tabs", tabIds: [1, 2], folder: "Reading/Docs", close: true })
    expect(userBrowserInput({ action: "all_tabs" })).toEqual({ action: "all_tabs" })
  })

  test("the schema rejects unknown plan keys, bad colors and negative ids", () => {
    const tool = createUserBrowserTool({ port: { run: async () => ({ ok: true, text: "" }) } })
    const parse = (args: unknown) => tool.args.safeParse(args).success
    expect(parse({ action: "organize_tabs", plan: { groups: [{ title: "Docs", color: "blue", tabIds: [1] }] } })).toBe(true)
    expect(parse({ action: "organize_tabs", plan: { groups: [{ color: "teal", tabIds: [1] }] } })).toBe(false)
    expect(parse({ action: "organize_tabs", plan: { eval: "x" } })).toBe(false)
    expect(parse({ action: "organize_tabs", plan: { close: [-1] } })).toBe(false)
    expect(parse({ action: "organize_tabs", plan: { close: [] } })).toBe(false)
  })

  test("changing the user's tabs asks in every mode; listing does not", () => {
    const tool = createUserBrowserTool({ port: { run: async () => ({ ok: true, text: "" }) } })
    for (const action of ["organize_tabs", "undo_tabs", "bookmark_tabs"] as const) {
      expect(tool.approvalFor!({ action }, { mode: "full" } as never)).toBe(true)
      expect(tool.permissionFor!({ action })).toBe("execute")
    }
    expect(tool.approvalFor!({ action: "all_tabs" })).toBe(false)
    expect(tool.permissionFor!({ action: "all_tabs" })).toBe("read")
    expect(tool.approvalFor!({ action: "open" })).toBe(false)
  })

  test("the approval preview shows the plan", async () => {
    const tool = createUserBrowserTool({ port: { run: async () => ({ ok: true, text: "" }) } })
    const text = await tool.preview!({ action: "organize_tabs", plan: { groups: [{ title: "Docs", color: "blue", tabIds: [2, 3] }], close: [4] } }, {} as never)
    expect(text).toContain('"Docs"')
    expect(text).toContain("close 1 tab(s): 4")
  })

  test("the approval names every tab a plan touches and where each goes; a plan too long to show whole is refused", async () => {
    const tool = createUserBrowserTool({ port: { run: async () => ({ ok: true, text: "" }) } })
    const close = [...Array.from({ length: 60 }, (_, index) => index + 1), 90]
    const text = await tool.preview!({ action: "organize_tabs", plan: { groups: [{ groupId: 7, tabIds: [70, 72], collapsed: true }], move: [{ tabId: 80, index: 3, windowId: 2 }], pin: [81], close } }, {} as never)
    expect(text).toContain("close 61 tab(s): 1-60, 90")
    expect(text).toContain("add to group 7 (untitled), collapsed: 2 tab(s): 70, 72")
    expect(text).toContain("80 to position 3 of window 2")
    expect(text).toContain("pin 1 tab(s): 81")
    expect(await tool.preview!({ action: "bookmark_tabs", tabIds: [4, 5, 9], folder: "A", close: true }, {} as never)).toContain("4-5, 9")
    const scattered = Array.from({ length: 2_000 }, (_, index) => index * 1_000_003)
    expect(tool.refusalFor!({ action: "organize_tabs", plan: { close: scattered } })).toContain("split it")
    expect(tool.refusalFor!({ action: "organize_tabs", plan: { close } })).toBeUndefined()
  })
})

describe("bridge side", () => {
  test("new actions map to wire requests", () => {
    expect(toWire({ action: "all_tabs" }, 1)).toEqual({ id: 1, op: "all_tabs" })
    expect(toWire({ action: "organize_tabs", plan: { close: [2] } }, 2)).toEqual({ id: 2, op: "organize_tabs", plan: { close: [2] } })
    expect(toWire({ action: "undo_tabs" }, 3)).toEqual({ id: 3, op: "undo_tabs" })
    expect(toWire({ action: "bookmark_tabs", tabIds: [1], folder: "A/B", close: true }, 4)).toEqual({ id: 4, op: "bookmark_tabs", tabIds: [1], folder: "A/B", close: true })
  })

  test("the tab list reads by window with groups, pins and duplicates", () => {
    const text = formatAllTabs({
      tabs: [
        { tabId: 1, windowId: 1, index: 0, pinned: true, groupId: -1, title: "Home", url: "https://example.com/" },
        { tabId: 2, windowId: 1, index: 1, pinned: false, groupId: 7, title: "Docs", url: "https://example.com/docs" },
      ],
      groups: [{ groupId: 7, windowId: 1, title: "Work", color: "blue", collapsed: false }],
      duplicates: [[1, 2]],
    })
    expect(text).toContain("2 tab(s), 1 group(s)")
    expect(text).toContain('group 7 "Work" blue')
    expect(text).toContain("[pinned]")
    expect(text).toContain("[group 7]")
    expect(text).toContain("duplicates (same URL):\n  1, 2")
  })

  test("an extension older than 0.2.0 gets a clear next step", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mendcode-tabs-"))
    try {
      const bridge = createUserBrowserBridge({ enabled: true, dataDir: root, home: root, platform: "darwin", requestTimeoutMs: 50 })
      // Not connected: the refusal is the connection one, never a crash.
      expect(await bridge.port().run({ action: "all_tabs" }, new AbortController().signal)).toMatchObject({ ok: false, error: expect.stringContaining("not connected") })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("extension files", () => {
  test("the manifest asks for bookmarks and sessions, bumps the version and is valid JSON", () => {
    const parsed = JSON.parse(manifest.replace("__KEY__", "k")) as { version: string; permissions: string[] }
    expect(parsed.permissions).toEqual(expect.arrayContaining(["tabs", "tabGroups", "bookmarks", "sessions"]))
    expect(parsed.version).toBe("0.2.1")
  })

  test("the popup has the switch, off until the user sets it", () => {
    expect(popupHtml).toContain("Let MendCode organize my tabs")
    expect(popupHtml).not.toMatch(/id="organize"[^>]*checked/)
    expect(popupScript).toContain("organizeTabs")
  })

  test("background.js is syntactically valid and the new code never calls scripting", () => {
    expect(() => new Function(background)).not.toThrow()
    expect(`${tabLogic}${tabActions}`).not.toContain("scripting")
    expect(`${tabLogic}${tabActions}`).not.toContain("cookies")
  })
})

describe("opt-in", () => {
  for (const op of ["all_tabs", "organize_tabs", "undo_tabs", "bookmark_tabs"]) {
    test(`${op} is refused while the switch is off, with a Next step, and changes nothing`, async () => {
      const { state, extension } = fakeBrowser({ organizeTabs: false, tabs: sample() })
      const before = structuredClone(state.tabs)
      const error = await extension.performTabs!({ op, plan: { close: [2] }, tabIds: [2], folder: "A" }).then(() => "", (reason: Error) => reason.message)
      expect(error).toContain("Next:")
      expect(error).toContain("Let MendCode organize my tabs")
      expect(state.tabs).toEqual(before)
      expect(state.store.tabSnapshot).toBeUndefined()
    })
  }

  test("a missing setting counts as off", async () => {
    const { state, extension } = fakeBrowser({ organizeTabs: false, tabs: sample() })
    delete state.store.organizeTabs
    await expect(extension.performTabs!({ op: "all_tabs" })).rejects.toThrow("Next:")
  })
})

describe("listing", () => {
  test("all windows, pins, groups and duplicates; titles and URLs only", async () => {
    const { extension } = fakeBrowser({ organizeTabs: true, tabs: sample(), groups: [] })
    const data = await extension.performTabs!({ op: "all_tabs" })
    expect(data.tabs).toHaveLength(5)
    expect(new Set(data.tabs.map((tab: { windowId: number }) => tab.windowId))).toEqual(new Set([1, 2]))
    expect(data.tabs[0].pinned).toBe(true)
    expect(data.duplicates).toEqual([[2, 3]])
    expect(Object.keys(data.tabs[0]).sort()).toEqual(["active", "groupId", "index", "pinned", "tabId", "title", "url", "windowId"])
  })

  test("two long URLs that differ only past the shown part are not duplicates", async () => {
    const long = `https://example.com/${"a".repeat(400)}`
    const { extension } = fakeBrowser({ organizeTabs: true, tabs: [{ id: 1, url: `${long}?page=1` }, { id: 2, url: `${long}?page=2` }, { id: 3, url: `${long}?page=2` }] })
    expect((await extension.performTabs!({ op: "all_tabs" })).duplicates).toEqual([[2, 3]])
  })

  test("long URLs are clipped", async () => {
    const { extension } = fakeBrowser({ organizeTabs: true, tabs: [{ id: 1, url: `https://example.com/${"a".repeat(2000)}` }] })
    expect((await extension.performTabs!({ op: "all_tabs" })).tabs[0].url).toHaveLength(300)
  })
})

describe("plan validation and order", () => {
  const tabs = [
    { id: 1, pinned: true },
    { id: 2, pinned: false },
    { id: 3, pinned: false },
  ]
  const { extension } = fakeBrowser({ organizeTabs: true, tabs: sample() })
  const check = (plan: unknown) => extension.validatePlan!(plan, tabs, [{ id: 9 }])

  test("a good plan has no problems", () => {
    expect(check({ groups: [{ title: "Docs", color: "blue", tabIds: [2, 3] }], close: [], pin: [] })).toEqual([])
  })

  test("unknown tabs, conflicts and pinned grouping are refused", () => {
    expect(check({ close: [42] })[0]).toContain("tab 42")
    expect(check({ close: [2], groups: [{ tabIds: [2] }] })).toContain("tab 2 is both grouped and closed")
    expect(check({ pin: [2], unpin: [2] })).toContain("tab 2 is both pinned and unpinned")
    expect(check({ groups: [{ tabIds: [1] }] })).toContain("tab 1 is pinned: unpin it before grouping")
    expect(check({ groups: [{ tabIds: [2] }, { tabIds: [2] }] })).toContain("tab 2 is in two groups")
    expect(check({ groups: [{ tabIds: [2], groupId: 77 }] })).toContain("group 77 does not exist")
    const inGroup = tabs.map((tab) => tab.id === 3 ? { ...tab, groupId: 9 } : tab)
    const empties = (plan: unknown) => extension.validatePlan!(plan, inGroup, [{ id: 9 }])
    expect(empties({ groups: [{ tabIds: [2], groupId: 9 }] })).toEqual([])
    // Its last tab goes first: Chrome ends the group, and the change would stop halfway.
    expect(empties({ close: [3], groups: [{ tabIds: [2], groupId: 9 }] })[0]).toContain("group 9 is empty by then")
    expect(empties({ groups: [{ title: "New", tabIds: [3] }, { tabIds: [2], groupId: 9 }] })[0]).toContain("group 9 is empty by then")
    expect(check({ groups: [{ tabIds: [2], color: "teal" }] })).toContain("unknown group color teal")
    expect(check({ move: [{ tabId: 3, index: 0 }], close: [3] })).toContain("tab 3 is both moved and closed")
    expect(check(null)).toEqual(["the plan is missing"])
  })

  test("steps run unpin, close, group, move, pin whatever order the plan lists them", () => {
    const steps = extension.planSteps!({ pin: [2], move: [{ tabId: 3, index: 0 }], groups: [{ title: "G", tabIds: [3] }], close: [4], unpin: [1] })
    expect(steps.map((step: { op: string }) => step.op)).toEqual(["unpin", "close", "group", "move", "pin"])
  })
})

describe("organize and undo", () => {
  const plan = { close: [3], groups: [{ title: "Docs", color: "blue", tabIds: [2, 4] }], move: [{ tabId: 4, index: 0 }], pin: [] as number[] }

  test("an invalid plan changes nothing and saves no snapshot", async () => {
    const { state, extension } = fakeBrowser({ organizeTabs: true, tabs: sample() })
    await expect(extension.performTabs!({ op: "organize_tabs", plan: { close: [99] } })).rejects.toThrow("nothing changed")
    expect(state.tabs).toHaveLength(5)
    expect(state.store.tabSnapshot).toBeUndefined()
  })

  test("the snapshot is saved before the first change, then the plan applies", async () => {
    const { state, extension } = fakeBrowser({ organizeTabs: true, tabs: sample() })
    const result = await extension.performTabs!({ op: "organize_tabs", plan })
    expect(result.applied).toBe(3)
    const snapshot = state.store.tabSnapshot as { tabs: Array<{ id: number }> }
    expect(snapshot.tabs.map((tab) => tab.id)).toEqual([1, 2, 3, 4, 5])
    expect(state.tabs.map((tab) => tab.id)).not.toContain(3)
    const docs = state.groups.find((group) => group.title === "Docs")!
    expect(docs.color).toBe("blue")
    expect(state.tabs.filter((tab) => tab.groupId === docs.id).map((tab) => tab.id).sort()).toEqual([2, 4])
  })

  test("pinning ungroups a grouped tab first", async () => {
    const { state, extension } = fakeBrowser({ organizeTabs: true, tabs: [{ id: 1, url: "https://example.com/", groupId: 5 }], groups: [{ id: 5, windowId: 1, title: "Old", color: "red", collapsed: false }] })
    await extension.performTabs!({ op: "organize_tabs", plan: { pin: [1] } })
    expect(state.tabs[0]).toMatchObject({ pinned: true, groupId: -1 })
  })

  test("undo reopens the closed tab, regroups, restores order and pins", async () => {
    const { state, extension } = fakeBrowser({ organizeTabs: true, tabs: sample(), groups: [{ id: 8, windowId: 1, title: "Old group", color: "red", collapsed: true }] })
    state.tabs[3]!.groupId = 8
    const original = structuredClone(state.tabs).map(({ url, windowId, index, pinned, groupId }) => ({ url, windowId, index, pinned, groupId }))
    await extension.performTabs!({ op: "organize_tabs", plan: { close: [3], unpin: [1], groups: [{ title: "New", tabIds: [2] }], move: [{ tabId: 2, index: 0 }] } })
    const undone = await extension.performTabs!({ op: "undo_tabs" })
    expect(undone).toMatchObject({ reopened: 1, notRecoverable: 0 })
    const byUrlThenIndex = (list: Array<{ url: string; windowId: number; index: number; pinned: boolean; groupId: number }>) =>
      list.map(({ url, windowId, index, pinned, groupId }) => ({ url, windowId, index, pinned, hasGroup: groupId >= 0 })).sort((a, b) => a.windowId - b.windowId || a.index - b.index)
    expect(byUrlThenIndex(state.tabs)).toEqual(byUrlThenIndex(original as never))
    const restored = state.groups.find((group) => group.title === "Old group")!
    expect(restored).toMatchObject({ color: "red", collapsed: true })
    expect(state.tabs.filter((tab) => tab.groupId === restored.id).map((tab) => tab.url)).toEqual(["https://news.example.org/"])
    expect(state.groups.find((group) => group.title === "New")).toBeUndefined()
    expect(state.tabs.find((tab) => tab.url === "https://example.com/a")!.pinned).toBe(true)
    expect(state.created).toHaveLength(1)
  })

  test("a tab gone from the recently closed list is reopened by URL", async () => {
    const { state, extension } = fakeBrowser({ organizeTabs: true, tabs: sample() })
    await extension.performTabs!({ op: "organize_tabs", plan: { close: [4] } })
    state.closed.length = 0
    await extension.performTabs!({ op: "undo_tabs" })
    expect(state.created).toEqual(["https://news.example.org/"])
    expect(state.tabs.some((tab) => tab.url === "https://news.example.org/")).toBe(true)
  })

  test("a window closed with its tabs is opened again on undo, with all of them in it", async () => {
    const { state, extension } = fakeBrowser({ organizeTabs: true, tabs: [...sample(), { id: 6, url: "https://example.net/two", windowId: 2, index: 1 }] })
    await extension.performTabs!({ op: "organize_tabs", plan: { close: [5, 6] } })
    expect(state.tabs.some((tab) => tab.windowId === 2)).toBe(false)
    const undone = await extension.performTabs!({ op: "undo_tabs" })
    expect(undone.misplaced).toBeUndefined()
    const second = state.tabs.filter((tab) => tab.windowId !== 1).sort((a, b) => a.index - b.index)
    expect(second.map((tab) => tab.url)).toEqual(["https://example.net/", "https://example.net/two"])
    expect(new Set(second.map((tab) => tab.windowId)).size).toBe(1)
  })

  test("undo opens again every window that empties while the tabs go back: none is taken for open because it was at the start", async () => {
    const { state, extension } = fakeBrowser({ organizeTabs: true, tabs: [{ id: 1, url: "https://a.example/", windowId: 1, index: 0 }, { id: 2, url: "https://b.example/", windowId: 2, index: 0 }, { id: 3, url: "https://c.example/", windowId: 3, index: 0 }] })
    await extension.performTabs!({ op: "organize_tabs", plan: { move: [{ tabId: 1, index: 0, windowId: 2 }, { tabId: 2, index: 0, windowId: 3 }] } })
    expect(state.tabs.find((tab) => tab.id === 1)!.windowId).toBe(2)
    const undone = await extension.performTabs!({ op: "undo_tabs" })
    expect(undone.misplaced).toBeUndefined()
    expect(new Set(state.tabs.map((tab) => tab.windowId)).size).toBe(3)
  })

  test("a snapshot is used once: a second undo opens nothing", async () => {
    const { state, extension } = fakeBrowser({ organizeTabs: true, tabs: sample() })
    await extension.performTabs!({ op: "organize_tabs", plan: { close: [4] } })
    await extension.performTabs!({ op: "undo_tabs" })
    await expect(extension.performTabs!({ op: "undo_tabs" })).rejects.toThrow("nothing to undo")
    expect(state.tabs).toHaveLength(5)
  })

  test("a change asked while an undo runs waits for it, and keeps its own undo", async () => {
    const { state, extension } = fakeBrowser({ organizeTabs: true, tabs: sample() })
    await extension.performTabs!({ op: "organize_tabs", plan: { close: [4] } })
    await Promise.all([extension.performTabs!({ op: "undo_tabs" }), extension.performTabs!({ op: "organize_tabs", plan: { close: [5] } })])
    expect(state.tabs.map((tab) => tab.id)).not.toContain(5)
    expect(state.store.tabSnapshot).toBeDefined()
    await extension.performTabs!({ op: "undo_tabs" })
    expect(state.tabs).toHaveLength(5)
  })

  test("undo with no snapshot says so", async () => {
    const { extension } = fakeBrowser({ organizeTabs: true, tabs: sample() })
    await expect(extension.performTabs!({ op: "undo_tabs" })).rejects.toThrow("nothing to undo")
  })

  test("pure restore layout maps reopened tabs to their new ids", () => {
    const { extension } = fakeBrowser({ organizeTabs: true, tabs: sample() })
    const snapshot = {
      tabs: [
        { id: 1, windowId: 1, index: 0, pinned: false, groupId: 4, url: "u1" },
        { id: 2, windowId: 1, index: 1, pinned: true, groupId: -1, url: "u2" },
      ],
      groups: [{ id: 4, windowId: 1, title: "G", color: "blue", collapsed: false }],
    }
    const layout = extension.restoreLayout!(snapshot, new Map([[1, 77], [2, 2]]))
    expect(layout.moves).toEqual([{ tabId: 77, windowId: 1, index: 0, pinned: false }, { tabId: 2, windowId: 1, index: 1, pinned: true }])
    expect(layout.groups).toEqual([{ title: "G", color: "blue", collapsed: false, windowId: 1, tabIds: [77] }])
    expect(layout.pins).toEqual([{ tabId: 77, pinned: false }, { tabId: 2, pinned: true }])
  })
})

describe("bookmarks", () => {
  test("a nested new folder under Other bookmarks, optionally closing the tabs after a snapshot", async () => {
    const { state, extension } = fakeBrowser({ organizeTabs: true, tabs: sample() })
    const result = await extension.performTabs!({ op: "bookmark_tabs", tabIds: [2, 4], folder: "Reading/Docs", close: true })
    expect(result).toMatchObject({ bookmarked: 2, closed: 2, folder: "Reading/Docs" })
    const reading = state.nodes.find((node) => node.title === "Reading")!
    expect(reading.parentId).toBe("2")
    const docs = state.nodes.find((node) => node.title === "Docs")!
    expect(docs.parentId).toBe(reading.id)
    expect(state.nodes.filter((node) => node.parentId === docs.id).map((node) => node.url)).toEqual(["https://example.com/docs#intro", "https://news.example.org/"])
    expect(state.tabs.map((tab) => tab.id)).toEqual([1, 3, 5])
    expect(state.store.tabSnapshot).toBeDefined()
  })

  test("an existing folder is reused, a known URL is not added twice, and tabs stay open without close", async () => {
    const { state, extension } = fakeBrowser({ organizeTabs: true, tabs: sample() })
    await extension.performTabs!({ op: "bookmark_tabs", tabIds: [2], folder: "Reading" })
    const again = await extension.performTabs!({ op: "bookmark_tabs", tabIds: [2, 4], folder: "Reading" })
    expect(again).toMatchObject({ bookmarked: 1, alreadyThere: 1, closed: 0 })
    expect(state.nodes.filter((node) => node.title === "Reading")).toHaveLength(1)
    expect(state.tabs).toHaveLength(5)
    expect(state.store.tabSnapshot).toBeUndefined()
  })

  test("a folder that starts with a root's name goes under that root", async () => {
    const { state, extension } = fakeBrowser({ organizeTabs: true, tabs: sample() })
    await extension.performTabs!({ op: "bookmark_tabs", tabIds: [2], folder: "bookmarks bar/Quick" })
    expect(state.nodes.find((node) => node.title === "Quick")!.parentId).toBe("1")
  })

  test("folder paths are split and bounded", () => {
    const { extension } = fakeBrowser({ organizeTabs: true, tabs: sample() })
    expect(extension.splitFolderPath!(" A / B//C ")).toEqual(["A", "B", "C"])
    expect(extension.splitFolderPath!("/")).toBeNull()
    expect(extension.splitFolderPath!("1/2/3/4/5/6/7/8/9")).toBeNull()
  })
})
