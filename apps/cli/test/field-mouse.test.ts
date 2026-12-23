import { afterEach, describe, expect, test } from "bun:test"
import type { CommandReply } from "@mendcode/client"
import { appHarness, cleanTemps, conversation, ids, tempDir } from "./session-ui-harness"
import { b63Harness } from "./b63-fixtures"
import { b59Harness } from "./b59-harness"
import { gitApp, keys, settle } from "./git-page-helpers"
import { planHarness } from "./plan-review-harness"
import { createFieldMouse } from "../src/ui/app/field-mouse"
import type { AppContext } from "../src/ui/app/context"
import { createEditor } from "../src/view/editor"
import { messageRows } from "../src/view/git-commit-page"
import { AUTOSCROLL_MS } from "../src/ui/app/mouse-selection"
import { DEFAULT_TUI_PROFILE, writeTuiProfile } from "../src/view/tui-profile"

afterEach(cleanTemps)

type App = Pick<ReturnType<typeof appHarness>, "app" | "text" | "type" | "written" | "frames">
const press = (col: number, row: number) => `\x1b[<0;${col + 1};${row + 1}M`
const drag = (col: number, row: number) => `\x1b[<32;${col + 1};${row + 1}M`
const release = (col: number, row: number) => `\x1b[<0;${col + 1};${row + 1}m`
const wheel = (col: number, row: number, down: boolean) => `\x1b[<${down ? 65 : 64};${col + 1};${row + 1}M`
const copied = (h: App) => h.written.filter((data) => data.startsWith("\x1b]52;c;")).map((data) => Buffer.from(data.slice(7, -1), "base64").toString("utf8"))
const lit = (h: App) => h.frames.at(-1)!.flat().filter((span) => span.bg === "primary" && span.fg === "background").map((span) => span.text).join("")

/** The first cell of `needle` on screen. */
function find(h: App, needle: string) {
  const rows = h.text()
  const row = rows.findIndex((line) => line.includes(needle))
  expect(row, `${needle} is on screen:\n${rows.join("\n")}`).toBeGreaterThan(-1)
  return { row, col: rows[row]!.indexOf(needle) }
}

/** Drags from the first cell of `from` to the last cell of `to` and lets go. */
async function sweep(h: App, from: string, to = from) {
  const start = find(h, from)
  const at = find(h, to)
  const end = { row: at.row, col: at.col + to.length - 1 }
  await h.app.onKey(press(start.col, start.row))
  await h.app.onKey(drag(end.col, end.row))
  await h.type("")
  const shown = lit(h)
  await h.app.onKey(release(end.col, end.row))
  await h.type("")
  return shown
}

function padApp(options: { copyOnSelect?: boolean; note?: string; /** The side chat in the right panel, so its field stays on screen beside the pad. */ beside?: true } = {}) {
  const dataDir = tempDir()
  writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE, ...(options.copyOnSelect === undefined ? {} : { copyOnSelect: options.copyOnSelect }), ...(options.beside ? { rightSidebar: true, sidebarWidgets: [{ type: "sidechat", options: {} }] } : {}) } as typeof DEFAULT_TUI_PROFILE)
  const h = appHarness({ dataDir, ...(options.beside ? { width: 200 } : {}), directory: "/work/app", height: 30, reply(command) {
    if (command.type === "scratchpad.get") return { ok: true, result: { text: options.note ?? "" } } as unknown as CommandReply
    return command.type === "scratchpad.set" ? { ok: true } : undefined
  } })
  const chat = conversation(h.sessionId, h.app.onEvent)
  chat.exchange("hello", "an answer to read")
  return { ...h, chat }
}

/** The pad names the key that leaves it only while it has the keyboard. */
const editing = (h: App) => h.text().some((row) => row.includes("esc prompt"))

