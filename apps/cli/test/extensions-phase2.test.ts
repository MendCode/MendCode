import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createIdFactory } from "@mendcode/protocol"
import { toolDataOf } from "../src/view/tool-card-data"
import { glyphOf } from "../src/view/tool-frame"
import { DEFAULT_TOOL_DESIGN, parseToolDesign } from "../src/view/tool-design"
import { reasoningBlock, reasoningLabelOf } from "../src/view/chat-blocks"
import { cleanOptionColors, recolorOptions } from "../src/view/option-colors"
import { scaffoldToolDesign, toolDesignStarter } from "../src/tool-design-scaffold"
import { parseToolDesignCommand, runToolDesignCommand } from "../src/view-args"
import { glyphs } from "../src/ui/theme"
import { normalizeTuiProfile } from "../src/view/tui-profile"
import { appHarness, extension, scratch } from "./extensions-harness"

/** Open platform, phase 2, batch 1: tool-design glyphs, typed tool data, reasoning label, option colours, working.after, tool-design scaffold. */

const ids = createIdFactory()
const temporary: Array<ReturnType<typeof scratch>> = []
const folders: string[] = []
afterEach(() => {
  for (const temp of temporary.splice(0)) temp.cleanup()
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

async function app(body: string, options: { width?: number } = {}) {
  const temp = scratch()
  temporary.push(temp)
  temp.write("data/extensions/look.ts", extension("look", body))
  const h = await appHarness({ dataDir: temp.dataDir, directory: temp.project, ...(options.width ? { width: options.width } : {}) })
  await h.start({ onboarded: true } as never)
  return { h, temp }
}

describe("tool design glyphs", () => {
  test("a design's glyph for a kind wins over the built-in one, in both modes, and other kinds keep theirs", () => {
    const parsed = parseToolDesign("mine", { glyphs: { read: ["R", "r"], shell: "S" } })
    expect("design" in parsed).toBe(true)
    const design = (parsed as { design: typeof DEFAULT_TOOL_DESIGN }).design
    expect(glyphOf({ name: "read", ascii: false, glyphs: design.glyphs })).toBe("R")
    expect(glyphOf({ name: "read", ascii: true, glyphs: design.glyphs })).toBe("r")
    expect(glyphOf({ name: "shell", ascii: true, glyphs: design.glyphs })).toBe("S")
    expect(glyphOf({ name: "grep", ascii: false, glyphs: design.glyphs })).toBe("⌕")
    expect(glyphOf({ name: "mcp__x__y", ascii: false, glyphs: design.glyphs })).toBe("⊙")
    expect(DEFAULT_TOOL_DESIGN.glyphs).toEqual({})
  })

  test("a bad glyph, a bad kind name or a non-object is a problem and the design is not used", () => {
    expect(parseToolDesign("mine", { glyphs: { read: "too wide" } })).toHaveProperty("problem")
    expect(parseToolDesign("mine", { glyphs: { "bad kind!": "x" } })).toHaveProperty("problem")
    expect(parseToolDesign("mine", { glyphs: ["x"] })).toHaveProperty("problem")
    expect(parseToolDesign("mine", { glyphs: { mcp__srv__tool: ["◆", "o"] } })).toHaveProperty("design")
  })
})

describe("typed tool data", () => {
  test("each known kind reports only the fields the tool put in meta, typed", () => {
    expect(toolDataOf({ kind: "grep", meta: { matches: 12 }, pattern: "todo" })).toEqual({ kind: "grep", pattern: "todo", matches: 12 })
    expect(toolDataOf({ kind: "glob", meta: { matches: 0, partial: true, entries: 900 }, pattern: "**/*.ts" })).toEqual({ kind: "glob", pattern: "**/*.ts", matches: 0, partial: true, entries: 900 })
    expect(toolDataOf({ kind: "read", meta: { path: "/a/b.ts", lines: 40 } })).toEqual({ kind: "read", path: "/a/b.ts", lines: 40 })
    expect(toolDataOf({ kind: "read", meta: { path: "/a", entries: 20, total: 50 } })).toEqual({ kind: "read", path: "/a", entries: 20, total: 50 })
    expect(toolDataOf({ kind: "webfetch", meta: { status: 404, contentType: "text/html", bytes: 10, finalUrl: "https://x.dev/" } })).toEqual({ kind: "web", status: 404, contentType: "text/html", bytes: 10, finalUrl: "https://x.dev/" })
    expect(toolDataOf({ kind: "web_search", meta: { provider: "chatgpt", results: 5 } })).toEqual({ kind: "search", provider: "chatgpt", results: 5 })
    expect(toolDataOf({ kind: "shell", meta: { exitCode: 2, durationMs: 40, timedOut: false } })).toEqual({ kind: "shell", exitCode: 2, durationMs: 40 })
    expect(toolDataOf({ kind: "edit", meta: { path: "/a", replacements: 3 } })).toEqual({ kind: "edit", path: "/a", replacements: 3 })
  })

  test("a wrong-typed value is left out, and other kinds or no meta have no data", () => {
    expect(toolDataOf({ kind: "grep", meta: { matches: "many" } })).toEqual({ kind: "grep", matches: 0 })
    expect(toolDataOf({ kind: "read", meta: { path: 5, lines: Number.NaN } })).toEqual({ kind: "read" })
    expect(toolDataOf({ kind: "custom__x", meta: { a: 1 } })).toBeUndefined()
    expect(toolDataOf({ kind: "grep", meta: undefined })).toBeUndefined()
  })

  test("a tool.card view receives the typed data of the call", async () => {
    const { h } = await app(`api.view("tool.card", (m) => m.kind === "grep" && m.data ? [[{ text: "GREP:" + m.data.matches + ":" + m.data.pattern }]] : undefined)`)
    h.tool("grep: needle", "a.ts:1:needle", "ok", undefined, { matches: 7 })
    expect(h.text()).toContain("GREP:7:")
  })
})

describe("reasoning label", () => {
  test("the setting is one word, a running|done pair or empty for the defaults", () => {
    expect(reasoningLabelOf("")).toEqual({ running: "Thinking", done: "Thought" })
    expect(reasoningLabelOf("Pondering")).toEqual({ running: "Pondering", done: "Pondering" })
    expect(reasoningLabelOf("Pondering | Pondered")).toEqual({ running: "Pondering", done: "Pondered" })
    expect(reasoningLabelOf("Pondering|")).toEqual({ running: "Pondering", done: "Pondering" })
  })

  test("the block heads with the label and the profile keeps it within 40 characters", () => {
    const rows = (running: boolean) => reasoningBlock({ text: "step one", running, width: 60, rows: 4, glyphs: glyphs(false), oneLine: false, label: reasoningLabelOf("Pondering|Pondered") }).map((row) => row.map((span) => span.text).join(""))
    expect(rows(true)[0]).toContain("Pondering")
    expect(rows(false)[0]).toContain("Pondered")
    expect(normalizeTuiProfile({ reasoningLabel: "x".repeat(80) }).reasoningLabel).toHaveLength(40)
    expect(normalizeTuiProfile({}).reasoningLabel).toBe("")
  })
})

describe("option colours of approval and question", () => {
  test("only role-to-role or role-to-hex entries are kept, at most 16", () => {
    const isRole = (name: string) => ["element", "panel", "primary", "text", "muted"].includes(name)
    expect(cleanOptionColors({ element: "primary", panel: "#102030", nope: "text", muted: "nope", text: 4 }, isRole)).toEqual({ element: "primary", panel: "#102030" })
    expect(cleanOptionColors([], isRole)).toBeUndefined()
    expect(cleanOptionColors({ nope: "x" }, isRole)).toBeUndefined()
  })

  test("a mapping recolours roles, keeps text, and leaves a span whose colour would vanish into its background", () => {
    const rows = [[{ text: " 1  ", fg: "muted" as const, bg: "element" as const }, { text: "Allow once", fg: "text" as const, bg: "element" as const }]]
    const out = recolorOptions(rows, { element: "primary", muted: "#445566" })
    expect(out[0]!.map((span) => span.text)).toEqual([" 1  ", "Allow once"])
    expect(out[0]![0]).toMatchObject({ bg: "primary", fgHex: "#445566" })
    expect(out[0]![0]!.fg).toBeUndefined()
    // text on `primary` is fine; mapping text to the background's own role is refused.
    expect(recolorOptions(rows, { text: "element" })[0]![1]).toBe(rows[0]![1]!)
    expect(recolorOptions(rows, undefined)).toBe(rows)
  })

  test("an approval view's optionColors recolour the terminal's option block and nothing else changes", async () => {
    const { h } = await app(`api.view("approval", () => [[{ text: "ASK", fg: "element" }], [{ text: "{options}" }]], { optionColors: { element: "#112233", muted: "success" } })`)
    const turnId = ids("turn")
    h.event({ type: "turn.started", turnId, queueId: ids("queue") })
    h.event({ type: "server.request", requestId: ids("request"), turnId, kind: "approval", title: "shell", detail: "ls", tool: "shell", permission: "execute" })
    h.app.render()
    const frame = h.frames.at(-1)!
    const row = frame.find((spans) => spans.some((span) => span.text.includes("Allow once")))!
    expect(row.some((span) => span.bgHex === "#112233")).toBe(true)
    expect(row.some((span) => span.fg === "success")).toBe(true)
    expect(h.text()).toContain("Reject")
    // The view's own row keeps the role it asked for: the mapping is for the terminal's block only.
    expect(frame.find((spans) => spans.some((span) => span.text === "ASK"))!.find((span) => span.text === "ASK")!.fg).toBe("element")
    const once = h.text().split("\n").findIndex((line) => line.includes("Allow once"))
    await h.key(`\x1b[<0;12;${once + 1}M`)
    expect(h.sent.filter((command) => command.type === "request.resolve")).toHaveLength(1)
  })
})

describe("working.after", () => {
  test("an extension's row is added to the end of the working row, within the width", async () => {
    const { h } = await app(`api.slot("working.after", () => [[{ text: "BUILD 3/9", fg: "success" }]])`, { width: 100 })
    h.message("question", "answer")
    h.working()
    const row = h.rows().find((line) => line.includes("BUILD 3/9"))!
    expect(row).toBeDefined()
    expect(row.indexOf("BUILD 3/9")).toBeGreaterThan(row.search(/\S/) + 6)
    expect(Math.max(...h.rows().map((line) => [...line].length))).toBeLessThanOrEqual(100)
  })

  test("with no room left nothing is added and the built-in row is untouched", async () => {
    const { h } = await app(`api.slot("working.after", () => [[{ text: "BUILD 3/9" }]])`, { width: 20 })
    h.message("question", "answer")
    h.working()
    expect(h.rows().some((line) => line.includes("BUILD 3/9"))).toBe(false)
  })
})

describe("mendcode tool-design scaffold", () => {
  const dataDir = () => {
    const folder = mkdtempSync(path.join(tmpdir(), "mc-design-"))
    folders.push(folder)
    return folder
  }

  test("the starter is a complete design the parser accepts, equal to the default look", () => {
    const parsed = parseToolDesign("mine", JSON.parse(toolDesignStarter("mine")))
    expect(parsed).toHaveProperty("design")
    const design = (parsed as { design: typeof DEFAULT_TOOL_DESIGN }).design
    expect(design.header).toEqual(DEFAULT_TOOL_DESIGN.header)
    expect(design.rail).toEqual(DEFAULT_TOOL_DESIGN.rail)
    expect(design.diff).toEqual(DEFAULT_TOOL_DESIGN.diff)
    expect(design.colors).toEqual(DEFAULT_TOOL_DESIGN.colors)
  })

  test("it writes tool-designs/<name>.json, never replaces a file without --force and refuses a bad name", () => {
    const dir = dataDir()
    const first = scaffoldToolDesign({ dataDir: dir, name: "mine" })
    expect(first).toEqual({ ok: true, file: path.join(dir, "tool-designs", "mine.json") })
    expect(JSON.parse(readFileSync(path.join(dir, "tool-designs", "mine.json"), "utf8")).label).toBe("mine")
    expect(scaffoldToolDesign({ dataDir: dir, name: "mine" })).toMatchObject({ ok: false })
    expect(scaffoldToolDesign({ dataDir: dir, name: "mine", force: true })).toMatchObject({ ok: true })
    expect(scaffoldToolDesign({ dataDir: dir, name: "../x" })).toMatchObject({ ok: false })
    expect(existsSync(path.join(dir, "x.json"))).toBe(false)
  })

  test("the command parses its words and flags, and runs", async () => {
    expect(parseToolDesignCommand(["tool-design", "scaffold", "mine", "--force"])).toMatchObject({ name: "mine", force: true })
    expect(parseToolDesignCommand(["tool-design", "scaffold"])).toMatchObject({ error: "tool-design scaffold needs one name" })
    expect(parseToolDesignCommand(["tool-design", "scaffold", "a", "--nope"])).toMatchObject({ error: "unknown flag --nope" })
    expect(parseToolDesignCommand(["tool-design", "list"])).toBeUndefined()
    expect(parseToolDesignCommand(["fix", "the", "tool-design"])).toBeUndefined()
    const dir = dataDir()
    let out = ""
    let err = ""
    const io = { dataDir: dir, out: { write: (text: string) => (out += text) }, err: { write: (text: string) => (err += text) } }
    expect(await runToolDesignCommand(parseToolDesignCommand(["tool-design", "scaffold", "mine"])!, io)).toBe(0)
    expect(out).toContain(path.join(dir, "tool-designs", "mine.json"))
    expect(await runToolDesignCommand(parseToolDesignCommand(["tool-design", "scaffold", "mine"])!, io)).toBe(1)
    expect(err).toContain("exists")
  })
})

describe("prompt.body", () => {
  test("a view restyles the typed text row by row; the text, the cursor and the keys stay the terminal's", async () => {
    const { h } = await app(`api.view("prompt.body", (m) => m.rows.map((row) => row.text.startsWith("/") ? [{ text: row.text.slice(0, 1), fg: "success", bold: true }, { text: row.text.slice(1), fg: "warning" }] : [{ text: row.text }]))`)
    await h.type("/help me")
    const row = h.frames.at(-1)!.find((spans) => spans.some((span) => span.text === "/" && span.fg === "success"))!
    expect(row).toBeDefined()
    expect(row.find((span) => span.text === "help me")!.fg).toBe("warning")
    expect(h.text()).toContain("/help me")
    await h.type(" now")
    expect(h.text()).toContain("/help me now")
  })

  test("a view that changes the text is invalid output: the built-in draws and the view takes a strike", async () => {
    const { h } = await app(`api.view("prompt.body", (m) => m.rows.map((row) => [{ text: row.text.toUpperCase() + "!" }]))`)
    await h.type("hello")
    expect(h.text()).toContain("hello")
    expect(h.text()).not.toContain("HELLO!")
  })

  test("its input has the rows, the cursor and the totals", async () => {
    const { h } = await app(`globalThis.__body = []; api.view("prompt.body", (m) => { globalThis.__body.push({ rows: m.rows.map((r) => r.text), cursor: m.cursor, first: m.first, total: m.total, shell: m.shell }); return undefined })`)
    await h.type("abc")
    const seen = (globalThis as unknown as { __body: Array<{ rows: string[]; cursor: { row: number; col: number }; first: number; total: number; shell: boolean }> }).__body.at(-1)!
    expect(seen).toEqual({ rows: ["abc"], cursor: { row: 0, col: 3 }, first: 0, total: 1, shell: false })
  })
})

describe("transcript slot", () => {
  test("hide leaves blocks out, before adds rows above one, order moves blocks; the built-in rows of a block are untouched", async () => {
    const { h } = await app(`api.view("transcript", (m) => {
      const users = m.items.filter((item) => item.kind === "user")
      const tools = m.items.filter((item) => item.kind === "tool")
      return { hide: tools.map((item) => item.itemId), before: { [users[0].itemId]: [[{ text: "== FIRST ==", fg: "warning" }]] } }
    })`)
    h.message("question one", "answer one")
    h.tool("read: a.ts", "     1\tconst a = 1")
    const text = h.text()
    expect(text).toContain("== FIRST ==")
    expect(text).toContain("question one")
    expect(text).toContain("answer one")
    expect(text).not.toContain("a.ts")
    expect(text.indexOf("== FIRST ==")).toBeLessThan(text.indexOf("question one"))
  })

  test("order puts blocks in the order asked for, and the rest follow", async () => {
    const { h } = await app(`api.view("transcript", (m) => {
      const assistant = m.items.find((item) => item.kind === "assistant")
      const user = m.items.find((item) => item.kind === "user")
      return assistant && user ? { order: [assistant.itemId, user.itemId] } : undefined
    })`)
    h.message("the question", "the answer")
    const text = h.text()
    expect(text.indexOf("the answer")).toBeGreaterThan(-1)
    expect(text.indexOf("the answer")).toBeLessThan(text.indexOf("the question"))
  })

  test("a plan with too many rows in a separator is invalid: the transcript stays as it was", async () => {
    const { h } = await app(`api.view("transcript", (m) => ({ before: { [m.items[0].itemId]: [[{ text: "A" }], [{ text: "B" }], [{ text: "C" }], [{ text: "D-TOO-MANY" }]] } }))`)
    h.message("question", "answer")
    expect(h.text()).toContain("question")
    expect(h.text()).not.toContain("D-TOO-MANY")
  })

  test("a block that is still running is never hidden or moved", async () => {
    const { h } = await app(`api.view("transcript", (m) => ({ hide: m.items.map((item) => item.itemId) }))`)
    const turnId = ids("turn")
    h.event({ type: "turn.started", turnId, queueId: ids("queue") })
    const item = ids("item")
    h.event({ type: "item.started", turnId, itemId: item, kind: "agent_message" })
    h.event({ type: "item.delta", itemId: item, text: "streaming now" } as never)
    h.app.render()
    expect(h.text()).toContain("streaming now")
  })
})

test("a late event of a block a transcript view left out changes no other block", async () => {
  const { h } = await app(`api.view("transcript", (m) => ({ hide: m.items.filter((item) => item.kind === "tool").map((item) => item.itemId) }))`)
  const turnId = ids("turn")
  h.event({ type: "turn.started", turnId, queueId: ids("queue") })
  const hidden = ids("item")
  h.event({ type: "item.started", turnId, itemId: hidden, kind: "tool_call", meta: { tool: "shell: ls" } } as never)
  h.event({ type: "item.completed", itemId: hidden, status: "ok", text: "listed" } as never)
  const answer = ids("item")
  h.event({ type: "item.started", turnId, itemId: answer, kind: "agent_message" })
  h.event({ type: "item.delta", itemId: answer, text: "the answer" } as never)
  h.event({ type: "item.delta", itemId: hidden, text: " STRAY OUTPUT" } as never)
  h.app.render()
  expect(h.text()).toContain("the answer")
  expect(h.text()).not.toContain("STRAY")
})
