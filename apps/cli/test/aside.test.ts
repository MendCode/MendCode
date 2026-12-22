import { describe, expect, test } from "bun:test"
import { createIdFactory } from "@mendcode/protocol"
import { createApp } from "../src/ui/app"
import { glyphs, type Line } from "../src/ui/theme"
import { sideChatKeptKey, sideChatMouse, sideChatRows, type SideChatState } from "../src/ui/app/aside"
import { markdownStyleFor } from "../src/view/markdown-style"
import { DEFAULT_TUI_PROFILE, type TuiProfile } from "../src/view/tui-profile"
import { createEditor } from "../src/view/editor"
import { rightBarCells } from "../src/view/right-bar"

const ids = createIdFactory()
const plain = (line: Line) => line.map((span) => span.text).join("")

/** The side chat placed in the right panel by the user; without it `/btw` is the card in the prompt's place. */
const PLACED: Partial<TuiProfile> = { rightSidebar: true, sidebarWidgets: [{ type: "sidechat", options: {} }] }

function harness(reply: (command: Record<string, unknown>) => unknown | Promise<unknown>, width = 110, profile: Partial<TuiProfile> = {}) {
  const frames: Line[][] = []
  const sessionId = ids("session")
  const sent: Array<Record<string, unknown>> = []
  const screen = { size: { width, height: 32 }, draw: (rows: Line[]) => void frames.push(rows) } as unknown as Parameters<typeof createApp>[0]["screen"]
  const app = createApp({
    sessionId,
    screen,
    directory: "/work/app",
    exit() {},
    schedule: (fn) => fn(),
    glyphs: glyphs({}),
    now: () => 1_800_000_000_000,
    random: () => 0,
    mode: "balanced",
    profile: { ...DEFAULT_TUI_PROFILE, ...profile },
    send: (async (command: Record<string, unknown>) => {
      sent.push(command)
      return (await reply(command)) ?? { ok: true }
    }) as never,
  })
  const text = () => frames.at(-1)!.map(plain).join("\n")
  const key = async (value: string) => {
    await app.onKey(value)
    await Bun.sleep(5)
    app.render()
  }
  return { app, sent, text, key, sessionId }
}

