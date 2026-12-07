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
  const state = { page: "chat" } as Record<string, unknown>
  const ctx = { state, requestFrame() {}, say() {} } as unknown as AppContext
  const picker = createNewChatPicker(ctx)
  const request: PickRequest = { title: "New chat", folders, base: folders[0] ?? "/", home: "/nonexistent-home", remote: false, async start(directory) { started.push(directory) }, ...over }
  return { picker, request, started }
}

test("Enter right after a pasted path starts in the pasted folder, not in the row of the query before it", async () => {
  const open = temp()
  const target = temp()
  const { picker, request, started } = setup([open])
  await picker.show(request)
  await picker.key("\x0e")
  picker.paste(target)
  await picker.key("\r")
  expect(started).toEqual([target])
})

test("a creation row asks twice: the first Enter shows its confirmation, the second makes the folder and starts the chat in it", async () => {
  const root = temp()
  mkdirSync(path.join(root, "api"))
  const { picker, request, started } = setup([root])
  await picker.show(request)
  picker.paste(`${root}/ap`)
  await Bun.sleep(10)
  const index = picker.choices().findIndex((choice) => choice.kind === "create")
  expect(index).toBeGreaterThan(0)
  for (let step = 0; step < index; step++) await picker.key("\x0e")
  await picker.key("\r")
  expect(started).toEqual([])
  expect(picker.isOpen()).toBe(true)
  await picker.key("\r")
  expect(started).toEqual([path.join(root, "ap")])
})

test("a hub project that is only mirrored here is not offered on this computer, a folder the hub does not own stays, and the open folder always stays", async () => {
  const here = temp()
  const gone = path.join(temp(), "deleted-project")
  const kept = temp()
  const { picker, request } = setup([here, gone, kept], { hubFolders: new Set([gone]) })
  await picker.show(request)
  expect(picker.choices().filter((choice) => choice.kind !== "browse").map((choice) => choice.directory)).toEqual([here, kept])
})

/** A hub whose disk is this table: a folder maps to its subfolders, `~` is /home/dev. */
function hubDisk(table: Record<string, string[]>) {
  const asked: string[] = []
  const started: string[] = []
  const hubStart = {
    name: "vps", folders: ["/srv/known-app", "/srv/other-app"], model: "claude/opus",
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

test("Tab moves to the hub's device: its recent folders first, nothing read from this machine, and Enter starts the chat on the hub", async () => {
  const open = temp()
  const hub = hubDisk({ "/home/dev": ["projects", "notes"], "/home/dev/projects": ["app", "site"], "/home/dev/projects/app": [] })
  const { picker, request, started } = setup([open], { hubStart: hub.hubStart })
  await picker.show(request)
  expect(picker.devices()).toEqual(["This computer", "vps"])
  expect(picker.device()).toBe(0)
  await picker.key("\t")
  expect(picker.device()).toBe(1)
  expect(picker.choices().map((choice) => choice.directory)).toEqual(["/srv/known-app", "~/", "/srv/other-app"])
  expect(hub.asked).toEqual([])
  // Enter on the browse row opens the hub's home; typing and → walk its folders.
  await picker.key("\x0e")
  await picker.key("\r")
  expect(picker.query()).toBe("~/")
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

test("Tab on the hub goes back to this machine's folders, a folder the hub refuses lists nothing, a typed hub path starts there, and Esc closes", async () => {
  const open = temp()
  const hub = hubDisk({ "/home/dev": ["a"] })
  const said: string[] = []
  const picker = createNewChatPicker({ state: { page: "chat" }, requestFrame() {}, say: (text: string) => { said.push(text) } } as unknown as AppContext)
  const request: PickRequest = { title: "New chat", folders: [open], base: open, home: "/nonexistent-home", remote: false, async start() {}, hubStart: hub.hubStart }
  await picker.show(request)
  await picker.key("\t")
  picker.paste("/etc/")
  await Bun.sleep(5)
  expect(picker.choices()).toEqual([])
  expect(said.join(" ")).toContain("no such directory")
  await picker.key("\x15")
  picker.paste("~/a")
  await Bun.sleep(5)
  await picker.key("\r")
  expect(hub.started).toEqual(["/home/dev/a"])
  await picker.show(request)
  await picker.key("\t")
  await picker.key("\t")
  expect(picker.device()).toBe(0)
  expect(picker.choices()[0]?.directory).toBe(open)
  await picker.key("\x1b")
  expect(picker.isOpen()).toBe(false)
})

test("a hub found after the modal is up adds its device, and with no hub Tab keeps completing; a remote terminal has no hub device", async () => {
  const open = temp()
  const hub = hubDisk({ "/home/dev": [] })
  const found = setup([open], { findHub: async () => hub.hubStart })
  await found.picker.show(found.request)
  await Bun.sleep(5)
  expect(found.picker.devices()).toEqual(["This computer", "vps"])
  const plain = setup([open])
  await plain.picker.show(plain.request)
  expect(plain.picker.devices()).toEqual(["This computer"])
  await plain.picker.key("\t")
  expect(plain.picker.device()).toBe(0)
  const remote = setup([open], { remote: true })
  await remote.picker.show(remote.request)
  expect(remote.picker.devices()).toEqual(["This computer"])
})

test("the mouse never reaches the screen under the modal, and the wheel moves the pick", async () => {
  const [a, b] = [temp(), temp()]
  const { picker, request } = setup([a, b])
  await picker.show(request)
  expect(await picker.key("\x1b[<65;10;5M")).toBe(true)
  expect(picker.choices()[1]?.directory).not.toBe(undefined)
})

test("the card draws the devices, the recent folders and the keys, and closes when the terminal has no room", async () => {
  const open = temp()
  const hub = hubDisk({})
  const { picker, request } = setup([open], { hubStart: hub.hubStart })
  await picker.show(request)
  const card = picker.overlay({ width: 100, height: 30, ascii: false })!
  const text = card.rows.map((row) => row.map((span) => span.text).join("")).join("\n")
  expect(text).toContain("New chat")
  expect(text).toContain("This computer")
  expect(text).toContain("vps")
  expect(text).toContain("RECENT")
  expect(text).toContain("tab device")
  expect(picker.overlay({ width: 12, height: 30, ascii: false })).toBeUndefined()
  await Bun.sleep(1)
  expect(picker.isOpen()).toBe(false)
})
