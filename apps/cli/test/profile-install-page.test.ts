import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createIdFactory } from "@mendcode/protocol"
import type { PackageInfo, PackagesReport } from "@mendcode/protocol"
import { createApp } from "../src/ui/app"
import { createPackagesPageState, packagesPageKey, renderPackagesPage } from "../src/view/packages-page"
import { parseSlash } from "../src/view/commands"
import { argumentMatches } from "../src/view/slash-arguments"
import { glyphs, type Line } from "../src/ui/theme"

const ids = createIdFactory()
const DIRECTORY = "/repo/app"
const scratch = mkdtempSync(path.join(tmpdir(), "profile-install-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

function folder(name: string, manifest: Record<string, unknown> = {}): string {
  const dir = path.join(scratch, name)
  mkdirSync(path.join(dir, "skills", "greet"), { recursive: true })
  writeFileSync(path.join(dir, "skills", "greet", "SKILL.md"), "---\nname: greet\ndescription: Say hello\n---\nSay hello.\n")
  writeFileSync(path.join(dir, "mendcode-profile.json"), JSON.stringify({ name, version: "1.2.0", description: `The ${name} sample profile`, ...manifest }))
  return dir
}

const info = (name: string): PackageInfo => ({ name, source: "user", key: `user:${name}`, dir: `/data/packages/${name}`, enabled: true, manifest: { name, version: "1.0.0", description: "x" }, contents: { tools: 0, skills: 1, commands: 0, themes: 0, mcp: false } })

async function harness(options: { installFails?: string; installed?: PackageInfo[]; /** A profile whose restore is refused while true. */ refuse?: { restore?: string }; /** Each install waits for this. */ gate?: () => Promise<void> } = {}) {
  let packages = options.installed ?? [info("alpha")]
  let trashed: PackageInfo[] = []
  const sent: Array<Record<string, unknown>> = []
  const frames: Line[][] = []
  const screen = { size: { width: 100, height: 30 }, draw: (rows: Line[]) => void frames.push(rows) } as unknown as Parameters<typeof createApp>[0]["screen"]
  const report = (): PackagesReport => ({ directory: DIRECTORY, packages })
  const app = createApp({
    sessionId: ids("session"),
    screen,
    directory: scratch,
    dataDir: path.join(scratch, "data"),
    send: async (command: Record<string, unknown>) => {
      sent.push(command)
      if (command.type === "profiles.list") return { ok: true, result: report() }
      if (command.type === "profiles.remove") {
        trashed = [...trashed, ...packages.filter((item) => item.name === command.name)]
        packages = packages.filter((item) => item.name !== command.name)
        return { ok: true, result: report() }
      }
      if (command.type === "profiles.restore") {
        if (options.refuse?.restore === command.name) return { ok: false, error: { message: `${command.name} already exists; remove it first` } }
        const back = trashed.find((item) => item.name === command.name)
        trashed = trashed.filter((item) => item !== back)
        if (back) packages = [...packages, { ...back, enabled: false }]
        return { ok: true, result: report() }
      }
      if (command.type === "profiles.enable") {
        packages = packages.map((item) => (item.key === command.key ? { ...item, enabled: command.enabled as boolean } : item))
        return { ok: true, result: report() }
      }
      if (command.type === "profiles.install") {
        await options.gate?.()
        if (options.installFails) return { ok: false, error: { message: options.installFails } }
        const name = path.basename(String(command.source))
        packages = [...packages.filter((item) => item.name !== name), info(name)]
        return { ok: true, result: report() }
      }
      return { ok: true }
    },
    exit() {},
    schedule: (fn: () => void) => fn(),
    glyphs: glyphs({}),
    now: () => 1_800_000_000_000,
  } as never)
  const type = async (text: string) => { for (const key of text) await app.onKey(key) }
  const text = () => frames.at(-1)!.map((row) => row.map((s) => s.text).join(""))
  const settle = () => Bun.sleep(30)
  return { app, sent, type, text, settle, installs: () => sent.filter((command) => command.type === "profiles.install") }
}

describe("install a profile from /profiles", () => {
  test("/profiles install is a slash argument and the command summary says install", () => {
    expect(parseSlash("/profiles install ./x")).toMatchObject({ command: { name: "profiles" }, args: "install ./x" })
    expect(parseSlash("/profile remove a")?.command.name).toBe("profiles")
    expect(argumentMatches("profiles", "").map((entry) => entry.word)).toEqual(["install", "update", "remove", "restore", "trash"])
  })

  test("i opens the source step, a folder is checked and previewed, Enter installs it and the list shows it", async () => {
    const dir = folder("sample")
    const h = await harness()
    await h.type("/profiles\r")
    await h.settle()
    await h.type("i")
    expect(h.text().join("\n")).toContain("Install a profile")
    await h.type(dir)
    await h.app.onKey("\r")
    await h.settle()
    const preview = h.text().join("\n")
    expect(preview).toContain("sample")
    expect(preview).toContain("1.2.0")
    expect(preview).toContain("The sample sample profile")
    expect(preview).toContain("1 skill")
    expect(h.installs()).toEqual([])
    await h.app.onKey("\r")
    await h.settle()
    expect(h.installs()).toEqual([{ type: "profiles.install", directory: scratch, source: dir, scope: "user" }])
    const after = h.text().join("\n")
    expect(after).toContain("user:sample")
    expect(after).not.toContain("Install a profile")
  })

  test("a path that is a file or missing is refused in plain words and nothing is sent", async () => {
    const dir = folder("plain")
    const h = await harness()
    await h.type("/profiles\r")
    await h.settle()
    await h.type("i")
    await h.type(path.join(dir, "mendcode-profile.json"))
    await h.app.onKey("\r")
    await h.settle()
    expect(h.text().join("\n")).toContain("That is a file")
    for (let i = 0; i < 80; i++) await h.app.onKey("\x7f")
    await h.type(path.join(scratch, "nowhere"))
    await h.app.onKey("\r")
    await h.settle()
    expect(h.text().join("\n")).toContain("There is no folder at")
    expect(h.installs()).toEqual([])
  })

  test("a folder without a manifest or with a profile already installed says so; replacing asks once", async () => {
    const empty = path.join(scratch, "empty")
    mkdirSync(empty, { recursive: true })
    const h = await harness()
    await h.type("/profiles\r")
    await h.settle()
    await h.type("i")
    await h.type(empty)
    await h.app.onKey("\r")
    await h.settle()
    expect(h.text().join("\n").toLowerCase()).toContain("mendcode-profile.json")
    for (let i = 0; i < 80; i++) await h.app.onKey("\x7f")
    await h.type(folder("alpha"))
    await h.app.onKey("\r")
    await h.settle()
    expect(h.text().join("\n")).toContain("already installed")
    await h.app.onKey("\r")
    await h.settle()
    expect(h.installs()).toMatchObject([{ replace: true }])
  })

  test("the daemon's refusal comes back as a plain sentence on the source step, without its tag", async () => {
    const h = await harness({ installFails: "[PROFILES]: refused:\n- scripts/key.pem: looks like a secret" })
    await h.type("/profiles\r")
    await h.settle()
    await h.type("i")
    await h.type(folder("risky"))
    await h.app.onKey("\r")
    await h.settle()
    await h.app.onKey("\r")
    await h.settle()
    const screen = h.text().join("\n")
    expect(screen).toContain("refused:")
    expect(screen).not.toContain("[PROFILES]")
    expect(screen).toContain("Install a profile")
  })

  test("/profiles install <folder> checks the folder at once", async () => {
    const dir = folder("direct")
    const h = await harness()
    await h.type(`/profiles install ${dir}\r`)
    await h.settle()
    expect(h.text().join("\n")).toContain("The direct sample profile")
    expect(h.installs()).toEqual([])
  })

  test("an npm or git source is not read on this machine: it says it is checked on install", async () => {
    const h = await harness()
    await h.type("/profiles install github:acme/tools#v1\r")
    await h.settle()
    expect(h.text().join("\n")).toContain("fetched when you install")
    await h.app.onKey("\r")
    await h.settle()
    expect(h.installs()).toMatchObject([{ source: "github:acme/tools#v1", scope: "user" }])
  })
})

describe("remove, undo, trash and update", () => {
  const two = () => [info("alpha"), info("beta")]
  const removes = (h: Awaited<ReturnType<typeof harness>>) => h.sent.filter((command) => command.type === "profiles.remove").map((command) => command.name)

  test("v marks several, d asks once for all of them, y moves them to the Trash and z puts them back on", async () => {
    const h = await harness({ installed: two() })
    await h.type("/profiles\r")
    await h.settle()
    await h.type("vjv")
    await h.type("d")
    expect(h.text().join("\n")).toContain("move 2 profiles to the Trash (30 days)? d or y confirms")
    expect(removes(h)).toEqual([])
    await h.type("y")
    await h.settle()
    expect(removes(h)).toEqual(["alpha", "beta"])
    const after = h.text().join("\n")
    expect(after).toContain("removed 2 profiles · moved to Trash (30 days) · z undoes")
    expect(after).toContain("no profiles")
    await h.type("z")
    await h.settle()
    expect(h.sent.filter((command) => command.type === "profiles.restore").map((command) => command.name)).toEqual(["alpha", "beta"])
    expect(h.sent.filter((command) => command.type === "profiles.enable").map((command) => command.key)).toEqual(["user:alpha", "user:beta"])
    expect(h.text().join("\n")).toContain("2 profiles")
  })

  test("an undo that brings back only some says how many, names the other and tries it again", async () => {
    const refuse: { restore?: string } = { restore: "beta" }
    const h = await harness({ installed: two(), refuse })
    await h.type("/profiles\r")
    await h.settle()
    await h.type("vjvdy")
    await h.settle()
    await h.type("z")
    await h.settle()
    const partial = h.text().join("\n")
    expect(partial).toContain("user:alpha back from the Trash")
    expect(partial).toContain("user:beta is still in the Trash")
    expect(partial).not.toContain("2 profiles back")
    delete refuse.restore
    await h.type("z")
    await h.settle()
    expect(h.sent.filter((command) => command.type === "profiles.restore").map((command) => command.name)).toEqual(["alpha", "beta", "beta"])
    expect(h.text().join("\n")).toContain("2 profiles")
  })

  test("an older copy in the Trash is asked for by when it was removed; the newest of each profile is not", () => {
    const row = (name: string, removedAt: number) => ({ name, scope: "user" as const, removedAt, daysLeft: 9 })
    const rows = [row("alpha", 300), row("beta", 200), row("alpha", 100)]
    const restore = (selected: number) => packagesPageKey({ ...createPackagesPageState(), trash: { selected, rows } }, "\r", []).action
    expect(restore(0)).toEqual({ type: "restore", name: "alpha", scope: "user" })
    expect(restore(1)).toEqual({ type: "restore", name: "beta", scope: "user" })
    expect(restore(2)).toEqual({ type: "restore", name: "alpha", scope: "user", removedAt: 100 })
  })

  test("an install closed with Escape that ends later leaves the next form as it is", async () => {
    let open!: () => void
    const gate = new Promise<void>((resolve) => { open = resolve })
    const h = await harness({ gate: () => gate })
    await h.type("/profiles\r")
    await h.settle()
    await h.type("i")
    await h.type(folder("slow"))
    await h.app.onKey("\r")
    await h.settle()
    await h.app.onKey("\r")
    await h.settle()
    await h.app.onKey("\x1b")
    await h.type("i")
    await h.type("./another")
    open()
    await h.settle()
    expect(h.text().join("\n")).toContain("./another")
    expect(h.text().join("\n")).toContain("Install a profile")
  })

  test("a single d still removes only the selected profile, and any other key cancels", async () => {
    const h = await harness({ installed: two() })
    await h.type("/profiles\r")
    await h.settle()
    await h.type("dn")
    expect(removes(h)).toEqual([])
    await h.type("dy")
    await h.settle()
    expect(removes(h)).toEqual(["alpha"])
  })

  test("t lists what the Trash holds with the days left, and Enter restores the selected one", async () => {
    const data = path.join(scratch, "data")
    const entry = path.join(data, ".Trash", `gone@${Date.now() - 2 * 86_400_000}@abcdef01`)
    mkdirSync(entry, { recursive: true })
    writeFileSync(path.join(entry, "mendcode-profile.json"), JSON.stringify({ name: "gone", version: "0.4.0", description: "A removed sample" }))
    const h = await harness()
    await h.type("/profiles\r")
    await h.settle()
    await h.type("t")
    await h.settle()
    const screen = h.text().join("\n")
    expect(screen).toContain("user:gone 0.4.0")
    expect(screen).toContain("28 days left")
    await h.app.onKey("\r")
    await h.settle()
    expect(h.sent.filter((command) => command.type === "profiles.restore")).toEqual([{ type: "profiles.restore", directory: scratch, name: "gone", scope: "user" }])
  })

  test("u reads the profile's own source and shows the version change; Enter replaces it", async () => {
    const dir = folder("lib", { version: "2.0.0" })
    const h = await harness({ installed: [{ ...info("lib"), manifest: { name: "lib", version: "1.0.0", description: "x" }, install: { source: dir, installedAt: 1 } }] })
    await h.type("/profiles\r")
    await h.settle()
    await h.type("u")
    await h.settle()
    expect(h.text().join("\n")).toContain("1.0.0 → 2.0.0")
    expect(h.installs()).toEqual([])
    await h.app.onKey("\r")
    await h.settle()
    expect(h.installs()).toEqual([{ type: "profiles.install", directory: scratch, source: dir, scope: "user", replace: true }])
  })

  test("/profiles remove <names> and /profiles update open the same confirmations", async () => {
    const dir = folder("tool", { version: "3.0.0" })
    const h = await harness({ installed: [...two(), { ...info("tool"), install: { source: dir, installedAt: 1 } }] })
    await h.type("/profiles remove alpha beta\r")
    await h.settle()
    expect(h.text().join("\n")).toContain("move 2 profiles to the Trash")
    await h.type("n")
    await h.app.onKey("\x1b")
    await h.type("/profiles update tool\r")
    await h.settle()
    expect(h.text().join("\n")).toContain("Update tool")
    expect(h.text().join("\n")).toContain("1.0.0 → 3.0.0")
    expect(removes(h)).toEqual([])
  })

  test("/profiles remove with an unknown name says so in words", async () => {
    const h = await harness()
    await h.type("/profiles remove nothing\r")
    await h.settle()
    expect(h.text().join("\n")).toContain("No installed profile is called nothing")
  })
})

describe("the install step as a pure page", () => {
  test("Tab completes a folder from disk and esc leaves the step", () => {
    folder("tabbed")
    let state = packagesPageKey(createPackagesPageState(), "i", [], undefined, scratch).state
    for (const key of "tab") state = packagesPageKey(state, key, [], undefined, scratch).state
    expect(state.install?.matches).toContain("tabbed/")
    state = packagesPageKey(state, "\t", [], undefined, scratch).state
    expect(state.install?.text).toBe("tabbed/")
    expect(packagesPageKey(state, "\x1b", [], undefined, scratch).state.install).toBeUndefined()
  })

  test("the install view fits its width", () => {
    const state = packagesPageKey(createPackagesPageState(), "i", [], undefined, scratch).state
    const rows = renderPackagesPage({ report: { directory: DIRECTORY, packages: [] }, state, width: 60, height: 20 })
    expect(rows).toHaveLength(20)
    expect(rows.every((row) => row.reduce((sum, span) => sum + [...span.text].length, 0) <= 60)).toBe(true)
  })
})
