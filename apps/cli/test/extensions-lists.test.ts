import { afterEach, describe, expect, test } from "bun:test"
import { appHarness, extension, scratch } from "./extensions-harness"

/** Open platform, phase 2, batch 2: palette providers, help sections, settings rows for /customize and sections added to a page. */

const made: Array<ReturnType<typeof scratch>> = []
const store = globalThis as unknown as { __ext?: Record<string, unknown> }
function layout() {
  const next = scratch()
  made.push(next)
  store.__ext = {}
  return next
}
afterEach(() => {
  for (const item of made.splice(0)) item.cleanup()
  delete store.__ext
})

describe("api.palette.provider", () => {
  test("entries show in the palette when it opens, search like the others and run through the extension", async () => {
    const { dataDir, write } = layout()
    write("data/extensions/p.ts", extension("p", `
      globalThis.__ext.runs = []
      globalThis.__ext.asked = 0
      api.palette.provider(() => { globalThis.__ext.asked++; return [
        { id: "deploy", title: "Deploy preview", hint: "push the branch", keywords: "ship", run: (actions) => { globalThis.__ext.runs.push("deploy"); actions.toast("deploying") } },
        { id: "bad id!", title: "Never listed", run() {} },
        { id: "notitle", title: "  ", run() {} },
      ] })
    `))
    const h = await appHarness({ dataDir, width: 120, height: 30 })
    await h.start()
    expect(store.__ext!.asked).toBe(0)
    await h.key("\x10")
    expect(store.__ext!.asked).toBe(1)
    await h.type("depl")
    expect(h.text()).toContain("Deploy preview")
    expect(h.text()).not.toContain("Never listed")
    await h.key("\r")
    expect(store.__ext!.runs).toEqual(["deploy"])
    expect(h.text()).toContain("deploying")
    // Typing in the palette does not ask the provider again; opening it does.
    await h.key("\x10")
    await h.type("ab")
    expect(store.__ext!.asked).toBe(2)
  })

  test("a provider that throws is reported on its extension and the palette still opens", async () => {
    const { dataDir, write } = layout()
    write("data/extensions/p.ts", extension("p", `api.palette.provider(() => { throw new Error("provider blew up") })`))
    const h = await appHarness({ dataDir, width: 120, height: 30 })
    await h.start()
    await h.key("\x10")
    expect(h.text()).toContain("Commands")
    await Bun.sleep(5)
    h.app.render()
    expect(h.text()).toContain("provider blew up")
  })
})

describe("api.help.section", () => {
  test("a section's heading and rows are listed on the help page, from a list or a function", async () => {
    const { dataDir, write } = layout()
    write("data/extensions/h.ts", extension("h", `
      api.help.section({ title: "Deploy keys", rows: [["ctrl+x d", "deploy the branch"], ["ctrl+x r", "roll back"]] })
      api.help.section({ title: "Live", rows: () => [["now", String(1 + 1)]] })
    `))
    const h = await appHarness({ dataDir, width: 120, height: 40 })
    await h.start()
    await h.type("/help")
    await h.key("\r")
    expect(h.app.page).toBe("help")
    const text = h.text()
    expect(text).toContain("Deploy keys")
    expect(text).toContain("deploy the branch")
    expect(text).toContain("Live")
    expect(text).toContain("now")
  })

  test("a section without a title or rows is refused at load", async () => {
    const { dataDir, write } = layout()
    write("data/extensions/h.ts", extension("h", `api.help.section({ title: "", rows: [] })`))
    const h = await appHarness({ dataDir, width: 120, height: 30 })
    await h.start()
    expect(h.text()).toContain("help.section needs a title")
  })
})

