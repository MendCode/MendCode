import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createGoTo, type GoToRequest } from "../src/ui/app/go-to"
import { NO_VISITS } from "../src/view/visits"
import type { AppContext } from "../src/ui/app/context"

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const temp = () => { const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "mend-goto-"))); dirs.push(dir); return dir }

function setup(folders: string[], over: Partial<GoToRequest> = {}) {
  const started: string[] = []
  const state = { page: "chat" } as Record<string, unknown>
  const ctx = { state, now: () => 0, requestFrame() {}, say() {} } as unknown as AppContext
  const goTo = createGoTo(ctx)
  const request: GoToRequest = { title: "Chat with calm", folders, base: folders[0] ?? "/", home: "/nonexistent-home", remote: false, async start(directory) { started.push(directory) }, ...over }
  return { goTo, request, started }
}

test("Enter right after a pasted path starts in the pasted folder, not in the row of the query before it", async () => {
  const open = temp()
  const target = temp()
  const { goTo, request, started } = setup([open])
  await goTo.show(request)
  await goTo.key("\x1b[B")
  goTo.paste(target)
  await goTo.key("\r")
  expect(started).toEqual([target])
})

test("a creation row asks twice: the first Enter shows its confirmation, the second makes the folder and starts the chat in it", async () => {
  const root = temp()
  mkdirSync(path.join(root, "api"))
  const { goTo, request, started } = setup([root])
  await goTo.show(request)
  goTo.paste(`${root}/ap`)
  await Bun.sleep(10)
  const index = goTo.choices().findIndex((choice) => choice.kind === "create")
  expect(index).toBeGreaterThan(0)
  for (let step = 0; step < index; step++) await goTo.key("\x1b[B")
  await goTo.key("\r")
  expect(started).toEqual([])
  expect(goTo.isOpen()).toBe(true)
  await goTo.key("\r")
  expect(started).toEqual([path.join(root, "ap")])
})

