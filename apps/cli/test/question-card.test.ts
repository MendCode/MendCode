import { afterEach, describe, expect, test } from "bun:test"
import type { QuestionInfo } from "@mendcode/protocol"
import { appHarness, cleanTemps, conversation, ids, tempDir, type HarnessOptions } from "./session-ui-harness"
import { textWidth } from "../src/view/wrap"

afterEach(cleanTemps)

const LONG = "Codex makes the 14 slides with image_gen from prompts/slides.md and saves them in images/, then the deck is built here with those pictures."
const OPTIONS = [
  { label: "Generate in Codex (Recommended)", description: LONG },
  { label: "Run image_gen.py here", description: "Needs OPENAI_API_KEY in the environment." },
  { label: "Native shapes" },
]

/** A Claude-style pending question: the running AskUserQuestion call, then the request (a single question, or a batch). */
function asking(options: { width?: number; height?: number; questions?: QuestionInfo[]; draft?: string; reply?: HarnessOptions["reply"]; profile?: HarnessOptions["profile"] } = {}) {
  const h = appHarness({ width: options.width ?? 80, height: options.height ?? 40, dataDir: tempDir(), directory: "/work/project", mode: "balanced", tuiControl: true, ...(options.reply ? { reply: options.reply } : {}), ...(options.profile ? { profile: options.profile } : {}) })
  h.app.applySettings({ onboarded: true })
  const chat = conversation(h.sessionId, h.app.onEvent)
  chat.exchange("Build the deck", "Making the slides first.")
  if (options.draft) h.app.editor.insert(options.draft)
  const turnId = ids("turn"), itemId = ids("item"), requestId = ids("request")
  chat.emit({ type: "turn.started", turnId, queueId: ids("queue") })
  chat.emit({ type: "item.started", turnId, itemId, kind: "tool_call", meta: { tool: "AskUserQuestion" } })
  if (options.questions) chat.emit({ type: "server.request", requestId, turnId, kind: "question", title: `Asked ${options.questions.length} questions`, detail: "", questions: options.questions })
  else chat.emit({ type: "server.request", requestId, turnId, kind: "question", title: "Images", detail: "Claude Code has no image_gen tool. How do we make the slides?", options: OPTIONS })
  chat.emit({ type: "foreground.state", state: "waiting_approval", turnId })
  h.app.render()
  const resolved = () => h.sentOf("request.resolve").map((command) => (command as { decision: unknown }).decision)
  return { ...h, chat, turnId, itemId, requestId, resolved }
}

const rowOf = (rows: string[], needle: string) => rows.findIndex((row) => row.includes(needle))