describe("the scratch pad", () => {
  const LONG = "one sentence that is long enough to wrap over several rows of the pad while it stays a single line of the note"

  test("a drag over wrapped rows copies the note's own text: no breaks from the wrap, no padding", async () => {
    const h = padApp({ note: `${LONG}\nlast` })
    await h.type("/scratch\r")
    const start = find(h, "one sentence")
    const end = find(h, "last")
    expect(end.row - start.row).toBeGreaterThan(1)
    await h.app.onKey(press(start.col, start.row))
    // Past the end of the last row: the blank cells after the text add nothing.
    await h.app.onKey(drag(end.col + 12, end.row))
    await h.type("")
    expect(lit(h)).toContain("one sentence")
    expect(copied(h)).toEqual([])
    await h.app.onKey(release(end.col + 12, end.row))
    await h.type("")
    expect(copied(h)).toEqual([`${LONG}\nlast`])
    expect(lit(h)).toBe("")
    // The pad is still being edited, with the cursor where the press put it.
    await h.type("X")
    find(h, "Xone sentence")
    expect(h.app.editor.text).toBe("")
  })

  test("a drag backwards takes the same text, and wide characters are taken whole", async () => {
    const h = padApp({ note: "ab 漢字 cd" })
    await h.type("/scratch\r")
    const { row, col } = find(h, "ab 漢字")
    await h.app.onKey(press(col + 6, row))
    await h.app.onKey(drag(col + 1, row))
    await h.app.onKey(release(col + 1, row))
    expect(copied(h)).toEqual(["b 漢字"])
  })

  test("the first press on a pad without the keyboard already starts the selection", async () => {
    const h = padApp({ note: "alpha beta\ngamma" })
    await h.type("\x14")
    expect(editing(h)).toBe(false)
    await sweep(h, "beta", "gamma")
    expect(copied(h)).toEqual(["beta\ngamma"])
    expect(editing(h)).toBe(true)
  })

  test("a drag held past the edge scrolls the pad and selects past the rows on screen", async () => {
    const lines = Array.from({ length: 30 }, (_, i) => `note line ${i}`)
    const h = padApp({ note: lines.join("\n") })
    await h.type("/scratch\r")
    const { row, col } = find(h, "note line 29")
    await h.app.onKey(press(col + 11, row))
    await h.app.onKey(drag(col, row - 12))
    await Bun.sleep(AUTOSCROLL_MS * 14)
    expect(h.text().some((line) => line.includes("note line 0"))).toBe(true)
    await h.app.onKey(release(col, row - 12))
    expect(copied(h)).toEqual([lines.join("\n")])
  })

  test("a double click copies a word, a triple click the whole line however it wraps", async () => {
    const h = padApp({ note: `${LONG}\nlast` })
    await h.type("/scratch\r")
    const { row, col } = find(h, "sentence")
    for (let i = 0; i < 3; i++) {
      await h.app.onKey(press(col + 2, row))
      await h.app.onKey(release(col + 2, row))
    }
    expect(copied(h)).toEqual(["sentence", LONG])
  })

  test("with copyOnSelect off the selection stays and ctrl+c copies it; without one ctrl+c still closes the pad", async () => {
    const h = padApp({ copyOnSelect: false, note: "alpha beta" })
    await h.type("/scratch\r")
    await sweep(h, "alpha")
    expect(copied(h)).toEqual([])
    expect(lit(h)).toBe("alpha")
    await h.type("\x03")
    expect(copied(h)).toEqual(["alpha"])
    expect(editing(h)).toBe(true)
    await h.type("\x03")
    expect(editing(h)).toBe(false)
  })

  test("text selected with shift and the arrows is copied by ctrl+c too", async () => {
    const h = padApp({ note: "alpha beta" })
    await h.type("/scratch\r")
    for (let i = 0; i < 4; i++) await h.app.onKey("\x1b[1;2D")
    await h.type("\x03")
    expect(copied(h)).toEqual(["beta"])
    expect(editing(h)).toBe(true)
  })

  test("the wheel over the pad scrolls the pad, and the chat behind it can still be selected", async () => {
    const h = padApp({ note: Array.from({ length: 30 }, (_, i) => `note line ${i}`).join("\n") })
    await h.type("/scratch\r")
    const { row, col } = find(h, "note line 29")
    for (let i = 0; i < 20; i++) await h.app.onKey(wheel(col, row, false))
    await h.type("")
    find(h, "note line 0")
    await sweep(h, "an answer to read")
    expect(copied(h)).toEqual(["an answer to read"])
    expect(editing(h)).toBe(true)
  })
})

