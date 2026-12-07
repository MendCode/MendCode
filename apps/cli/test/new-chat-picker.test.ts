import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createNewChatPicker, type PickRequest } from "../src/ui/app/new-chat-picker"
import type { AppContext } from "../src/ui/app/context"

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const temp = () => { const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "mend-picker-"))); dirs.push(dir); return dir }

function setup(folders: string[], over: Partial<PickRequest> = {}) {
  const started: string[] = []
  const state = { sidebarFocus: true, page: "chat" } as Record<string, unknown>
  const ctx = { state, requestFrame() {}, say() {} } as unknown as AppContext
  const picker = createNewChatPicker(ctx)
  const request: PickRequest = { title: "New chat in…", folders, base: folders[0] ?? "/", home: "/nonexistent-home", remote: false, async start(directory) { started.push(directory) }, ...over }
  return { picker, request, started }
}

test("Enter right after a pasted path starts in the pasted folder, not in the row of the query before it", async () => {
  const open = temp()
  const target = temp()
  const { picker, request, started } = setup([open])
  picker.show(request)
  await picker.key("\x0e")
  picker.paste(target)
  await picker.key("\r")
  expect(started).toEqual([target])
})

test("clicking a creation row that is not the picked one picks it first, so its confirmation shows and the next click makes the folder", async () => {
  const root = temp()
  mkdirSync(path.join(root, "api"))
  const { picker, request, started } = setup([root])
  picker.show(request)
  picker.paste(`${root}/ap`)
  await picker.key("\x0e")
  await picker.key("\x10")
  const index = picker.choices().findIndex((choice) => choice.kind === "create")
  expect(index).toBeGreaterThan(0)
  await picker.activate(`pick:${index}`)
  expect(started).toEqual([])
  await picker.activate(`pick:${index}`)
  expect(started).toEqual([path.join(root, "ap")])
})

test("only folders that hold a chat the hub owns are marked with the hub's name, and only when they are missing here", async () => {
  const here = temp()
  const gone = path.join(temp(), "deleted-project")
  const mirrored = path.join(temp(), "hub-project")
  const { picker, request } = setup([here, gone, mirrored], { hubFolders: new Set([mirrored]), hubName: async () => "vps" })
  picker.show(request)
  await Bun.sleep(30)
  const rows = picker.choices()
  expect(rows.find((choice) => choice.directory === mirrored)?.hub).toBe("vps")
  expect(rows.find((choice) => choice.directory === gone)?.hub).toBeFalsy()
})

/** A hub whose disk is this table: a folder maps to its subfolders, `~` is /home/dev. */
function hubDisk(table: Record<string, string[]>) {
  const asked: string[] = []
  const started: string[] = []
  const hubStart = {
    name: "vps", folders: ["/srv/known-app"], model: "claude/opus",
    async list(typed: string) {
      asked.push(typed)
      const directory = (typed === "~" || typed === "~/" ? "/home/dev" : typed.startsWith("~/") ? `/home/dev/${typed.slice(2)}` : typed).replace(/(.)\/+$/, "$1")
      const names = table[directory]
      if (!names) throw new Error("[SYNC]: no such directory on this machine")
      return { directory, names }
    },
    async start(directory: string) { started.push(directory) },
  }
  return { hubStart, asked, started }
}

test("Browse <hub> lists the hub's own folders, walks into them, and Enter starts the chat on the hub, not here", async () => {
  const open = temp()
  const hub = hubDisk({ "/home/dev": ["projects", "notes"], "/home/dev/projects": ["app", "site"], "/home/dev/projects/app": [] })
  const { picker, request, started } = setup([open], { hubStart: hub.hubStart })
  picker.show(request)
  await Bun.sleep(5)
  const browse = picker.choices().findIndex((choice) => choice.enterHub)
  expect(browse).toBeGreaterThan(0)
  await picker.activate(`pick:${browse}`)
  expect(started).toEqual([])
  // The picker now shows the hub's home and its folders, with nothing read from this machine's disk.
  expect(picker.choices().map((choice) => choice.directory)).toEqual(["/home/dev", "/home/dev/notes", "/home/dev/projects"])
  for (const key of ["p", "r", "o", "j", "e", "c", "t", "s", "/"]) await picker.key(key)
  expect(picker.query()).toBe("~/projects/")
  expect(picker.choices().map((choice) => choice.directory)).toEqual(["/home/dev/projects", "/home/dev/projects/app", "/home/dev/projects/site"])
  await picker.key("\x0e")
  await picker.key("\r")
  expect(hub.started).toEqual(["/home/dev/projects/app"])
  expect(started).toEqual([])
  expect(picker.isOpen()).toBe(false)
})

test("in the hub's folders Esc and an emptied field go back to this machine's folders, a folder the hub refuses lists nothing, and a typed hub path starts there", async () => {
  const open = temp()
  const hub = hubDisk({ "/home/dev": ["a"] })
  const said: string[] = []
  const state = { sidebarFocus: true, page: "chat" } as Record<string, unknown>
  const picker = createNewChatPicker({ state, requestFrame() {}, say: (text: string) => { said.push(text) } } as unknown as AppContext)
  picker.show({ title: "New chat in…", folders: [open], base: open, home: "/nonexistent-home", remote: false, async start() {}, hubStart: hub.hubStart })
  await Bun.sleep(5)
  await picker.activate(`pick:${picker.choices().findIndex((choice) => choice.enterHub)}`)
  picker.paste("/etc/")
  await Bun.sleep(5)
  expect(picker.choices()).toEqual([])
  expect(said.join(" ")).toContain("no such directory")
  await picker.key("\x15")
  picker.paste("~/a")
  await Bun.sleep(5)
  await picker.key("\r")
  expect(hub.started).toEqual(["/home/dev/a"])
  picker.show({ title: "New chat in…", folders: [open], base: open, home: "/nonexistent-home", remote: false, async start() {}, hubStart: hub.hubStart })
  await Bun.sleep(5)
  await picker.activate(`pick:${picker.choices().findIndex((choice) => choice.enterHub)}`)
  await picker.key("\x1b")
  expect(picker.isOpen()).toBe(true)
  expect(picker.choices().some((choice) => choice.enterHub)).toBe(true)
})

test("with no hub the picker has no Browse row, and a remote terminal never offers one", async () => {
  const open = temp()
  const plain = setup([open])
  plain.picker.show(plain.request)
  await Bun.sleep(5)
  expect(plain.picker.choices().some((choice) => choice.enterHub)).toBe(false)
  const hub = hubDisk({ "/home/dev": [] })
  const remote = setup([open], { remote: true, hubStart: hub.hubStart })
  remote.picker.show(remote.request)
  await Bun.sleep(5)
  expect(remote.picker.choices().some((choice) => choice.enterHub)).toBe(false)
})