describe("question card", () => {
  test("long option descriptions wrap in full under their option at every width, never cut with an ellipsis", async () => {
    for (const width of [60, 80, 120, 200]) {
      const h = asking({ width })
      const rows = h.text()
      const words = rows.join(" ").replace(/[│┃]/g, " ").replace(/\s+/g, " ")
      expect(words).toContain("then the deck is built here with those pictures.")
      expect(rows.some((row) => row.includes("…"))).toBe(false)
      expect(rows.every((row) => textWidth(row) <= width)).toBe(true)
      // Continuation rows hang under the label, past the number.
      const label = rowOf(rows, "1. Generate in Codex")
      expect(rows[label + 1]!.indexOf("Codex makes")).toBe(rows[label]!.indexOf("Generate"))
      await h.app.onKey("\x1b")
    }
  })

  test("one waiting line at most: no waiting header, no working row, and the asking tool row hides until the answer", async () => {
    const h = asking()
    const shown = h.text().join("\n")
    expect(shown).not.toMatch(/waiting for answer/i)
    expect(shown).not.toContain("AskUserQuestion")
    expect(shown).toContain("Images")
    await h.app.onKey("2")
    expect(h.resolved()).toEqual([{ kind: "answer", text: "Run image_gen.py here" }])
    h.chat.emit({ type: "server.request.resolved", requestId: h.requestId, resolution: "answered" })
    h.chat.emit({ type: "item.completed", itemId: h.itemId, status: "ok", text: "Run image_gen.py here" })
    h.app.render()
    expect(h.text().join("\n")).toContain("AskUserQuestion")
    // The prompt is back once the card is gone.
    expect(h.text().some((row) => row.includes("❭"))).toBe(true)
  })

  test("choosing Type your own answer turns the row into a field: the caret is there, typing goes there, Enter sends it", async () => {
    const h = asking({ width: 80 })
    await h.app.onKey("4")
    let rows = h.text()
    const field = rowOf(rows, "4. Type your own answer")
    expect(rows[field]).toContain("› 4. ")
    expect(h.cursors.at(-1)).toEqual({ row: field, col: rows[field]!.indexOf("Type your own answer") })
    expect(rows.join("\n")).toContain("enter send · esc back")
    await h.type("Use Gemini 4 instead")
    rows = h.text()
    const typed = rowOf(rows, "› 4. Use Gemini 4 instead")
    expect(typed).toBeGreaterThan(0)
    expect(h.cursors.at(-1)).toEqual({ row: typed, col: rows[typed]!.indexOf("Use Gemini") + "Use Gemini 4 instead".length })
    // Nothing went into a prompt: there is none on screen while the card waits.
    expect(rows.some((row) => row.includes("❭"))).toBe(false)
    await h.app.onKey("\r")
    expect(h.resolved()).toEqual([{ kind: "answer", text: "Use Gemini 4 instead" }])
  })

  test("a long answer of one's own wraps inside the field and the caret follows it", async () => {
    const h = asking({ width: 60 })
    await h.app.onKey("4")
    await h.type("Generate them with the Gemini image model and keep the existing prompts file as it is")
    const rows = h.text()
    const first = rowOf(rows, "› 4. Generate them")
    expect(rows[first + 1]!.trim().length).toBeGreaterThan(0)
    expect(h.cursors.at(-1)!.row).toBeGreaterThan(first)
    expect(rows.every((row) => textWidth(row) <= 60)).toBe(true)
  })

  test("Esc in the field goes back to the list without answering; the next Esc dismisses the question", async () => {
    const h = asking()
    await h.app.onKey("\x1b[A")
    await h.app.onKey("\r")
    await h.type("draft")
    await h.app.onKey("\x1b")
    expect(h.resolved()).toEqual([])
    const rows = h.text()
    expect(rows.join("\n")).toContain("4. Type your own answer")
    expect(rows.join("\n")).not.toContain("draft")
    expect(rows.join("\n")).toContain("↑↓ select · enter confirm · esc dismiss")
    await h.app.onKey("\x1b")
    expect(h.resolved()).toEqual([{ kind: "deny" }])
  })

  test("text typed in the list starts the answer of one's own; ↑ from an empty field steps back into the list", async () => {
    const h = asking()
    await h.type("x")
    expect(h.text().join("\n")).toContain("› 4. x")
    await h.app.onKey("\x7f")
    await h.app.onKey("\x1b[A")
    expect(h.text().join("\n")).toContain("› 3. Native shapes")
    expect(h.resolved()).toEqual([])
  })

  test("a multiple choice ticks with space and sends the ticked labels in option order with Enter", async () => {
    const h = asking({ questions: [{ header: "Formats", question: "Which formats besides PPTX?", options: [{ label: "PDF" }, { label: "PNG" }, { label: "SVG" }], multiple: true }] })
    expect(h.text().join("\n")).toContain("space toggle · enter send")
    await h.app.onKey("3")
    await h.app.onKey("1")
    await h.app.onKey("\r")
    expect(h.resolved()).toEqual([{ kind: "answer", text: "PDF, SVG", answers: [["PDF", "SVG"]] }])
  })

  test("a batch shows tabs; a free-text question opens with its field ready and Tab keeps the text", async () => {
    const h = asking({ questions: [
      { header: "Images", question: "How do we make the slides?", options: OPTIONS },
      { header: "Notes", question: "Anything to keep?", options: [] },
    ] })
    expect(h.text().join("\n")).toContain("Images")
    expect(h.text().join("\n")).toContain("Confirm")
    await h.app.onKey("1")
    // The second question has no options: the field is open, and the caret is in it.
    expect(h.text().join("\n")).toContain("enter save · tab next · esc back")
    await h.type("keep the fonts")
    await h.app.onKey("\t")
    expect(h.text().join("\n")).toContain("Notes: keep the fonts")
    await h.app.onKey("\r")
    expect(h.resolved()).toEqual([{ kind: "answer", text: "Generate in Codex (Recommended)\nkeep the fonts", answers: [["Generate in Codex (Recommended)"], ["keep the fonts"]] }])
  })

  test("a prompt draft typed before the question waits while the card holds the editor, then comes back", async () => {
    const h = asking({ draft: "half a thought" })
    expect(h.text().join("\n")).not.toContain("half a thought")
    await h.app.onKey("1")
    h.chat.emit({ type: "server.request.resolved", requestId: h.requestId, resolution: "answered" })
    h.app.render()
    expect(h.app.editor.text).toBe("half a thought")
  })
})

