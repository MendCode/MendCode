import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createGoTo, type GoToRequest } from "../src/ui/app/go-to"
import type { Line } from "../src/ui/theme"
import { completeTab, eraseBack, expandTyped, goUp, looksLikePath, MAX_DIRECTORIES, nameToCreate, parseBrowse, rankNames, readDirectories, usualRoot } from "../src/view/folder-browse"
import { folderChoices } from "../src/view/folder-choices"
import { folderRows, renderGoTo, type GoDraw } from "../src/view/go-to"

const plain = (row: Line) => row.map((span) => span.text).join("")
const HOME = "/Users/me"

describe("what a typed path means", () => {
  test("`~`, `/`, `./`, `../` and anything with a slash browse; a plain name filters the known folders", () => {
    for (const query of ["~", "~/", "/", "/usr/lo", "./x", "..", "../y", "code/api", " ~/c "]) expect(looksLikePath(query), query).toBe(true)
    for (const query of ["", "api", ".hidden", "two words"]) expect(looksLikePath(query), query).toBe(false)
  })

  test("the typed path splits at its last slash; `~`, `.` and `..` alone name a directory", () => {
    expect(parseBrowse("~/Code/Sy")).toEqual({ head: "~/Code/", partial: "Sy" })
    expect(parseBrowse("~/Code/")).toEqual({ head: "~/Code/", partial: "" })
    expect(parseBrowse("/us")).toEqual({ head: "/", partial: "us" })
    expect(parseBrowse("~")).toEqual({ head: "~/", partial: "" })
    expect(parseBrowse("..")).toEqual({ head: "../", partial: "" })
    expect(parseBrowse("a/b")).toEqual({ head: "a/", partial: "b" })
    expect(expandTyped({ typed: "~/Code", base: "/work", home: HOME })).toBe("/Users/me/Code")
    expect(expandTyped({ typed: "~", base: "/work", home: HOME })).toBe(HOME)
    expect(expandTyped({ typed: "../x", base: "/work/app", home: HOME })).toBe("/work/x")
  })

  test("names rank by prefix, then substring, then fuzzy; hidden ones only for a dotted name", () => {
    const names = ["zeta-app", "App", "my-app", "alpha", "a-p-p", ".git", ".agents", "Apple"]
    expect(rankNames({ names, partial: "app" })).toEqual({ ranked: ["App", "Apple", "my-app", "zeta-app", "a-p-p"], prefixCount: 2 })
    expect(rankNames({ names, partial: "" }).ranked).toEqual(["a-p-p", "alpha", "App", "Apple", "my-app", "zeta-app"])
    expect(rankNames({ names, partial: ".a" }).ranked).toEqual([".agents"])
    expect(rankNames({ names, partial: "qq" }).ranked).toEqual([])
  })

  test("Tab completes one match and enters it, several to their common prefix, then enters the picked one", () => {
    const head = "~/Code/"
    expect(completeTab({ head, partial: "Sym", prefixed: ["Symbex-1"] })).toBe("~/Code/Symbex-1/")
    expect(completeTab({ head, partial: "Me", prefixed: ["MendCodeV2", "MendCodeSpaceNext", "Mend-old"] })).toBe("~/Code/Mend")
    expect(completeTab({ head, partial: "Mend", prefixed: ["MendCodeV2", "MendCodeSpaceNext"], picked: "MendCodeSpaceNext" })).toBe("~/Code/MendCode") // one more letter in common
    expect(completeTab({ head, partial: "MendCode", prefixed: ["MendCodeV2", "MendCodeSpaceNext"], picked: "MendCodeSpaceNext" })).toBe("~/Code/MendCodeSpaceNext/")
    expect(completeTab({ head, partial: "", prefixed: [], picked: "App" })).toBe("~/Code/App/")
    expect(completeTab({ head, partial: "", prefixed: [] })).toBeUndefined()
  })

  test("← goes to the parent of a directory, Backspace takes its last name; the first slash goes alone", () => {
    expect(goUp({ typed: "~/Code/App/", home: HOME })).toBe("~/Code/")
    expect(goUp({ typed: "/usr/", home: HOME })).toBe("/")
    expect(goUp({ typed: "~/", home: HOME })).toBe("/Users/")
    expect(goUp({ typed: "./", home: HOME })).toBe("../")
    expect(goUp({ typed: "../", home: HOME })).toBe("../../")
    expect(goUp({ typed: "/", home: HOME })).toBeUndefined()
    expect(goUp({ typed: "~/Code/Ap", home: HOME })).toBeUndefined()
    expect(eraseBack({ typed: "~/Code/App/", home: HOME })).toBe("~/Code/")
    for (const typed of ["~/", "/", "./", "../", "../../", "~/Code/Ap"]) expect(eraseBack({ typed, home: HOME }), typed).toBeUndefined()
  })

  test("the usual root is the parent most known folders share under home, else home; a name to create needs a real last name", () => {
    expect(usualRoot({ folders: [`${HOME}/Code/a`, `${HOME}/Code/b`, `${HOME}/other/c`, "/srv/x"], home: HOME })).toBe("~/Code/")
    expect(usualRoot({ folders: ["/srv/x"], home: HOME })).toBe("~/")
    expect(usualRoot({ folders: [`${HOME}/solo`], home: HOME })).toBe("~/")
    expect(nameToCreate("~/Code/new")).toBe("new")
    expect(nameToCreate("~/Code/new/")).toBe("new")
    for (const typed of ["~", "..", "./", "/"]) expect(nameToCreate(typed), typed).toBeUndefined()
  })
})

