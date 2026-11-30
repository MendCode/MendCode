import { afterEach, describe, expect, test } from "bun:test"
import { createExtensionRuntime } from "../src/extensions/runtime"
import { discoverExtensions } from "../src/extensions/discover"
import { extension, scratch } from "./extensions-harness"

const open: Array<() => void> = []
afterEach(() => { for (const cleanup of open.splice(0)) cleanup() })

const CTX = { width: 40, height: 3, breakpoint: "lg", screen: { width: 120, height: 30 }, directory: "/work", state: "idle", now: 1, stats: {}, usage: { quota: [] } } as never

async function load(files: Record<string, string>) {
  const layout = scratch()
  open.push(layout.cleanup)
  for (const [name, source] of Object.entries(files)) layout.write(`data/extensions/${name}.ts`, source)
  const runtime = createExtensionRuntime({ redraw() {} })
  await runtime.load(discoverExtensions({ dataDir: layout.dataDir }))
  return runtime
}

const OLD = extension("old", `
  api.slot("footer.right", () => [[{ text: "R" }]])
  api.slot("header.replace", () => [[{ text: "H" }]])
  api.renderTool("bash", () => [[{ text: "T" }]])
  api.renderMessage("user", () => [[{ text: "U" }]])
  api.view("topbar", () => [[{ text: "V" }]])
`)

describe("one registry for the legacy hooks and the views", () => {
  test("slots, tool renderers and message renderers are listed beside the views, each with the view slot it stands for", async () => {
    const runtime = await load({ old: OLD })
    const status = runtime.views.status().map((entry) => [entry.slot, entry.owner, entry.legacy, entry.aliasOf])
    expect(status).toEqual([
      ["@slot:footer.right", "old", true, "footer"],
      ["@slot:header.replace", "old", true, "topbar"],
      ["@tool:bash", "old", true, "tool.card"],
      ["@message:user", "old", true, "message.user"],
      ["topbar", "old", false, undefined],
    ])
  })

  test("they still draw as before: the slot, the tool card and the message, and /extensions lists the same renderers", async () => {
    const runtime = await load({ old: OLD })
    expect(runtime.slot("footer.right", CTX)?.[0]?.[0]?.text).toBe("R")
    expect(runtime.slot("header.replace", CTX)?.[0]?.[0]?.text).toBe("H")
    expect(runtime.tool({ tool: "bash", detail: "ls", status: "ok", output: "", width: 40, expanded: false } as never)?.[0]?.[0]?.text).toBe("T")
    expect(runtime.message({ role: "user", text: "hi" } as never, 40)?.[0]?.[0]?.text).toBe("U")
    const [mine] = runtime.registrations()
    expect(mine!.slots).toEqual(["footer.right", "header.replace"])
    expect(mine!.renderers).toEqual(["view:topbar", "bash", "message:user"])
  })

  test("a legacy hook that throws is disabled on the first fault, shows as tripped, and a reset brings it back", async () => {
    const runtime = await load({ bad: extension("bad", `let n = 0; api.slot("footer.left", () => { if (n++ === 0) throw new Error("boom"); return [[{ text: "ok" }]] })`) })
    expect(runtime.slot("footer.left", CTX)).toBeUndefined()
    expect(runtime.views.status().find((entry) => entry.slot === "@slot:footer.left")).toMatchObject({ tripped: true, strikes: 1, legacy: true })
    expect(runtime.slot("footer.left", CTX)).toBeUndefined()
    runtime.views.reset("@slot:footer.left")
    expect(runtime.slot("footer.left", CTX)?.[0]?.[0]?.text).toBe("ok")
  })

  test("a runtime with no extension has an empty registry and is not active", async () => {
    const empty = await load({})
    expect(empty.views.status()).toEqual([])
    expect(empty.active).toBe(false)
    expect((await load({ old: OLD })).active).toBe(true)
  })
})