describe("several boxes on one screen", () => {
  const draft = async (h: App) => { await h.type("/btw \r"); await h.type("draft words"); return find(h, "draft words") }

  test("a press on the side chat's field while the note is edited gives it the typing", async () => {
    const h = padApp({ note: "alpha beta", beside: true })
    await draft(h)
    await h.type("\x1b")
    await h.type("/scratch\r")
    expect(editing(h)).toBe(true)
    const at = find(h, "draft words")
    await h.app.onKey(press(at.col, at.row))
    await h.app.onKey(release(at.col, at.row))
    await h.type("X")
    find(h, "Xdraft words")
    find(h, "alpha beta")
    expect(editing(h)).toBe(false)
  })

  test("ctrl+c copies what was selected last, not what another box still shows selected", async () => {
    const h = padApp({ copyOnSelect: false, note: "alpha beta", beside: true })
    await draft(h)
    await sweep(h, "draft")
    await h.type("\x1b")
    await h.type("/scratch\r")
    await sweep(h, "beta")
    expect(lit(h)).toBe("beta")
    await h.type("\x03")
    expect(copied(h)).toEqual(["beta"])
    await sweep(h, "alpha")
    await sweep(h, "words")
    expect(lit(h)).toBe("words")
    await h.type("\x03")
    expect(copied(h).slice(1)).toEqual(["words"])
  })

  test("a note scrolled away from its cursor shows no caret, and shows it again when it is back", async () => {
    const h = padApp({ note: Array.from({ length: 30 }, (_, i) => `note line ${i}`).join("\n") })
    await h.type("/scratch\r")
    const { row, col } = find(h, "note line 29")
    expect(h.cursors.at(-1)).toEqual({ row, col: col + "note line 29".length })
    for (let i = 0; i < 20; i++) await h.app.onKey(wheel(col, row, false))
    await h.type("")
    expect(h.cursors.at(-1)).toBeUndefined()
    for (let i = 0; i < 20; i++) await h.app.onKey(wheel(col, row, true))
    await h.type("")
    expect(h.cursors.at(-1)).toEqual({ row, col: col + "note line 29".length })
  })
})

