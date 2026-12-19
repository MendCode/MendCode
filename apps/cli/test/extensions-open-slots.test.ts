import { afterEach, expect, test } from "bun:test"
import { createExtensionRuntime } from "../src/extensions/runtime"
import { discoverExtensions } from "../src/extensions/discover"
import { extension, scratch } from "./extensions-harness"

const temporary: Array<ReturnType<typeof scratch>> = []
afterEach(() => { for (const temp of temporary.splice(0)) temp.cleanup() })

async function load(files: Record<string, string>) {
  const temp = scratch()
  temporary.push(temp)
  for (const [name, source] of Object.entries(files)) temp.write(`data/extensions/${name}.ts`, source)
  const runtime = createExtensionRuntime({ redraw() {} })
  await runtime.load(discoverExtensions({ dataDir: temp.dataDir, directory: temp.project }))
  return runtime
}

/** An owner that defines `weather:card` and a page that draws it, and a second extension that fills it. */
const OWNER = extension("weather", `
  api.defineSlot("weather:card", { label: "One weather card", maxRows: 3, actions: ["open"] })
  api.page("weather", { title: "Weather", render: (ctx) => api.drawSlot("weather:card", { city: "Lima" }, ctx) ?? [[{ text: "default card" }]] })
  globalThis.__draw = (width, height) => api.drawSlot("weather:card", { city: "Lima" }, { width, height })`)

test("an extension opens a new slot, another fills it, and the owner draws it with the size, theme and click regions", async () => {
  const runtime = await load({
    "a-owner": OWNER,
    "b-filler": extension("filler", `api.view("weather:card", (input) => [[{ text: "Weather in " + input.city + " " + input.width + "x" + input.height, action: "open", arg: "x" }], [{ text: "two" }], [{ text: "three" }], [{ text: "four" }]])`),
  })
  const draw = (globalThis as unknown as { __draw: (width: number, height: number) => { lines: Array<Array<{ text: string }>>; hits: unknown[] } | undefined }).__draw
  const drawn = draw(40, 10)!
  expect(drawn.lines).toHaveLength(3)
  expect(drawn.lines[0]![0]!.text).toBe("Weather in Lima 40x10")
  expect(drawn.hits).toEqual([{ row: 0, from: 0, to: 21, action: "open", arg: "x" }])
  expect(runtime.registrations().find((entry) => entry.name === "weather")!.renderers).toContain("defines:weather:card")
  expect(runtime.registrations().find((entry) => entry.name === "filler")!.renderers).toContain("view:weather:card")
  runtime.dispose()
})

test("a slot nobody fills draws nothing, so the owner's own default shows; an action outside the slot's set is a strike", async () => {
  const runtime = await load({
    "a-owner": OWNER,
    "b-bad": extension("bad", `api.view("weather:card", () => [[{ text: "x", action: "delete" }]])`),
  })
  const draw = (globalThis as unknown as { __draw: (width: number, height: number) => unknown }).__draw
  expect(draw(40, 10)).toBeUndefined()
  expect(runtime.views.status()[0]).toMatchObject({ slot: "weather:card", owner: "bad", strikes: 1 })
  runtime.dispose()
})

test("names are checked: a built-in or malformed name cannot be defined, a second definition of a name is reported, an unknown plain name is refused to a view", async () => {
  const runtime = await load({
    "a-first": extension("first", `api.defineSlot("shared:one", { label: "one" })`),
    "b-second": extension("second", `api.defineSlot("shared:one", { label: "two" })`),
    "c-bad": extension("bad", `api.defineSlot("sidebar:x", { label: "no" })`),
    "d-bad2": extension("bad2", `api.defineSlot("Footer", { label: "no" })`),
    "e-bad3": extension("bad3", `api.view("not-a-slot", () => undefined)`),
  })
  const messages = runtime.problems.map((problem) => problem.message)
  expect(messages.some((message) => message.includes("slot shared:one is already defined by another extension"))).toBe(true)
  expect(messages.some((message) => message.includes('slot name "sidebar:x"'))).toBe(true)
  expect(messages.some((message) => message.includes('slot name "Footer"'))).toBe(true)
  expect(messages.some((message) => message.includes('unknown view slot "not-a-slot"'))).toBe(true)
  runtime.dispose()
})