describe("/btw", () => {
  test("asks the daemon on the side; esc puts the answered card away and /btw opens it clean, with pgup for the last answer", async () => {
    let answer!: (value: unknown) => void
    const { app, sent, text, key } = harness((command) => (command.type === "session.aside" ? new Promise((resolve) => (answer = resolve)) : undefined))
    await app.onInput("/btw which port does the dev server use?")
    await key("\r")
    expect(sent.find((command) => command.type === "session.aside")).toMatchObject({ text: "which port does the dev server use?" })
    expect(text()).toContain("btw")
    expect(text()).toContain("which port does the dev server use?")
    expect(text()).toContain("thinking…")
    answer({ ok: true, result: { text: "Port 3000, from vite.config.ts." } })
    await Bun.sleep(5)
    app.render()
    expect(text()).toContain("Port 3000, from vite.config.ts.")
    expect(text()).not.toContain("not saved in the session")
    expect(sent.some((command) => command.type === "user.submit")).toBe(false)
    await key("\x1b")
    expect(text()).not.toContain("Port 3000")
    await app.onInput("/btw")
    await key("\r")
    expect(text()).toContain("pgup shows the last answer")
    await key("\x1b[5~")
    expect(text()).toContain("Port 3000")
  })

  const card = (text: string) => text.split("\n").filter((row) => /[│╭╰├].*[│╮╯┤]\s*$/.test(row))

  test("the prompt turns into the card while the line is typed, and esc drops the line without stopping the turn", async () => {
    const { app, sent, text, key } = harness(() => undefined)
    await app.onInput("/btw")
    app.render()
    expect(card(text())).toEqual([])
    await app.onInput(" which port?")
    app.render()
    expect(card(text())).toHaveLength(3)
    expect(card(text())[0]).toContain("btw")
    expect(card(text())[1]).toContain("❭ which port?")
    expect(text()).not.toContain("/btw")
    await key("\x1b")
    expect(card(text())).toEqual([])
    expect(app.editor.text).toBe("")
    expect(sent.some((command) => command.type === "turn.interrupt" || command.type === "session.aside")).toBe(false)
  })

  test("a tool row shows while it works and leaves once the answer is there; a failed one stays", async () => {
    const { app, text, key, sessionId } = harness(() => undefined)
    await app.onInput("/btw")
    await key("\r")
    const show = (thread: object) => { app.onGlobal({ type: "aside.changed", gseq: 0, at: 0, sessionId, thread } as never); app.render() }
    const question = { role: "user", text: "which port?" }
    const tools = [{ role: "tool", text: "read: vite.config.ts", status: "ok" }, { role: "tool", text: "read: missing.ts", status: "error" }]
    show({ busy: true, messages: [question, ...tools], status: "Running read…" })
    expect(text()).toContain("vite.config.ts")
    show({ busy: false, messages: [question, ...tools, { role: "assistant", text: "Port 3000." }] })
    expect(text()).not.toContain("vite.config.ts")
    expect(text()).toContain("missing.ts")
    expect(text()).toContain("Port 3000.")
  })

  test("ctrl+c clears what is typed in the card, then closes it, and never leaves MendCode", async () => {
    const { app, text, key } = harness(() => undefined)
    await app.onInput("/btw")
    await key("\r")
    for (const char of "why") await key(char)
    await key("\x03")
    expect(card(text())).toHaveLength(3)
    expect(text()).not.toContain("why")
    await key("\x03")
    expect(card(text())).toEqual([])
  })

  test("an empty side chat offers questions, and its keys and /new and /history start a new chat and open earlier ones", async () => {
    const { app, sent, text, key } = harness((command) => (command.type === "session.aside.get" && command.history ? { ok: true, result: { history: [] } } : undefined), 110, PLACED)
    await app.onInput("/btw")
    await key("\r")
    expect(text()).toContain("› Where is it at, and what is left?")
    expect(text()).toContain("ctrl+r history")
    for (const char of "/new") await key(char)
    await key("\r")
    expect(sent.some((command) => command.type === "session.aside.clear")).toBe(true)
    expect(sent.some((command) => command.type === "session.aside")).toBe(false)
    for (const char of "/history") await key(char)
    await key("\r")
    expect(sent.some((command) => command.type === "session.aside.get" && command.history === true)).toBe(true)
    expect(text()).toContain("No earlier side chats")
  })

  test("in the panel the prompt keeps the keyboard after a question", async () => {
    const { app, text, key } = harness((command) => (command.type === "session.aside" ? { ok: true, result: { text: "yes" } } : undefined), 110, PLACED)
    await app.onInput("/btw ok?")
    await key("\r")
    await app.onInput("next message")
    app.render()
    expect(text()).toContain("next message")
    expect(text()).toContain("yes")
  })

  test("an error shows in the card; an empty question toggles the panel", async () => {
    const failing = harness((command) => (command.type === "session.aside" ? { ok: false, error: { code: "internal", message: "[DAEMON]: side questions need the native engine" } } : undefined))
    await failing.app.onInput("/btw hi")
    await failing.key("\r")
    expect(failing.text()).toContain("side questions need the native engine")
    const empty = harness(() => undefined)
    await empty.app.onInput("/btw")
    await empty.key("\r")
    expect(empty.sent.some((command) => command.type === "session.aside")).toBe(false)
    expect(empty.text()).toContain("Ask…")
  })
})

