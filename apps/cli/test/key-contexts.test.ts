import { afterEach, describe, expect, test } from "bun:test"
import { writeFileSync } from "node:fs"
import path from "node:path"
import { buildBindings, parseKeybindings } from "../src/extensions/keybindings"
import { mouseGesture } from "../src/ui/mouse-gestures"
import { appHarness, scratch } from "./extensions-harness"

const made: Array<ReturnType<typeof scratch>> = []
afterEach(() => { for (const item of made.splice(0)) item.cleanup() })

async function withFile(file: unknown) {
  const layout = scratch()
  made.push(layout)
  writeFileSync(path.join(layout.dataDir, "keybindings.json"), JSON.stringify(file))
  const h = await appHarness({ dataDir: layout.dataDir, directory: layout.project, reply: (command) => command.type === "changes.query" ? { ok: true, result: { root: layout.project, files: [], omittedFiles: 0 } } : undefined })
  await h.start({ onboarded: true })
  return h
}

describe("keybindings.json contexts and mouse", () => {
  test("a context maps a key to an action, another key or nothing; bad names, keys and actions are reported", () => {
    const parsed = parseKeybindings(JSON.stringify({
      contexts: { chat: { f7: "help", y: "key:z", x: null, "ctrl+x": "help" }, "page:board": { j: "key:down" }, nowhere: { a: "help" }, file: { f8: "no.such" } },
      mouse: { "wheel-right": "help", "double-tap": "help", "right-click": "nope" },
    }))
    expect(parsed.contexts?.map((entry) => [entry.context, entry.spec, entry.entry.kind])).toEqual([["chat", "f7", "action"], ["chat", "y", "key"], ["chat", "x", "ignore"], ["page:board", "j", "key"]])
    expect(parsed.mouse).toEqual([{ gesture: "wheel-right", action: "help" }])
    expect(parsed.problems.join("\n")).toMatch(/unknown context "nowhere"/)
    expect(parsed.problems.join("\n")).toMatch(/ctrl\+x is reserved|ctrl\+x/)
    expect(parsed.problems.join("\n")).toMatch(/unknown action "no.such"/)
    expect(parsed.problems.join("\n")).toMatch(/unknown mouse gesture "double-tap"/)
    expect(parsed.problems.join("\n")).toMatch(/unknown action "nope" for right-click/)
  })

  test("a file without contexts or mouse builds bindings with neither", () => {
    const { bindings } = buildBindings({ file: parseKeybindings(JSON.stringify({ "ctrl+g": "help" })).entries })
    expect(bindings.contexts).toBeUndefined()
    expect(bindings.mouse).toBeUndefined()
  })

  test("a mouse report is a gesture only for a press of the right or middle button, a sideways wheel step or the top and last rows", () => {
    const screen = { height: 30 }
    expect(mouseGesture("\x1b[<2;5;5M", screen)).toBe("right-click")
    expect(mouseGesture("\x1b[<2;5;5m", screen)).toBeUndefined()
    expect(mouseGesture("\x1b[<1;5;5M", screen)).toBe("middle-click")
    expect(mouseGesture("\x1b[<66;5;5M", screen)).toBe("wheel-left")
    expect(mouseGesture("\x1b[<67;5;5M", screen)).toBe("wheel-right")
    expect(mouseGesture("\x1b[<64;5;5M", screen)).toBeUndefined()
    expect(mouseGesture("\x1b[<0;5;1M", screen)).toBe("click:topbar")
    expect(mouseGesture("\x1b[<0;5;30M", screen)).toBe("click:footer")
    expect(mouseGesture("\x1b[<0;5;10M", screen)).toBeUndefined()
    expect(mouseGesture("\x1b[<34;5;10M", screen)).toBeUndefined()
  })

  test("in the chat a context key runs its action, becomes another key or is swallowed", async () => {
    const h = await withFile({ contexts: { chat: { f7: "help", y: "key:z", x: null } } })
    await h.key("y")
    await h.key("x")
    for (const key of "a~~") await h.key(key)
    // The marks tell what was typed from a temporary folder's random name.
    expect(h.text()).toContain("za~~")
    await h.key("\x1b[18~")
    expect(h.app.page).toBe("help")
  })

  test("the palette owns its keys: a chat context that swallows x or remaps Enter does nothing there", async () => {
    const h = await withFile({ "ctrl+g": "palette", contexts: { chat: { q: null, enter: "help" } } })
    await h.key("\x07")
    await h.key("q")
    await h.key("z")
    h.app.render()
    // The palette's query took the swallowed key: "qz", not "z".
    expect(h.text()).toContain("qz")
    await h.key("\r")
    expect(h.app.page).not.toBe("help")
  })

  test("a context of another page does not act in the chat", async () => {
    const h = await withFile({ contexts: { changes: { y: "key:z" }, "page:board": { y: "key:z" } } })
    await h.key("y")
    expect(h.text()).toContain("y")
    expect(h.text()).not.toMatch(/> ?z/)
  })

  test("the Changes page's keys can be remapped: a key that is q there closes the page", async () => {
    const h = await withFile({ contexts: { changes: { w: "key:q" } } })
    await h.type("/changes")
    await h.key("\r")
    expect(h.app.page).toBe("changes")
    await h.key("w")
    expect(h.app.page).toBe("chat")
  })

  test("a bound mouse gesture runs its action; an unbound one keeps doing what it did", async () => {
    const h = await withFile({ mouse: { "wheel-right": "help", "middle-click": "help" } })
    await h.key("\x1b[<66;10;5M")
    expect(h.app.page).toBe("chat")
    await h.key("\x1b[<67;10;5M")
    expect(h.app.page).toBe("help")
  })
})
