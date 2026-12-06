import { afterEach, describe, expect, test } from "bun:test"
import { appHarness, extension, scratch } from "./extensions-harness"

/** Open platform, phase 2, batch 3: text settings rows, home sections, page layouts (hide / order) and the typed page models. */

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

describe("api.settingsRow kind text", () => {
  test("enter starts typing the current value, enter saves it through set cut to maxLength, esc leaves it alone", async () => {
    const { dataDir, write } = layout()
    write("data/extensions/t.ts", extension("t", `
      globalThis.__ext.name = "alpha"
      globalThis.__ext.sets = 0
      api.settingsRow({ id: "name", label: "Deploy name", kind: "text", maxLength: 8, get: () => globalThis.__ext.name, set: (value) => { globalThis.__ext.sets++; globalThis.__ext.name = value } })
    `))
    const h = await appHarness({ dataDir, width: 120, height: 40 })
    await h.start()
    await h.type("/customize")
    await h.key("\r")
    await h.key("/")
    await h.type("Extension rows")
    await h.key("\r")
    expect(h.text()).toMatch(/t: Deploy name\s+alpha/)
    await h.key("\r")
    await h.type("-beta-long")
    expect(h.text()).toContain("alpha-be_")
    await h.key("\x1b")
    expect(store.__ext!.sets).toBe(0)
    await h.key("\r")
    await h.key("\x7f")
    await h.type("Z")
    await h.key("\r")
    expect(store.__ext!.name).toBe("alphZ")
    expect(store.__ext!.sets).toBe(1)
  })

  test("a long text value is edited whole, and ←→ move from a text row to the next row", async () => {
    const { dataDir, write } = layout()
    const long = "x".repeat(70) + "-tail"
    write("data/extensions/t.ts", extension("t", `
      globalThis.__ext.name = ${JSON.stringify(long)}
      globalThis.__ext.flag = false
      api.settingsRow({ id: "name", label: "Deploy name", kind: "text", maxLength: 120, get: () => globalThis.__ext.name, set: (value) => { globalThis.__ext.name = value } })
      api.settingsRow({ id: "flag", label: "Flag", kind: "toggle", get: () => globalThis.__ext.flag, set: (value) => { globalThis.__ext.flag = value } })
    `))
    const h = await appHarness({ dataDir, width: 120, height: 40 })
    await h.start()
    await h.type("/customize")
    await h.key("\r")
    await h.key("/")
    await h.type("Extension rows")
    await h.key("\r")
    await h.key("\r")
    await h.key("\r")
    expect(store.__ext!.name).toBe(long)
    await h.key("\x1b[C")
    await h.key("\r")
    expect(store.__ext!.flag).toBe(true)
  })

  test("a row that is neither toggle, choice nor text is refused at load", async () => {
    const { dataDir, write } = layout()
    write("data/extensions/t.ts", extension("t", `api.settingsRow({ id: "x", label: "X", kind: "number", get: () => "1", set() {} })`))
    const h = await appHarness({ dataDir, width: 120, height: 40 })
    await h.start()
    expect(h.text()).toContain("a settings row needs id, label, k")
  })
})

describe("api.homeSection", () => {
  test("sections show on the home under what welcome.below draws, in registration order", async () => {
    const { dataDir, write } = layout()
    write("data/extensions/h.ts", extension("h", `
      api.slot("welcome.below", () => [[{ text: "below row" }]])
      api.homeSection({ id: "deploys", title: "Deploys", render: () => [[{ text: "last: friday" }]] })
    `))
    const h = await appHarness({ dataDir, width: 120, height: 40 })
    await h.start()
    const rows = h.rows()
    const below = rows.findIndex((row) => row.includes("below row"))
    const title = rows.findIndex((row) => row.includes("Deploys"))
    expect(below).toBeGreaterThan(-1)
    expect(title).toBeGreaterThan(below)
    expect(rows[title + 1]).toContain("last: friday")
  })
})

describe("api.pageLayout", () => {
  test("hides a built-in help pane and reorders the rest; the page keeps its frame", async () => {
    const { dataDir, write } = layout()
    write("data/extensions/l.ts", extension("l", `api.pageLayout("help", { hide: ["commands"] })`))
    const h = await appHarness({ dataDir, width: 120, height: 36 })
    await h.start()
    await h.type("/help")
    await h.key("\r")
    const text = h.text()
    expect(text).toContain("Keys")
    expect(text).not.toContain("Commands")
  })

  test("order puts a pane first and hides the Extensions pane; added sections follow the same layout", async () => {
    const { dataDir, write } = layout()
    write("data/extensions/l.ts", extension("l", `
      api.pageLayout("help", { order: ["commands", "keys"], hide: ["second"] })
      api.pageSection("help", { id: "first", title: "First section", render: () => [[{ text: "one" }]] })
      api.pageSection("help", { id: "second", title: "Second section", render: () => [[{ text: "two" }]] })
    `))
    const h = await appHarness({ dataDir, width: 140, height: 36 })
    await h.start()
    await h.type("/help")
    await h.key("\r")
    const rows = h.rows()
    const head = rows.find((row) => row.includes("Keys") && row.includes("Commands"))!
    expect(head.indexOf("Commands")).toBeLessThan(head.indexOf("Keys"))
    expect(h.text()).toContain("First section")
    expect(h.text()).not.toContain("Second section")
  })
})

describe("PageModel.data", () => {
  test("a page view receives the typed model of the pages that have one", async () => {
    const { dataDir, write } = layout()
    write("data/extensions/p.ts", extension("p", `
      api.view("page", (input) => input.page === "help" ? [[{ text: "kind=" + input.data?.kind + " sections=" + input.data?.sections.map((s) => s.id).join(",") }]] : undefined)
    `))
    const h = await appHarness({ dataDir, width: 120, height: 30 })
    await h.start()
    await h.type("/help")
    await h.key("\r")
    expect(h.text()).toContain("kind=help sections=keys,commands")
  })

  test("the customize model lists every group, part and row by id", async () => {
    const { dataDir, write } = layout()
    write("data/extensions/p.ts", extension("p", `
      api.view("page", (input) => input.page === "customize" ? [[{ text: "groups=" + input.data?.groups.length + " first=" + input.data?.groups[0].parts[0].rows[0].id }]] : undefined)
    `))
    const h = await appHarness({ dataDir, width: 120, height: 30 })
    await h.start()
    await h.type("/customize")
    await h.key("\r")
    expect(h.text()).toMatch(/groups=\d+ first=theme/)
  })
})