describe("side chat buttons and keys", () => {
  const thread = { model: "luna", busy: false, messages: [{ role: "user", text: "which port?" }, { role: "tool", text: "shell: cat vite.config.ts", status: "ok", ms: 20, output: "one\ntwo\nthree\nfour", lines: 4 }, { role: "assistant", text: "Port 3000." }] }
  const open = async (withThread: boolean, width?: number) => {
    const h = harness((command) => command.type === "session.aside.get" ? { ok: true, result: { thread: withThread ? thread : { messages: [], busy: false }, ...(command.history ? { history: [] } : {}) } } : command.type === "session.aside" ? { ok: true, result: { text: "done" } } : undefined, width, PLACED)
    await h.app.onInput("/btw")
    await h.key("\r")
    await Bun.sleep(5)
    h.app.render()
    return h
  }
  const asked = (h: Awaited<ReturnType<typeof open>>) => h.sent.filter((command) => command.type === "session.aside").map((command) => command.text)

  test("with nothing asked yet the arrows pick a suggested question and enter asks it", async () => {
    const h = await open(false)
    await h.key("\x1b[B")
    expect(h.text()).toContain("› Which files changed, and why?")
    await h.key("\r")
    expect(asked(h)).toEqual(["Which files changed, and why?"])
  })

  test("tab walks the actions under the answer: to chat drafts it in the main prompt without sending, ask again repeats the question", async () => {
    const h = await open(true)
    await h.key("\t")
    await h.key("\r")
    expect(h.text()).toContain("From the side chat:")
    expect(h.sent.some((command) => command.type === "user.submit")).toBe(false)
    await h.key("\x1d")
    await h.key("\t")
    await h.key("\t")
    await h.key("\t")
    await h.key("\r")
    expect(asked(h)).toEqual(["which port?"])
  })

  test("over the prompt, to chat puts the card away, so the draft shows and takes what is typed", async () => {
    const h = await open(true, 90)
    await h.key("\x1b[5~")
    await h.key("\t")
    await h.key("\r")
    await h.key("X")
    expect(h.text()).toContain("From the side chat:")
    expect(h.text()).toContain("X")
    expect(h.text()).not.toContain("btw ·")
  })

  test("a paste goes to the question that waits over the prompt, not into the side chat behind it", async () => {
    const h = await open(true, 90)
    const turnId = ids("turn")
    h.app.onEvent({ type: "turn.started", sessionId: h.sessionId, seq: 1, at: 1, turnId, queueId: ids("queue") } as never)
    h.app.onEvent({ type: "server.request", sessionId: h.sessionId, seq: 2, at: 2, requestId: ids("request"), turnId, kind: "question", title: "Asked 1 question", detail: "", questions: [{ header: "Notes", question: "What should stay?", options: [] }] } as never)
    h.app.render()
    await h.app.onInput("\x1b[200~keep the tests\x1b[201~")
    h.app.render()
    expect(h.text()).toContain("What should stay?")
    expect(h.text()).toContain("keep the tests")
  })

  test("typing leaves the actions, so enter sends what was typed", async () => {
    const h = await open(true)
    await h.key("\t")
    for (const char of "why") await h.key(char)
    await h.key("\r")
    expect(asked(h)).toEqual(["why"])
  })

  test.each([110, 160])("the header's buttons and the tool row answer a click: more output, close (%i columns)", async (width) => {
    const h = await open(true, width)
    const click = async (label: string, offset = 0) => {
      const rows = h.text().split("\n")
      const row = rows.findIndex((line) => line.includes(label))
      const col = rows[row]!.indexOf(label) + offset
      await h.key(`\x1b[<0;${col + 1};${row + 1}M`)
      await h.key(`\x1b[<0;${col + 1};${row + 1}m`)
    }
    expect(h.text()).not.toContain("│ four")
    await click("click to open")
    expect(h.text()).toContain("│ four")
    await click(" × ", 1)
    expect(h.text()).not.toContain("Port 3000.")
  })

  test("ctrl+g gives the side chat more of a wide terminal and back, and the chat keeps its least width", () => {
    const cells = (columns: number, large: boolean, list = 0) => rightBarCells({ columns, setting: 0, collapsed: false, wide: large ? list : undefined }).cells
    expect(cells(200, false)).toBe(56)
    expect(cells(200, true)).toBe(120)
    expect(cells(120, true)).toBe(58)
    expect(cells(100, true)).toBe(0)
    // The left list beside it comes out of the side chat, not out of the chat.
    expect(cells(160, true, 38)).toBe(60)
    expect(cells(150, true, 38)).toBe(56)
  })
})