describe("a question that arrives while the person is typing", () => {
  /** A chat where "half a thought" was typed key by key at `clock.t`, then the question arrives. */
  async function askingMidSentence(clock: { t: number }, typed: string) {
    const h = appHarness({ width: 80, height: 40, dataDir: tempDir(), directory: "/work/project", mode: "balanced", now: () => clock.t })
    h.app.applySettings({ onboarded: true })
    const chat = conversation(h.sessionId, h.app.onEvent)
    chat.exchange("Build the deck", "Making the slides first.")
    for (const key of typed) await h.type(key)
    const turnId = ids("turn"), requestId = ids("request")
    chat.emit({ type: "turn.started", turnId, queueId: ids("queue") })
    chat.emit({ type: "server.request", requestId, turnId, kind: "question", title: "Images", detail: "How do we make the slides?", options: OPTIONS })
    chat.emit({ type: "foreground.state", state: "waiting_approval", turnId })
    h.app.render()
    return { ...h, chat, requestId, resolved: () => h.sentOf("request.resolve").map((command) => (command as { decision: unknown }).decision) }
  }

  test("typing goes on in the prompt, a hint says a question waits, and the card shows after a pause with the text parked", async () => {
    const clock = { t: 1_000_000 }
    const h = await askingMidSentence(clock, "half")
    expect(h.text().join("\n")).toContain("question waiting")
    expect(h.text().join("\n")).not.toContain("How do we make the slides?")
    // Keys typed while it waits are text, never answers (1 would pick the first option).
    clock.t += 500
    await h.type("1")
    await h.type("\x1b")
    expect(h.app.editor.text).toBe("half1")
    expect(h.resolved()).toEqual([])
    expect(h.text().join("\n")).toContain("question waiting")
    // A pause: the card takes the prompt, and what was typed comes back after the answer.
    clock.t += 2000
    h.app.render()
    expect(h.text().join("\n")).toContain("How do we make the slides?")
    expect(h.text().join("\n")).not.toContain("question waiting")
    await h.app.onKey("2")
    expect(h.resolved()).toEqual([{ kind: "answer", text: "Run image_gen.py here" }])
    h.chat.emit({ type: "server.request.resolved", requestId: h.requestId, resolution: "answered" })
    h.app.render()
    expect(h.app.editor.text).toBe("half1")
  })

  test("Enter while it is held sends nothing: it brings the card up and keeps the text", async () => {
    const clock = { t: 1_000_000 }
    const h = await askingMidSentence(clock, "not an answer")
    await h.type("\r")
    expect(h.resolved()).toEqual([])
    expect(h.text().join("\n")).toContain("How do we make the slides?")
    await h.app.onKey("\x1b")
    expect(h.resolved()).toEqual([{ kind: "deny" }])
  })

  test("with an empty prompt the card shows at once", async () => {
    const clock = { t: 1_000_000 }
    const h = await askingMidSentence(clock, "")
    expect(h.text().join("\n")).toContain("How do we make the slides?")
    expect(h.text().join("\n")).not.toContain("question waiting")
  })
})