test("a hub project that is only mirrored here is not offered on this computer, a folder the hub does not own stays, and the open folder always stays", async () => {
  const here = temp()
  const gone = path.join(temp(), "deleted-project")
  const kept = temp()
  const { goTo, request } = setup([here, gone, kept], { hubFolders: new Set([gone]) })
  await goTo.show(request)
  expect(goTo.choices().filter((choice) => choice.kind !== "browse").map((choice) => choice.directory)).toEqual([here, kept])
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

/** The whole window, so the devices have a tab; nothing but folders in it. */
const everything = (): Pick<GoToRequest, "chats"> => ({ chats: { sessions: [], current: "", visits: NO_VISITS, folderAt: new Map(), botOf: () => undefined, async open() {}, async chatWith() {} } })
const SHIFT_TAB = "\x1b[Z"
/** Opens the hub's projects: the Devices tab, its second row, Enter. */
async function toHub(goTo: ReturnType<typeof createGoTo>) {
  await goTo.key(SHIFT_TAB)
  await goTo.key("\x1b[B")
  await goTo.key("\r")
}

test("Enter on the hub shows its folders: nothing read from this machine, its disk walked by the hub, and the chat starts on it", async () => {
  const open = temp()
  const hub = hubDisk({ "/home/dev": ["projects", "notes"], "/home/dev/projects": ["app", "site"], "/home/dev/projects/app": [] })
  const { goTo, request, started } = setup([open], { hubStart: hub.hubStart, ...everything() })
  await goTo.show(request)
  await goTo.key(SHIFT_TAB)
  expect(goTo.rows().map((row) => row.name)).toEqual(["This computer", "vps"])
  await goTo.key("\x1b[B")
  await goTo.key("\r")
  expect(goTo.choices().map((choice) => choice.directory)).toEqual(["/srv/known-app", "~/", "/srv/other-app"])
  expect(hub.asked).toEqual([])
  // Enter on the browse row opens the hub's home; typing and Enter walk its folders.
  await goTo.key("\x1b[B")
  await goTo.key("\r")
  expect(goTo.query()).toBe("~/")
  expect(goTo.choices().map((choice) => choice.directory)).toEqual(["/home/dev", "/home/dev/notes", "/home/dev/projects"])
  for (const key of "projects/") await goTo.key(key)
  expect(goTo.choices().map((choice) => choice.directory)).toEqual(["/home/dev/projects", "/home/dev/projects/app", "/home/dev/projects/site"])
  await goTo.key("\x1b[B")
  await goTo.key("\r")
  expect(hub.started).toEqual(["/home/dev/projects/app"])
  expect(started).toEqual([])
  expect(goTo.isOpen()).toBe(false)
})

test("a folder the hub refuses lists nothing and says why; Backspace on the empty field goes back to every project; Esc closes", async () => {
  const open = temp()
  const hub = hubDisk({ "/home/dev": ["a"] })
  const said: string[] = []
  const goTo = createGoTo({ state: { page: "chat" }, now: () => 0, requestFrame() {}, say: (text: string) => { said.push(text) } } as unknown as AppContext)
  const request: GoToRequest = { title: "Go to", folders: [open], base: open, home: "/nonexistent-home", remote: false, async start() {}, hubStart: hub.hubStart, ...everything() }
  await goTo.show(request)
  await toHub(goTo)
  goTo.paste("/etc/")
  await Bun.sleep(5)
  expect(goTo.choices()).toEqual([])
  expect(said.join(" ")).toContain("no such directory")
  await goTo.key("\x15")
  goTo.paste("~/a")
  await Bun.sleep(5)
  await goTo.key("\r")
  expect(hub.started).toEqual(["/home/dev/a"])
  await goTo.show(request)
  await toHub(goTo)
  await goTo.key("\x7f")
  expect(goTo.rows().map((row) => row.id)).toContain(`here:${open}`)
  expect(goTo.rows().map((row) => row.id)).toContain("hub:/srv/known-app")
  await goTo.key("\x1b")
  expect(goTo.isOpen()).toBe(false)
})

test("a hub found after the window is up joins it; a window that only asks for a folder has no tabs and lists no hub", async () => {
  const open = temp()
  const hub = hubDisk({ "/home/dev": [] })
  const found = setup([open], { findHub: async () => hub.hubStart, ...everything() })
  await found.goTo.show(found.request)
  await Bun.sleep(5)
  await found.goTo.key(SHIFT_TAB)
  expect(found.goTo.rows().map((row) => row.name)).toContain("vps")
  const bot = setup([open])
  await bot.goTo.show(bot.request)
  expect(bot.goTo.rows().map((row) => row.kind)).toEqual(["folder", "folder"])
  const text = bot.goTo.overlay({ width: 100, height: 30, ascii: false })!.rows.map((row) => row.map((span) => span.text).join("")).join("\n")
  expect(text).toContain("Chat with calm")
  expect(text).not.toContain("Devices")
})

test("the mouse never reaches the screen under the window: the wheel moves the pick, a click opens the row it is on", async () => {
  const [a, b] = [temp(), temp()]
  const { goTo, request, started } = setup([a, b])
  await goTo.show(request)
  expect(await goTo.key("\x1b[<65;10;5M")).toBe(true)
  expect(goTo.selected()?.id).toBe(goTo.rows()[1]!.id)
  const card = goTo.overlay({ width: 100, height: 30, ascii: false })!
  const row = card.rows.findIndex((line) => line.map((span) => span.text).join("").includes(path.basename(b)))
  await goTo.key(`\x1b[<0;${card.left + 10};${card.top + row + 1}M`)
  expect(started).toEqual([b])
})

test("the window closes when the terminal has no room for it", async () => {
  const { goTo, request } = setup([temp()])
  await goTo.show(request)
  expect(goTo.overlay({ width: 12, height: 30, ascii: false })).toBeUndefined()
  await Bun.sleep(1)
  expect(goTo.isOpen()).toBe(false)
})

test("a remote terminal starts in the path typed, not in a longer one it is the start of", async () => {
  const { goTo, request, started } = setup(["/srv/app-old", "/srv/app-older"], { remote: true, ...everything() })
  await goTo.show(request)
  goTo.paste("/srv/app")
  await goTo.key("\r")
  await goTo.show(request)
  goTo.paste("/srv/app")
  await Bun.sleep(5)
  expect(goTo.rows().length).toBeGreaterThan(1)
  await goTo.key("\x1b[B")
  await goTo.key("\r")
  // Also the first one, once the person went to it.
  await goTo.show(request)
  goTo.paste("/srv/app")
  await Bun.sleep(5)
  const first = goTo.rows()[0]!.name
  await goTo.key("\x1b[B")
  await goTo.key("\x1b[A")
  await goTo.key("\r")
  expect(started[2]).toStartWith("/srv/app-old")
  expect(started[2]).toContain(first.split("/").at(-1)!)
  // A row picked by hand is the one meant.
  expect(started[0]).toBe("/srv/app")
  expect(started[1]).toStartWith("/srv/app-old")
})

test("a folder beside the projects that no chat was in yet is offered once its name is typed", async () => {
  const home = temp()
  for (const name of ["app", "site", "ModernApp", ".hidden"]) mkdirSync(path.join(home, "Code", name), { recursive: true })
  const { goTo, request, started } = setup([path.join(home, "Code", "app"), path.join(home, "Code", "site")], { home })
  await goTo.show(request)
  for (let turn = 0; turn < 40; turn++) await Bun.sleep(2)
  expect(goTo.rows().map((row) => row.name)).not.toContain("ModernApp")
  for (const letter of "modern") await goTo.key(letter)
  expect(goTo.rows().map((row) => row.name)).toEqual(["ModernApp"])
  await goTo.key("\r")
  expect(started).toEqual([path.join(home, "Code", "ModernApp")])
})

test("a project the user hid is not offered again for being beside the others", async () => {
  const home = temp()
  for (const name of ["app", "site", "secret", "secretary"]) mkdirSync(path.join(home, "Code", name), { recursive: true })
  const { goTo, request } = setup([path.join(home, "Code", "app"), path.join(home, "Code", "site")], { home, skip: async (folder) => folder === path.join(home, "Code", "secret") })
  await goTo.show(request)
  await Bun.sleep(80)
  for (const letter of "secre") await goTo.key(letter)
  expect(goTo.rows().map((row) => row.name)).toEqual(["secretary"])
})

test("a folder found beside the projects is listed as one of them when the full answer knows it", async () => {
  const home = temp()
  const at = (name: string) => path.join(home, "Code", name)
  for (const name of ["app", "site", "older"]) mkdirSync(at(name), { recursive: true })
  const { goTo, request } = setup([at("app"), at("site")], { home, title: "Go to", tab: "projects", chats: { sessions: [], current: "", folderAt: new Map(), visits: NO_VISITS, botOf: () => undefined, async open() {}, async chatWith() {} } as never })
  let full: (next: GoToRequest) => void = () => {}
  await goTo.show(request, new Promise((done) => { full = done }))
  await Bun.sleep(40)
  expect(goTo.rows().map((row) => row.name)).not.toContain("older")
  full({ ...request, folders: [at("app"), at("site"), at("older")] })
  await Bun.sleep(40)
  expect(goTo.rows().filter((row) => row.name === "older")).toHaveLength(1)
})

test("a slow look at the folders beside the projects holds back neither the window nor the full answer", async () => {
  const home = temp()
  const at = (name: string) => path.join(home, "Code", name)
  for (const name of ["app", "slow"]) mkdirSync(at(name), { recursive: true })
  const { goTo, request } = setup([at("app")], { home, skip: () => new Promise<boolean>(() => {}) })
  void goTo.show(request, Promise.resolve({ ...request, folders: [at("app"), at("older")] }))
  await Bun.sleep(60)
  expect(goTo.rows().map((row) => row.name)).toContain("older")
})

test("a better folder that arrives late leads, unless a row was picked by hand", async () => {
  for (const byHand of [false, true]) {
    const home = temp()
    const at = (name: string) => path.join(home, "Code", name)
    for (const name of ["app-old", "app-older", "app"]) mkdirSync(at(name), { recursive: true })
    let look: () => void = () => {}
    const looked = new Promise<void>((done) => { look = done })
    const { goTo, request } = setup([at("app-old"), at("app-older")], { home, skip: () => looked.then(() => false), title: "Go to", tab: "projects", chats: { sessions: [], current: "", folderAt: new Map(), visits: NO_VISITS, botOf: () => undefined, async open() {}, async chatWith() {} } as never })
    await goTo.show(request)
    for (const letter of "app") await goTo.key(letter)
    if (byHand) await goTo.key("\x1b[B")
    const before = goTo.selected()?.name
    expect(before).toStartWith("app-old")
    look()
    for (let turn = 0; turn < 100 && !goTo.rows().some((row) => row.name === "app"); turn++) await Bun.sleep(5)
    expect(goTo.rows()[0]?.name).toBe("app")
    expect(goTo.selected()?.name).toBe(byHand ? before : "app")
  }
})

test("the folder gone out of stays picked when more folders arrive, after its parent was read or while it is", async () => {
  for (const during of [false, true]) {
    const home = temp()
    const at = (name: string) => path.join(home, "Code", name)
    for (const name of ["app", "site", "zeta"]) mkdirSync(at(name), { recursive: true })
    let look: () => void = () => {}
    const looked = new Promise<void>((done) => { look = done })
    const { goTo, request } = setup([at("app"), at("site")], { home, skip: () => looked.then(() => false) })
    await goTo.show(request)
    goTo.paste(`${at("zeta")}/`)
    await Bun.sleep(20)
    const up = goTo.key("\x1b[D")
    if (!during) await up
    look()
    await up
    expect(goTo.selected()?.name).toBe("zeta/")
    await Bun.sleep(20)
    expect(goTo.selected()?.name).toBe("zeta/")
  }
})

test("the full answer that arrives while a folder is read keeps what that read was to pick", async () => {
  const home = temp()
  const at = (name: string) => path.join(home, "Code", name)
  for (const name of ["app", "site", "zeta/one", "zeta/two", "zeta/three"]) mkdirSync(at(name), { recursive: true })
  const { goTo, request } = setup([at("app"), at("site")], { home })
  const open = async () => {
    let full: (next: GoToRequest) => void = () => {}
    await goTo.show(request, new Promise((done) => { full = done }))
    goTo.paste(`${at("zeta")}/`)
    await Bun.sleep(20)
    return () => full({ ...request })
  }
  /** The key has changed the field; the disk has not answered yet. */
  const reading = async (query: string) => { for (let turn = 0; turn < 10 && goTo.query() !== query; turn++) await Promise.resolve(); expect(goTo.query()).toBe(query) }
  // Out of a folder: that folder stays picked.
  let answer = await open()
  await goTo.key("\x1b[B")
  const up = goTo.key("\x1b[D")
  await reading(`${path.join(home, "Code")}/`)
  answer()
  await up
  await Bun.sleep(20)
  expect(goTo.selected()?.name).toBe("zeta/")
  // Into other text, from a row further down: its first row, not the one that stood there.
  answer = await open()
  for (let step = 0; step < 3; step++) await goTo.key("\x1b[B")
  const typed = goTo.key("t")
  await reading(`${at("zeta")}/t`)
  answer()
  await typed
  await Bun.sleep(20)
  expect(goTo.selected()?.name).toBe(goTo.rows()[0]!.name)
})