describe("the other boxes with an editor of their own", () => {
  test("a commit message", async () => {
    const app = await gitApp()
    await app.h.type("/git commit\r")
    await settle()
    await keys(app.h, "\t")
    await app.h.type("Add the guide\rBody text here")
    await sweep(app.h, "the guide", "Body text")
    expect(copied(app.h)).toEqual(["the guide\nBody text"])
    // The row with the cursor draws it as a block, which is not a cell of the text.
    await sweep(app.h, "Body")
    await sweep(app.h, "text here")
    expect(copied(app.h).slice(1)).toEqual(["Body", "text here"])
  })

  test("a plan's text and its comments", async () => {
    const h = await planHarness()
    await h.type("e")
    await sweep(h, "Keep queued work")
    expect(copied(h)).toEqual(["Keep queued work"])
    await h.type("\x1b")
    await h.type("c")
    await h.type("mind the retries")
    for (let i = 0; i < 7; i++) await h.app.onKey("\x1b[1;2D")
    await h.type("\x03")
    expect(copied(h).slice(1)).toEqual(["retries"])
    expect(h.text().join("\n")).toContain("Implementation comments")
  })

  test("the memory assistant's question", async () => {
    const h = b63Harness()
    await h.type("/memory\r")
    await h.type("t")
    await h.type("why these tools")
    expect(await sweep(h, "these tools")).toBe("these tools")
    expect(copied(h)).toEqual(["these tools"])
  })

  test("the side chat's field, longer than its row", async () => {
    const h = padApp()
    await h.type("/btw \r")
    const text = `start ${"word ".repeat(40)}finish`
    await h.type(text)
    await sweep(h, "finish")
    expect(copied(h)).toEqual(["finish"])
    const { row, col } = find(h, "finish")
    await h.app.onKey(press(col + 5, row))
    await h.app.onKey(drag(0, row))
    await Bun.sleep(AUTOSCROLL_MS * 8)
    await h.app.onKey(release(0, row))
    expect(copied(h)[1]!.length).toBeGreaterThan(100)
    expect(text.endsWith(copied(h)[1]!)).toBe(true)
    expect(h.app.editor.text).toBe("")
  })

  test("the export's file name", async () => {
    const h = padApp()
    await h.type("/export\r")
    const { row, col } = find(h, "session.md")
    await h.app.onKey(press(col, row))
    await h.app.onKey(drag(col + 6, row))
    await h.app.onKey(release(col + 6, row))
    expect(copied(h)).toEqual(["session"])
  })

  test("the follow-up written on the compaction page", async () => {
    const h = b59Harness(100, 30)
    h.begin()
    await h.type("/compaction\r")
    await h.app.onKey("e")
    await h.type("keep the tests\rand the docs")
    await sweep(h, "the tests", "and the docs")
    expect(copied(h)).toEqual(["the tests\nand the docs"])
  })

  test("a commit message's row keeps its last character under the mouse when the cursor's block pushes it", async () => {
    const editor = createEditor()
    editor.insert("abcdefghij")
    editor.moveTo(3)
    const state = { drawnRows: messageRows(editor, 11, 1, true, ""), tuiProfile: DEFAULT_TUI_PROFILE } as Record<string, unknown>
    const fields = createFieldMouse({ state, now: () => 0, requestFrame() {}, copyText() {} } as unknown as AppContext, () => {})
    expect(state.drawnRows).toMatchObject([[{ text: "abc" }, { text: "█" }, { text: "defghij" }]])
    expect(fields.onMouse(press(10, 0), undefined)).toBe(true)
    expect(editor.cursorOffset).toBe(9)
  })

  test("a long answer to a question takes only the presses on the rows it shows", async () => {
    const h = padApp()
    const turnId = ids("turn"), requestId = ids("request")
    h.chat.emit({ type: "turn.started", turnId, queueId: ids("queue") })
    h.chat.emit({ type: "server.request", requestId, turnId, kind: "question", title: "Images", detail: "How?", options: [{ label: "One" }, { label: "Two" }] })
    h.app.render()
    await h.type("3")
    await h.type(`${"filler ".repeat(500)}the end`)
    const end = find(h, "the end")
    const shown = h.text().findIndex((line) => line.includes("filler"))
    expect(shown).toBeGreaterThan(2)
    await h.app.onKey(press(end.col, shown - 2))
    await h.app.onKey(release(end.col, shown - 2))
    await h.type("Z")
    find(h, "the endZ")
  })

  test("the answer typed to a question", async () => {
    const h = padApp()
    const turnId = ids("turn"), requestId = ids("request")
    h.chat.emit({ type: "turn.started", turnId, queueId: ids("queue") })
    h.chat.emit({ type: "server.request", requestId, turnId, kind: "question", title: "Images", detail: "How?", options: [{ label: "One" }, { label: "Two" }] })
    h.app.render()
    await h.type("3")
    await h.type("my own answer")
    expect(h.text().join("\n")).toContain("How?")
    expect(await sweep(h, "own answer")).toBe("own answer")
    expect(copied(h)).toEqual(["own answer"])
  })
})