describe("the rows of a typed path and of the known folders", () => {
  const FOLDERS = ["/work/app", `${HOME}/Code/api`, "/home/dev/hub-only"]

  test("`Browse folders…` follows the open folder, shows the root, and goes once something is typed", () => {
    const rows = folderChoices({ folders: FOLDERS, opened: "/work/app", query: "", home: HOME, browseRoot: "~/Code/" })
    expect(rows.map((row) => [row.label, row.kind])).toEqual([["app", "open"], ["Browse folders…", "browse"], ["api", "known"], ["hub-only", "known"]])
    expect(rows[1]).toMatchObject({ typed: "~/Code/", detail: "~/Code/" })
    expect(folderChoices({ folders: FOLDERS, opened: "/work/app", query: "a", home: HOME, browseRoot: "~/Code/" }).some((row) => row.kind === "browse")).toBe(false)
    expect(folderChoices({ folders: FOLDERS, query: "", home: HOME, browseRoot: "~/Code/" })[1]!.kind).toBe("browse")
  })

  test("a path lists its directory first, the names that start with the typed one, then the folder to create, then the looser matches", () => {
    const rows = folderChoices({
      folders: FOLDERS, query: "~/Code/ap", home: HOME,
      completions: [{ directory: `${HOME}/Code/api`, typed: "~/Code/api/", git: true }, { directory: `${HOME}/Code/zap`, typed: "~/Code/zap/" }],
      prefixCount: 1, create: `${HOME}/Code/ap`,
    })
    expect(rows.map((row) => [row.label, row.kind, row.git ?? false])).toEqual([["api/", "path", true], ["create folder ap", "create", false], ["zap/", "path", false]])
    const here = folderChoices({ folders: [], query: "~/Code", home: HOME, typedDirectory: `${HOME}/Code`, typedGit: true, completions: [{ directory: `${HOME}/Code`, typed: "~/Code/" }] })
    expect(here.map((row) => [row.label, row.here, row.git])).toEqual([["~/Code", true, true]])
  })

  test("with nothing that starts like the name, the folder to create is the first row", () => {
    const rows = folderChoices({ folders: [], query: "~/Code/xy", home: HOME, completions: [{ directory: `${HOME}/Code/oxygen`, typed: "~/Code/oxygen/" }], prefixCount: 0, create: `${HOME}/Code/xy` })
    expect(rows.map((row) => row.kind)).toEqual(["create", "path"])
  })

  test("the tags at the right end name the git repositories and the folder to create", () => {
    const browsed = folderChoices({ folders: [], query: "~/c/", home: HOME, completions: [{ directory: `${HOME}/c/repo`, typed: "~/c/repo/", git: true }], create: `${HOME}/c/` })
    const text = draw({ list: folderRows(browsed, false), query: "~/c/" })
    expect(text.find((row) => row.includes("repo/"))).toMatch(/▪ +repo\/ +git/)
    expect(text.find((row) => row.includes("create folder"))).toMatch(/\+ +create folder c .* new +$/)
    expect(text.some((row) => row.startsWith("FOLDERS"))).toBe(true)
  })

  test("the keys line says how to move through folders, and a waiting creation takes its place", () => {
    expect(draw({}).at(-1)).toContain("↵ new chat here   → go in   ← go up   tab complete")
    expect(draw({ warning: "↵ again makes the folder · any other key cancels" }).at(-1)).toContain("↵ again makes the folder")
  })
})