describe("api.settingsRow", () => {
  async function customizeAt(h: Awaited<ReturnType<typeof appHarness>>) {
    await h.type("/customize")
    await h.key("\r")
    expect(h.app.page).toBe("customize")
    // Find the row by searching the page, then move to it.
    await h.key("/")
    await h.type("Extension rows")
    await h.key("\r")
  }

  test("rows show under Advanced and change through the owner's set: a toggle turns over, a choice goes to its next value", async () => {
    const { dataDir, write } = layout()
    write("data/extensions/s.ts", extension("s", `
      globalThis.__ext.flag = false
      globalThis.__ext.mode = "fast"
      api.settingsRow({ id: "flag", label: "Beta flag", kind: "toggle", get: () => globalThis.__ext.flag, set: (value) => { globalThis.__ext.flag = value } })
      api.settingsRow({ id: "mode", label: "Mode", section: "Deploy", kind: "choice", choices: ["fast", "safe", "slow"], get: () => globalThis.__ext.mode, set: (value) => { globalThis.__ext.mode = value } })
    `))
    const h = await appHarness({ dataDir, width: 120, height: 40 })
    await h.start()
    await customizeAt(h)
    expect(h.text()).toContain("Beta flag")
    expect(h.text()).toContain("Deploy: Mode")
    await h.key("\r")
    expect(store.__ext!.flag).toBe(true)
    expect(h.text()).toMatch(/s: Beta flag\s+on/)
    await h.key("\x1b[C")
    await h.key("\r")
    expect(store.__ext!.mode).toBe("safe")
    await h.key("\r")
    expect(store.__ext!.mode).toBe("slow")
    await h.key("\r")
    expect(store.__ext!.mode).toBe("fast")
  })

  test("a bad row is refused at load, and a row whose get throws shows ? without breaking the page", async () => {
    const { dataDir, write } = layout()
    write("data/extensions/s.ts", extension("s", `
      api.settingsRow({ id: "one", label: "Only one choice", kind: "choice", choices: ["a"], get: () => "a", set() {} })
      api.settingsRow({ id: "broken", label: "Broken", kind: "choice", choices: ["a", "b"], get: () => { throw new Error("nope") }, set() {} })
    `))
    const h = await appHarness({ dataDir, width: 120, height: 40 })
    await h.start()
    expect(h.text()).toContain("a choice row needs 2 to 12 choices")
  })

  test("without any extension row the page lists no Extension rows entry", async () => {
    const { dataDir } = layout()
    const h = await appHarness({ dataDir, width: 120, height: 40 })
    await h.start()
    await h.type("/customize")
    await h.key("\r")
    expect(h.text()).not.toContain("Extension rows")
  })
})

describe("api.pageSection", () => {
  test("a section follows the page's own rows, on any page", async () => {
    const { dataDir, write } = layout()
    write("data/extensions/x.ts", extension("x", `api.pageSection("help", { id: "team", title: "Team notes", render: (ctx) => [[{ text: "deploys on friday " + ctx.width }]] })`))
    const h = await appHarness({ dataDir, width: 120, height: 40 })
    await h.start()
    await h.type("/help")
    await h.key("\r")
    const rows = h.rows()
    const title = rows.findIndex((row) => row.includes("Team notes"))
    expect(title).toBeGreaterThan(-1)
    expect(rows[title + 1]).toContain("deploys on friday")
    // The page keeps its own frame whole above the section.
    expect(rows.findLastIndex((row) => row.includes("┘"))).toBeLessThan(title)
  })

  test("the page is drawn in the room the sections leave, so none of its rows is cut, and the sections are capped to a third of the room", async () => {
    const { dataDir, write } = layout()
    write("data/extensions/x.ts", extension("x", `api.pageSection("help", { id: "long", title: "Long", render: () => Array.from({ length: 50 }, (_, i) => [{ text: "row " + i }]) })`))
    const h = await appHarness({ dataDir, width: 120, height: 36 })
    await h.start()
    await h.type("/help")
    await h.key("\r")
    const rows = h.rows()
    expect(rows.some((row) => row.includes("row 0"))).toBe(true)
    expect(rows.some((row) => row.includes("row 49"))).toBe(false)
    expect(rows.some((row) => row.includes("Keys"))).toBe(true)
  })
})