describe("side chat panel", () => {
  const state = (thread: SideChatState["thread"], extra: Partial<SideChatState> = {}): SideChatState => ({ thread, view: "chat", history: [], pick: 0, open: true, focused: false, editor: createEditor(), draft: "", scroll: 0, loaded: true, serial: 0, ...extra })
  const text = (chat: SideChatState, width = 60) => sideChatRows(chat, width, 16, "btw", 1_800_000_000_000).map((line) => line.map((span) => span.text).join(""))
  const panel = (thread: SideChatState["thread"], width = 60) => text(state(thread), width)

  test("the tools an answer ran are the transcript's tool rows between the question and the answer, and the model follows the name", () => {
    const rows = panel({ model: "luna", busy: false, messages: [{ role: "user", text: "is main pushed?" }, { role: "tool", text: "shell: git status -sb", status: "ok", ms: 2400 }, { role: "tool", text: "read: src/a.ts", status: "error" }, { role: "assistant", text: "Yes, nothing ahead." }] })
    expect(rows.find((row) => row.includes("btw"))).toContain("btw · luna")
    const tool = rows.findIndex((row) => row.includes("git status -sb"))
    expect(rows[tool]).toContain("$ shell")
    expect(rows[tool]).toContain("2.4s")
    expect(rows[tool]).not.toContain("⎿")
    expect(rows.find((row) => row.includes("src/a.ts"))).toContain("✗ Read")
    expect(tool).toBeGreaterThan(rows.findIndex((row) => row.includes("is main pushed?")))
    expect(rows.findIndex((row) => row.includes("Yes, nothing ahead."))).toBeGreaterThan(tool + 1)
  })

  test("the second row says what the side chat sees: the share of the session, whether its start is cut, the prompt and its cached part", () => {
    expect(panel({ busy: false, messages: [] }, 80).join("\n")).toContain("sees the session as of your question")
    expect(panel({ busy: false, messages: [] }).join("\n")).toContain("sees this session")
    expect(panel({ busy: false, messages: [], context: { seen: 18_400, cut: false, tokens: 12_400, cached: 9_900 } }, 80).join("\n")).toContain("saw 18.4K chars · 12.4K tok · 80% cached")
    expect(panel({ busy: false, messages: [], context: { seen: 18_400, cut: false, tokens: 12_400, cached: 9_900 } }, 38).join("\n")).toContain("saw 18.4K chars ")
    expect(panel({ busy: false, messages: [], context: { seen: 24_000, cut: true } }).join("\n")).toContain("saw the last 24K chars")
  })

  test("the earlier side chats are listed newest first, one opens read-only, and the live chat is not touched", () => {
    const history = [
      { at: 1_800_000_000_000 - 3 * 60_000, model: "luna", messages: [{ role: "user" as const, text: "why did it fail?" }, { role: "assistant" as const, text: "A missing import." }] },
      { at: 1_800_000_000_000 - 3 * 3_600_000, messages: [{ role: "user" as const, text: "which port?" }, { role: "assistant" as const, text: "3000." }] },
    ]
    const live = state({ busy: false, messages: [{ role: "user", text: "live question" }] }, { view: "list", history })
    const list = text(live).join("\n")
    expect(list).toContain("btw · history")
    expect(list.indexOf("3m ago · luna  why did it fail?")).toBeGreaterThan(-1)
    expect(list.indexOf("why did it fail?")).toBeLessThan(list.indexOf("which port?"))
    expect(list).not.toContain("live question")
    const entry = text({ ...live, view: "entry", pick: 1 }).join("\n")
    expect(entry).toContain("which port?")
    expect(entry).toContain("3000.")
    expect(entry).toContain("esc back")
    expect(text({ ...live, history: [] }).join("\n")).toContain("No earlier side chats")
  })

  describe("copying", () => {
    const answer = "Open the folder:\n\n```bash\nopen /tmp/office\n```\n\nThe furniture lives in map.ts."
    const chatWith = () => state({ busy: false, messages: [{ role: "user", text: "where?" }, { role: "assistant", text: answer }] })
    const draw = (chat: SideChatState, style?: Parameters<typeof sideChatRows>[5]) => sideChatRows(chat, 60, 24, "btw", 1_800_000_000_000, style).map((line) => line.map((span) => span.text).join(""))
    const at = (rows: string[], needle: string) => {
      const row = rows.findIndex((text) => text.includes(needle))
      return { row, col: rows[row]!.indexOf(needle) }
    }
    const recorder = () => {
      const copied: Array<{ text: string; label: string }> = []
      return { copied, copy: (text: string, label: string) => void copied.push({ text, label }) }
    }

    test("a drag over an answer copies its text without the lead glyph and highlights while it moves", () => {
      const chat = chatWith()
      const rows = draw(chat)
      const from = at(rows, "The furniture")
      const to = at(rows, "map.ts.")
      const { copied, copy } = recorder()
      expect(sideChatMouse(chat, { kind: "press", point: from }, { copy, now: 0, copyOnSelect: true })).toBe(false)
      expect(sideChatMouse(chat, { kind: "drag", point: { row: to.row, col: to.col + "map.ts.".length - 1 } }, { copy, now: 10, copyOnSelect: true })).toBe(true)
      const lit = sideChatRows(chat, 60, 24, "btw", 1_800_000_000_000)[from.row]!
      expect(lit.some((span) => span.bg === "primary" && span.text.includes("furniture"))).toBe(true)
      expect(sideChatMouse(chat, { kind: "release", point: { row: to.row, col: to.col + "map.ts.".length - 1 } }, { copy, now: 20, copyOnSelect: true })).toBe(true)
      expect(copied).toEqual([{ text: "The furniture lives in map.ts.", label: "30 chars" }])
      expect(chat.selection).toBeUndefined()
    })

    test("every answer has a copy button under it that copies the whole answer as written", () => {
      const chat = chatWith()
      const rows = draw(chat)
      const button = rows.findIndex((text, index) => index > at(rows, "map.ts.").row && text.includes(" copy   ask again "))
      expect(button).toBeGreaterThan(-1)
      const { copied, copy } = recorder()
      expect(sideChatMouse(chat, { kind: "press", point: { row: button, col: rows[button]!.lastIndexOf("copy") } }, { copy, now: 0, copyOnSelect: true })).toBe(true)
      expect(copied).toEqual([{ text: answer, label: "answer" }])
    })

    test("with the full renderer a code block gets the transcript's header and its copy button copies just the code", () => {
      const chat = chatWith()
      const rows = draw(chat, markdownStyleFor({ profile: { ...DEFAULT_TUI_PROFILE, messageRenderer: "full" }, mode: "full" }))
      const header = rows.findIndex((text) => text.includes("bash") && text.includes("copy"))
      expect(header).toBeGreaterThan(-1)
      const { copied, copy } = recorder()
      sideChatMouse(chat, { kind: "press", point: { row: header, col: rows[header]!.lastIndexOf("copy") } }, { copy, now: 0, copyOnSelect: true })
      expect(copied).toEqual([{ text: "open /tmp/office", label: "bash code" }])
    })

    test("a double click copies the word under it, a triple click the whole line", () => {
      const chat = chatWith()
      const rows = draw(chat)
      const word = at(rows, "furniture")
      const { copied, copy } = recorder()
      const click = (now: number) => {
        sideChatMouse(chat, { kind: "press", point: word }, { copy, now, copyOnSelect: true })
        sideChatMouse(chat, { kind: "release", point: word }, { copy, now, copyOnSelect: true })
      }
      click(0)
      click(100)
      expect(copied.at(-1)?.text).toBe("furniture")
      click(200)
      expect(copied.at(-1)?.text).toBe("The furniture lives in map.ts.")
      expect(copied).toHaveLength(2)
    })

    test("with copy on select off a selection is kept, not copied: ctrl+c copies it, any other key drops it", () => {
      const chat = chatWith()
      const rows = draw(chat)
      const from = at(rows, "The furniture")
      const to = at(rows, "map.ts.")
      const end = { row: to.row, col: to.col + "map.ts.".length - 1 }
      const { copied, copy } = recorder()
      const select = () => {
        sideChatMouse(chat, { kind: "press", point: from }, { copy, now: 0, copyOnSelect: false })
        sideChatMouse(chat, { kind: "drag", point: end }, { copy, now: 10, copyOnSelect: false })
        sideChatMouse(chat, { kind: "release", point: end }, { copy, now: 20, copyOnSelect: false })
      }
      select()
      expect(copied).toEqual([])
      expect(chat.kept).toBeDefined()
      const lit = sideChatRows(chat, 60, 24, "btw", 1_800_000_000_000)[from.row]!
      expect(lit.some((span) => span.bg === "primary" && span.text.includes("furniture"))).toBe(true)
      expect(sideChatKeptKey(chat, "\x03", copy)).toBe(true)
      expect(copied).toEqual([{ text: "The furniture lives in map.ts.", label: "30 chars" }])
      expect(chat.kept).toBeUndefined()
      select()
      expect(sideChatKeptKey(chat, "x", copy)).toBe(false)
      expect(chat.kept).toBeUndefined()
      expect(copied).toHaveLength(1)
      // Drawn at another width the kept rows point at other text: the selection is dropped, never copied wrong.
      select()
      sideChatRows(chat, 44, 24, "btw", 1_800_000_000_000)
      expect(chat.kept).toBeUndefined()
      expect(sideChatKeptKey(chat, "\x03", copy)).toBe(false)
      expect(copied).toHaveLength(1)
    })

    test("a press outside the exchange starts nothing, so the box only takes the keyboard", () => {
      const chat = chatWith()
      draw(chat)
      const { copied, copy } = recorder()
      expect(sideChatMouse(chat, { kind: "press", point: { row: 1, col: 4 } }, { copy, now: 0, copyOnSelect: true })).toBe(false)
      expect(chat.selection).toBeUndefined()
      expect(sideChatMouse(chat, { kind: "release", point: { row: 1, col: 4 } }, { copy, now: 0, copyOnSelect: true })).toBe(false)
      expect(copied).toEqual([])
    })
  })

  test("while it answers, the row under the thread says what it does: a tool, a provider retry", () => {
    expect(panel({ busy: true, status: "Running shell…", messages: [{ role: "user", text: "q" }] }).join("\n")).toContain("• Running shell…")
    expect(panel({ busy: true, status: "Retrying (attempt 2): stream stalled", messages: [{ role: "user", text: "q" }] }).join("\n")).toContain("• Retrying (attempt 2): stream stalled")
    expect(panel({ busy: true, messages: [{ role: "user", text: "q" }] }).join("\n")).toContain("• thinking…")
  })
})