const draw = (over: Partial<GoDraw>) => renderGoTo({ query: "~/", tab: 3, list: folderRows([], false), selected: 0, actions: { enter: "new chat here" }, browsing: true, empty: "No such directory", inner: 76, room: 16, now: 0, ...over }).body.map(plain)

describe("reading a directory", () => {
  const root = mkdtempSync(join(tmpdir(), "mc-browse-"))
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  test("lists folders and links to folders, not files, and nothing for a path that cannot be read", async () => {
    mkdirSync(join(root, "one/sub"), { recursive: true })
    mkdirSync(join(root, "two"))
    writeFileSync(join(root, "file.txt"), "x")
    symlinkSync(join(root, "two"), join(root, "link-to-two"))
    symlinkSync(join(root, "file.txt"), join(root, "link-to-file"))
    expect((await readDirectories(root)).sort()).toEqual(["link-to-two", "one", "two"])
    expect(await readDirectories(join(root, "missing"))).toEqual([])
    expect(await readDirectories(join(root, "file.txt"))).toEqual([])
  })

  test("keeps at most the bound of folders from a very large directory", async () => {
    const big = join(root, "big")
    mkdirSync(big)
    for (let n = 0; n < MAX_DIRECTORIES + 40; n++) mkdirSync(join(big, `d${n}`))
    expect((await readDirectories(big)).length).toBe(MAX_DIRECTORIES)
  })
})