describe("an answer of one's own goes on with Enter", () => {
  const colors: QuestionInfo = { header: "Colors", question: "Which colors?", options: [{ label: "Red" }, { label: "Blue" }], multiple: true }
  const size: QuestionInfo = { header: "Size", question: "Which size?", options: [{ label: "Small" }, { label: "Large" }] }
  const place: QuestionInfo = { header: "Place", question: "Which place?", options: [{ label: "Here" }, { label: "There" }] }

  test("one multiple choice: Enter saves the text, and Enter again on that row sends it instead of taking its tick off", async () => {
    const h = asking({ questions: [colors] })
    await h.app.onKey("1")
    await h.app.onKey("3")
    await h.type("Green")
    await h.app.onKey("\r")
    expect(h.resolved()).toEqual([])
    expect(h.text().join("\n")).toContain("enter send")
    await h.app.onKey("\r")
    expect(h.resolved()).toEqual([{ kind: "answer", text: "Red, Green", answers: [["Red", "Green"]] }])
  })

  test("a batch with multiple choices: Enter on the ticked answer goes to the next question, and space still takes the tick off", async () => {
    const h = asking({ questions: [colors, size] })
    await h.app.onKey("3")
    await h.type("Green")
    await h.app.onKey("\r")
    expect(h.text().join("\n")).toContain("enter next")
    await h.app.onKey(" ")
    expect(h.text().join("\n")).toContain("[ ] Green")
    await h.app.onKey(" ")
    await h.app.onKey("\r")
    expect(h.text().join("\n")).toContain("Which size?")
    await h.app.onKey("1")
    await h.app.onKey("\r")
    expect(h.resolved()).toEqual([{ kind: "answer", text: "Green\nSmall", answers: [["Green"], ["Small"]] }])
  })

  test("a batch of single choices: each own answer moves on, and going back lands on it, so Enter never swaps it for the first option", async () => {
    const h = asking({ questions: [size, place] })
    await h.app.onKey("3")
    await h.type("Medium")
    await h.app.onKey("\r")
    expect(h.text().join("\n")).toContain("Which place?")
    await h.app.onKey("\x1b[Z")
    expect(h.text().some((row) => row.includes("› 3. Medium"))).toBe(true)
    await h.app.onKey("\r")
    expect(h.text().join("\n")).toContain("Which place?")
    await h.app.onKey("2")
    await h.app.onKey("\r")
    expect(h.resolved()).toEqual([{ kind: "answer", text: "Medium\nThere", answers: [["Medium"], ["There"]] }])
  })
})