describe("walking folders in the window", () => {
  const root = mkdtempSync(join(tmpdir(), "mc-goto-"))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const code = join(root, "Code")
  for (const name of ["MendCodeV2", "MendCodeSpaceNext", "Symbex-1", "projects", ".hidden"]) mkdirSync(join(code, name), { recursive: true })
  mkdirSync(join(code, "Symbex-1/.git"))

  async function open(over: Partial<GoToRequest> = {}) {
    const started: string[] = []
    const said: string[] = []
    const frames = { count: 0 }
    const state = { page: "chat" }
    const ctx = { state, requestFrame: () => { frames.count++ }, say: (message: string) => { said.push(message) } }
    const goTo = createGoTo(ctx as never)
    await goTo.show({ title: "New chat", folders: [join(code, "MendCodeSpaceNext"), "/home/dev/hub-only"], base: root, home: root, remote: false, start: async (directory) => { started.push(directory) }, ...over })
    const type = async (text: string) => { for (const letter of text) await goTo.key(letter) }
    const labels = () => goTo.choices().map((choice) => choice.label)
    return { goTo, started, said, type, labels, state }
  }

  test("a path switches to browsing the directory: subfolders fuzzy-filtered, hidden ones only for a dotted name, git repositories marked", async () => {
    const { goTo, type, labels } = await open()
    await type("~/Code/")
    expect(labels()).toEqual(["~/Code", "MendCodeSpaceNext/", "MendCodeV2/", "projects/", "Symbex-1/"])
    expect(goTo.choices().find((choice) => choice.label === "Symbex-1/")!.git).toBe(true)
    await type("mcv")
    expect(labels()).toEqual(["create folder mcv", "MendCodeV2/"])
    await type("\x15")
    await type("~/Code/.")
    expect(labels()).toContain(".hidden/")
  })

  test("Tab completes the common prefix, then the picked folder; → enters it; ← and Backspace go up", async () => {
    const { goTo, type } = await open()
    await type("~/Co")
    await goTo.key("\t")
    expect(goTo.query()).toBe("~/Code/")
    await type("Me")
    await goTo.key("\t")
    expect(goTo.query()).toBe("~/Code/MendCode")
    expect(goTo.choices().map((choice) => choice.label)).toEqual(["MendCodeSpaceNext/", "MendCodeV2/", "create folder MendCode"])
    await goTo.key("\x1b[B")
    await goTo.key("\x1b[C")
    expect(goTo.query()).toBe("~/Code/MendCodeV2/")
    await goTo.key("\x1b[D")
    expect(goTo.query()).toBe("~/Code/")
    expect(goTo.choices()[goTo.choices().findIndex((choice) => choice.label === "MendCodeV2/")]).toBeDefined()
    await type("projects/")
    await goTo.key("\x7f")
    expect(goTo.query()).toBe("~/Code/")
    await goTo.key("\x7f")
    expect(goTo.query()).toBe("~/")
    await goTo.key("\x7f")
    expect(goTo.query()).toBe("~")
  })

  test("Enter starts the chat in the highlighted folder, or in the typed one", async () => {
    const first = await open()
    await first.type("~/Code/Sy")
    await first.goTo.key("\r")
    expect(first.started).toEqual([join(code, "Symbex-1")])
    expect(first.goTo.isOpen()).toBe(false)
    const second = await open()
    await second.type("~/Code/projects")
    expect(second.goTo.choices()[0]!.here).toBe(true)
    await second.goTo.key("\r")
    expect(second.started).toEqual([join(code, "projects")])
  })

  test("a path that does not exist offers `create folder`: the first Enter only asks, any other key cancels, the second makes it and starts there", async () => {
    const { goTo, type, started } = await open()
    await type("~/Code/fresh/deep")
    expect(goTo.choices().map((choice) => choice.kind)).toEqual(["create"])
    await goTo.key("\r")
    expect(existsSync(join(code, "fresh"))).toBe(false)
    expect(started).toEqual([])
    await goTo.key("\x1b[B")
    await goTo.key("\r")
    expect(existsSync(join(code, "fresh"))).toBe(false)
    await goTo.key("\r")
    expect(existsSync(join(code, "fresh/deep"))).toBe(true)
    expect(started).toEqual([join(code, "fresh/deep")])
    expect(goTo.isOpen()).toBe(false)
  })

  test("Esc while a creation waits only cancels it; a typed name nothing starts like offers the creation before looser matches", async () => {
    const { goTo, type, started } = await open()
    await type("~/Code/pj")
    expect(goTo.choices()[0]!.kind).toBe("create")
    await goTo.key("\r")
    await goTo.key("\x1b")
    expect(goTo.isOpen()).toBe(true)
    expect(existsSync(join(code, "pj"))).toBe(false)
    expect(started).toEqual([])
    await goTo.key("\x1b")
    expect(goTo.isOpen()).toBe(false)
  })

  test("`Browse folders…` drops into the usual root of the known folders; a folder that is gone is not offered; a remote terminal browses nothing", async () => {
    const { goTo, started, labels } = await open({ folders: [join(code, "MendCodeSpaceNext"), "/home/dev/gone-here", join(code, "projects")], hubFolders: new Set(["/home/dev/gone-here"]) })
    expect(labels()).toEqual(["MendCodeSpaceNext", "Browse folders…", "projects"])
    await goTo.key("\x1b[B")
    await goTo.key("\r")
    expect(goTo.query()).toBe("~/Code/")
    expect(goTo.choices().map((choice) => choice.label)).toContain("projects/")
    await goTo.key("\x15")
    await goTo.key("\x1b[B")
    await goTo.key("\x1b[B")
    await goTo.key("\r")
    expect(started).toEqual([join(code, "projects")])
    const remote = await open({ remote: true })
    expect(remote.labels().some((label) => label.startsWith("Browse"))).toBe(false)
    await remote.type("~/Code/")
    expect(remote.labels()).toEqual([])
  })
})