describe("images in an answer", () => {
  const ref = { sha256: "a".repeat(64), bytes: 10, mime: "image/png" }
  const clipboard = (command: { type: string }) => (command.type === "attachment.clipboard" ? { ok: true as const, result: { attachment: ref, name: "clipboard.png" } } : undefined)
  const batch: QuestionInfo[] = [
    { header: "Look", question: "Which look?", options: [{ label: "Dark" }, { label: "Light" }] },
    { header: "Place", question: "Which place?", options: [{ label: "Here" }, { label: "There" }] },
  ]

  test("pasted on the list it opens the field, and it goes with the answer that names it", async () => {
    const h = asking({ questions: batch, reply: clipboard })
    await h.app.onKey("\x16")
    expect(h.text().some((row) => row.includes("› 3. [Image #1]"))).toBe(true)
    await h.type("like this")
    await h.app.onKey("\r")
    await h.app.onKey("1")
    await h.app.onKey("\r")
    const [answer] = h.resolved() as Array<{ answers: string[][]; attachments: unknown }>
    expect(answer!.answers[0]![0]).toMatch(/^\[Image #1\] ?like this$/)
    expect(answer!.attachments).toEqual([{ label: "[Image #1]", ref }])
  })

  test("the chip row setting changes nothing here: the answer still names its image", async () => {
    const h = asking({ questions: batch, reply: clipboard, profile: { attachmentChips: "above" } })
    await h.app.onKey("\x16")
    expect(h.text().some((row) => row.includes("[Image #1]"))).toBe(true)
  })

  test("an image whose token was deleted does not travel, and the prompt gets none of them after", async () => {
    const h = asking({ reply: clipboard })
    await h.app.onKey("\x16")
    h.app.editor.clear()
    await h.type("words only")
    await h.app.onKey("\r")
    expect(h.resolved()).toEqual([{ kind: "answer", text: "words only" }])
  })

  test("a dropped image path becomes the image; any other path stays text", async () => {
    const paste = (command: { type: string }) => (command.type === "attachment.paste" ? { ok: true as const, result: { kind: "image", attachment: ref, name: "shot.png" } } : undefined)
    const h = asking({ reply: paste })
    await h.app.onInput("\x1b[200~/tmp/shot.png\x1b[201~")
    expect(h.text().some((row) => row.includes("[Image #1]"))).toBe(true)
    const other = asking({ reply: paste })
    await other.app.onInput("\x1b[200~/tmp/notes.md\x1b[201~")
    expect(other.text().some((row) => row.includes("/tmp/notes.md"))).toBe(true)
  })

  test("an image of the unsent prompt stays with it, even when the answer names its token", async () => {
    const clock = { t: 1_000_000 }
    const h = appHarness({ width: 80, height: 40, dataDir: tempDir(), directory: "/work/project", mode: "balanced", now: () => clock.t, reply: clipboard })
    h.app.applySettings({ onboarded: true })
    const chat = conversation(h.sessionId, h.app.onEvent)
    chat.exchange("Build the deck", "Making the slides first.")
    await h.app.onKey("\x16")
    const turnId = ids("turn")
    chat.emit({ type: "turn.started", turnId, queueId: ids("queue") })
    chat.emit({ type: "server.request", requestId: ids("request"), turnId, kind: "question", title: "Images", detail: "Which file?", options: [{ label: "[Image #1]" }, { label: "None" }] })
    clock.t += 5_000
    h.app.render()
    await h.app.onKey("1")
    expect(h.sentOf("request.resolve").map((command) => (command as { decision: unknown }).decision)).toEqual([{ kind: "answer", text: "[Image #1]" }])
  })

  test("closed choices take no image and say so", async () => {
    const h = asking({ questions: [{ ...batch[0]!, custom: false }], reply: clipboard })
    await h.app.onKey("\x16")
    expect(h.sentOf("attachment.clipboard")).toEqual([])
    expect(h.app.editor.text).toBe("")
  })
})

describe("text set aside by a question", () => {
  test("stays with its chat: the next chat's prompt does not get it, and coming back finds it", async () => {
    const other = ids("session")
    const drafts = new Map<string, string>()
    const row = (sessionId: string, title: string) => ({ sessionId, title, directory: "/work/project", createdAt: Date.now(), updatedAt: Date.now(), lastHumanAt: Date.now(), lastSeq: 0, state: "idle", queued: 0 })
    let here = ""
    const h = asking({ width: 120, draft: "half a thought", profile: { sidebar: "shown" }, reply: (command) => {
      const c = command as { type: string; sessionId?: string; text?: string }
      const ok = (result: unknown) => ({ ok: true, result }) as never
      if (c.type === "session.list") return ok({ sessions: [row(here, "Deck chat"), row(other, "Other chat")] })
      if (c.type === "draft.set") { if (c.text) drafts.set(c.sessionId!, c.text); else drafts.delete(c.sessionId!); return ok({}) }
      if (c.type === "draft.get") return ok(drafts.has(c.sessionId!) ? { draft: { text: drafts.get(c.sessionId!), attachments: [] } } : {})
      return undefined
    } })
    here = h.sessionId
    const settle = async () => { for (let turn = 0; turn < 20; turn++) { await Bun.sleep(5); h.app.render() } }
    const click = async (title: string) => {
      const at = h.text().findIndex((line) => line.slice(0, 37).includes(title))
      expect(at).toBeGreaterThan(-1)
      await h.app.onInput(`\x1b[<0;5;${at + 1}M`)
      await settle()
    }
    await h.type("/sessions\r")
    await settle()
    expect(h.app.editor.text).toBe("")
    await click("Other chat")
    expect(h.app.sessionId).toBe(other as never)
    expect(h.app.editor.text).toBe("")
    expect(drafts.get(here)).toBe("half a thought")
    await h.app.onKey("\x1b")
    await h.type("/sessions\r")
    await settle()
    await h.app.onKey("\x1b[A")
    await h.app.onKey("\r")
    await settle()
    expect(h.app.sessionId).toBe(here as never)
    h.chat.emit({ type: "server.request.resolved", requestId: h.requestId, resolution: "answered" })
    await settle()
    expect(h.app.editor.text).toBe("half a thought")
  })
})

describe("a draft and a half answer across chats", () => {
  const ref = { sha256: "a".repeat(64), bytes: 10, mime: "image/png" }
  function twoChats({ questions }: { questions?: QuestionInfo[] } = {}) {
    const other = ids("session")
    const drafts = new Map<string, { text: string; attachments: unknown[] }>()
    const row = (sessionId: string, title: string) => ({ sessionId, title, directory: "/work/project", createdAt: Date.now(), updatedAt: Date.now(), lastHumanAt: Date.now(), lastSeq: 0, state: "idle", queued: 0 })
    let here = ""
    const slow: { wait?: Promise<void> } = {}
    const h = asking({ width: 120, ...(questions ? { questions } : { draft: "half a thought" }), profile: { sidebar: "shown" }, reply: (command) => {
      const c = command as { type: string; sessionId?: string; text?: string; attachments?: unknown[] }
      const ok = (result: unknown) => ({ ok: true, result }) as never
      if (c.type === "session.list") return ok({ sessions: [row(here, "Deck chat"), row(other, "Other chat")] })
      if (c.type === "attachment.clipboard") return ok({ attachment: ref, name: "clipboard.png" })
      if (c.type === "draft.set") { if (c.text) drafts.set(c.sessionId!, { text: c.text, attachments: c.attachments ?? [] }); else drafts.delete(c.sessionId!); return ok({}) }
      if (c.type === "draft.get") {
        const reply = () => ok(drafts.has(c.sessionId!) ? { draft: drafts.get(c.sessionId!) } : {})
        return slow.wait && c.sessionId === here ? slow.wait.then(reply) as never : reply()
      }
      return undefined
    } })
    here = h.sessionId
    const settle = async () => { for (let turn = 0; turn < 20; turn++) { await Bun.sleep(5); h.app.render() } }
    const click = async (title: string) => {
      const at = h.text().findIndex((line) => line.slice(0, 37).includes(title))
      expect(at).toBeGreaterThan(-1)
      await h.app.onInput(`\x1b[<0;5;${at + 1}M`)
      await settle()
    }
    const away = async () => { await h.type("/sessions\r"); await settle(); await click("Other chat") }
    const back = async () => {
      await h.app.onKey("\x1b")
      await h.type("/sessions\r")
      await settle()
      await h.app.onKey("\x1b[A")
      await h.app.onKey("\r")
      await settle()
    }
    // The daemon replays the open question when its chat is read again.
    const reask = (options: typeof OPTIONS = OPTIONS) => { h.chat.emit({ type: "server.request", requestId: h.requestId, turnId: h.turnId, kind: "question", title: "Images", detail: "How do we make the slides?", ...(options.length ? { options } : {}) }); h.app.render() }
    return { ...h, drafts, slow, settle, click, away, back, reask, other, here: () => here }
  }

  test("a draft that arrives after the card is drawn is set aside, not dropped by the answer", async () => {
    const h = twoChats()
    await h.settle()
    await h.away()
    // A question of the other chat takes the card's place: nothing of the first one's is remembered by it.
    const there = conversation(h.other, h.app.onEvent), theirs = ids("request")
    there.emit({ type: "server.request", requestId: theirs, turnId: ids("turn"), kind: "question", title: "Other", detail: "Which one?", options: OPTIONS })
    h.app.render()
    expect(h.text().join("\n")).toContain("Which one?")
    there.emit({ type: "server.request.resolved", requestId: theirs, resolution: "answered" })
    h.app.render()
    let arrive!: () => void
    h.slow.wait = new Promise<void>((resolve) => { arrive = resolve })
    await h.back()
    h.reask()
    expect(h.text().join("\n")).toContain("Run image_gen.py here")
    expect(h.app.editor.text).toBe("")
    arrive()
    await h.settle()
    await h.app.onKey("1")
    h.chat.emit({ type: "server.request.resolved", requestId: h.requestId, resolution: "answered" })
    await h.settle()
    expect(h.app.editor.text).toBe("half a thought")
  })

  for (const typed of ["", "mine"]) test(`a draft that arrives into an open answer field is set aside (typed: "${typed}")`, async () => {
    const h = twoChats()
    await h.settle()
    await h.away()
    const there = conversation(h.other, h.app.onEvent), theirs = ids("request")
    there.emit({ type: "server.request", requestId: theirs, turnId: ids("turn"), kind: "question", title: "Other", detail: "Which one?", options: OPTIONS })
    h.app.render()
    there.emit({ type: "server.request.resolved", requestId: theirs, resolution: "answered" })
    h.app.render()
    let arrive!: () => void
    h.slow.wait = new Promise<void>((resolve) => { arrive = resolve })
    await h.back()
    h.reask([])
    if (typed) await h.type(typed)
    arrive()
    await h.settle()
    expect(h.app.editor.text).toBe(typed)
    if (!typed) await h.type("yes")
    await h.app.onKey("\r")
    expect(h.resolved().at(-1)).toMatchObject({ text: typed || "yes" })
    h.chat.emit({ type: "server.request.resolved", requestId: h.requestId, resolution: "answered" })
    await h.settle()
    expect(h.app.editor.text).toBe("half a thought")
  })

  test("an answer already saved on another tab keeps its image across chats", async () => {
    const questions: QuestionInfo[] = [
      { header: "Look", question: "Which look?", options: [{ label: "Dark" }, { label: "Light" }] },
      { header: "Place", question: "Which place?", options: [{ label: "Here" }, { label: "There" }] },
    ]
    const h = twoChats({ questions })
    await h.settle()
    await h.app.onKey("\x16")
    await h.type("like this")
    await h.app.onKey("\r")
    await h.away()
    await h.back()
    h.chat.emit({ type: "server.request", requestId: h.requestId, turnId: h.turnId, kind: "question", title: "Images", detail: "Two questions", questions })
    h.app.render()
    await h.app.onKey("1")
    await h.app.onKey("\r")
    const [answer] = h.resolved() as Array<{ attachments: unknown }>
    expect(answer!.attachments).toEqual([{ label: "[Image #1]", ref }])
  })

  test("an image pasted in another chat does not join the answer with the same number", async () => {
    const questions: QuestionInfo[] = [
      { header: "Look", question: "Which look?", options: [{ label: "Dark" }, { label: "Light" }] },
      { header: "Place", question: "Which place?", options: [{ label: "Here" }, { label: "There" }] },
    ]
    const h = twoChats({ questions })
    await h.settle()
    await h.app.onKey("\x16")
    await h.type("like this")
    await h.app.onKey("\r")
    await h.settle()
    await h.away()
    await h.app.onKey("\x16")
    await h.settle()
    expect(h.app.editor.text).toContain("[Image #1]")
    // Not by typing /sessions, which would send B's prompt: as another program selects a chat.
    await h.app.start()
    await h.app.onGlobal({ type: "tui.control.request", directory: "/work/project", requestID: ids("command"), request: { path: "/tui/publish", body: { type: "tui.session.select", properties: { sessionID: h.here() } } }, gseq: 0, at: Date.now() } as never)
    await h.settle()
    h.chat.emit({ type: "server.request", requestId: h.requestId, turnId: h.turnId, kind: "question", title: "Images", detail: "Two questions", questions })
    h.app.render()
    await h.app.onKey("1")
    await h.app.onKey("\r")
    const [answer] = h.resolved() as Array<{ attachments: unknown }>
    expect(answer!.attachments).toEqual([{ label: "[Image #1]", ref }])
    h.chat.emit({ type: "server.request.resolved", requestId: h.requestId, resolution: "answered" })
    await h.settle()
    await h.away()
    expect(h.app.editor.text).toContain("[Image #1]")
    await h.app.onKey("\r")
    await h.settle()
    expect((h.sentOf("user.submit")[0] as { attachments: unknown[] }).attachments).toHaveLength(1)
  })

  test("sending an answer leaves the prompt its own image of the same number", async () => {
    const mine = { ...ref, sha256: "b".repeat(64) }
    const h = twoChats()
    await h.settle()
    await h.away()
    const there = conversation(h.other, h.app.onEvent), theirs = ids("request")
    there.emit({ type: "server.request", requestId: theirs, turnId: ids("turn"), kind: "question", title: "Other", detail: "Which one?", options: OPTIONS })
    h.app.render()
    there.emit({ type: "server.request.resolved", requestId: theirs, resolution: "answered" })
    h.app.render()
    // The draft of this chat, with its own first image, is read only after the answer has one too.
    let arrive!: () => void
    h.slow.wait = new Promise<void>((resolve) => { arrive = resolve })
    h.drafts.set(h.here(), { text: "look [Image #1]", attachments: [{ ...mine, label: "[Image #1]" }] })
    await h.back()
    h.reask([])
    await h.app.onKey("\x16")
    arrive()
    await h.settle()
    await h.app.onKey("\r")
    h.chat.emit({ type: "server.request.resolved", requestId: h.requestId, resolution: "answered" })
    await h.settle()
    await h.app.onKey("\r")
    await h.settle()
    expect((h.sentOf("user.submit")[0] as { attachments: unknown[] }).attachments).toMatchObject([mine])
  })

  test("a half answer keeps its image while another chat is open", async () => {
    const h = twoChats()
    await h.settle()
    await h.app.onKey("\x16")
    await h.type("like this")
    await h.click("Other chat")
    if (h.app.sessionId === h.here()) await h.away()
    await h.back()
    h.reask()
    await h.app.onKey("\r")
    const [answer] = h.resolved() as Array<{ text: string; attachments: unknown }>
    expect(answer!.text).toMatch(/^\[Image #1\] ?like this$/)
    expect(answer!.attachments).toEqual([{ label: "[Image #1]", ref }])
  })
})
