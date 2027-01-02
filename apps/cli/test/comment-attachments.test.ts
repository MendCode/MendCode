import { describe, expect, test } from "bun:test"
import type { CommandInput, CommandReply } from "@mendcode/client"
import { layoutAttachments } from "@mendcode/protocol"
import { buildCommentDraft, buildCommentMessage, parseCommentMessage } from "../src/view/reply-comments"
import { sentRows } from "../src/view/reply-comments-sent"
import { commentList } from "../src/view/reply-comments-view"
import { glyphs } from "../src/ui/theme"
import { CODEX, daemon, dragOver, ALT_L, ALT_Q, ENTER, ESC, has, key, OPUS, prompt, scene, screen, submitted, typeText, type Scene, type SceneOptions } from "./reply-comments-helpers"
import { FILES, paste } from "./inline-attachments-helpers"

/** Images, files, pastes and mentions in a comment on an answer (docs/editor.md): the same as in the prompt, and tied to their comment. */

const SIZE = { width: 120, height: 40 }
type Sent = { text: string; attachments: Array<{ sha256: string; mime: string; label?: string; at?: number }> }

/** A daemon that resolves the bench's paths, stores uploads and keeps drafts. */
function files(own?: (command: CommandInput) => CommandReply | undefined) {
  const store = daemon()
  const texts: string[] = []
  const reply = (command: CommandInput): CommandReply | undefined => {
    const first = own?.(command) ?? store.reply(command)
    if (first) return first
    if (command.type === "attachment.paste") return { ok: true, result: FILES[String(command.path)] } as CommandReply
    if (command.type === "attachment.put") {
      const put = command as unknown as { data: string }
      const text = Buffer.from(put.data, "base64").toString("utf8")
      texts.push(text)
      return { ok: true, result: { attachment: { sha256: String(texts.length + 6).repeat(64).slice(0, 64), bytes: text.length, mime: "text/plain" } } } as CommandReply
    }
    return undefined
  }
  return { store, texts, reply }
}
const open = (options: SceneOptions = {}, reply = files().reply) => scene(SIZE, { reply, ...options })
const lastSent = (s: Scene) => s.h.sentOf("user.submit").at(-1) as unknown as Sent
const attach = async (s: Scene, path: string) => { await typeText(s, paste(path)); await Bun.sleep(5); s.h.app.render() }
async function begin(s: Scene, quote: string, words: string) {
  await dragOver(s, quote)
  await key(s, ALT_Q)
  await typeText(s, words)
}

describe("attachments in a comment", () => {
  test("each image travels at its token inside its own comment, the prompt's after them, and numbers never repeat", async () => {
    const s = await open()
    await attach(s, "/shots/one.png")
    expect(prompt(s)).toBe("[Image #1] ")
    await begin(s, OPUS, "like this ")
    await attach(s, "/shots/two.png")
    expect(prompt(s)).toBe("like this [Image #2] ")
    await key(s, ENTER)
    expect(prompt(s)).toBe("[Image #1] ")
    await begin(s, CODEX, "not this ")
    await attach(s, "/docs/design-spec.pdf")
    await key(s, ENTER)
    await key(s, ENTER)
    const sent = lastSent(s)
    expect(parseCommentMessage(sent.text)!.comments.map((one) => one.text)).toEqual(["like this [Image #2]", "not this [PDF design-spec.pdf]"])
    expect(sent.attachments.map((file) => file.label)).toEqual(["[Image #2]", "[PDF design-spec.pdf]", "[Image #1]"])
    // The model gets each file right after its token: between the start and the end of its comment.
    for (const [index, n] of [[0, 1], [1, 2]] as const) {
      const at = sent.attachments[index]!.at!
      const start = sent.text.indexOf(`<comment n="${n}"`)
      expect(at).toBeGreaterThan(start)
      expect(at).toBeLessThan(sent.text.indexOf("</comment>", start))
    }
    // The same split every engine makes of the message: the text up to a token, then its file.
    const parts = layoutAttachments(sent.text, sent.attachments)!
    expect(parts.map((part) => "ref" in part ? sent.attachments[part.ref]!.label : "text")).toEqual(["text", "[Image #2]", "text", "[PDF design-spec.pdf]", "text", "[Image #1]", "text"])
    expect(prompt(s)).toBe("")
  })

  test("a token quoted from the answer is not taken for the comment's own", async () => {
    const quote = "The button in [Image #1] is too small for a thumb."
    const s = await open({ exchanges: [["Look", `${quote}\n\nDone.`]] })
    await begin(s, quote, "compare ")
    await attach(s, "/shots/one.png")
    await key(s, ENTER)
    await key(s, ENTER)
    const sent = lastSent(s)
    expect(sent.text.slice(0, sent.attachments[0]!.at).endsWith("compare [Image #2]")).toBe(true)
  })

  test("the chip and the list show them; editing takes one off", async () => {
    const s = await open()
    await begin(s, OPUS, "see ")
    await attach(s, "/shots/one.png")
    await key(s, ENTER)
    expect(has(screen(s.h), "■1")).toBe(true)
    await key(s, ALT_L)
    expect(has(screen(s.h), "see [Image #1]")).toBe(true)
    await key(s, "e")
    expect(prompt(s)).toBe("see [Image #1]")
    await key(s, "\x7f")
    expect(prompt(s)).toBe("see ")
    await key(s, ENTER)
    await key(s, ESC)
    await key(s, ENTER)
    expect(lastSent(s).attachments ?? []).toEqual([])
  })

  test("Esc drops the comment's image and gives the prompt its own back", async () => {
    const s = await open()
    await typeText(s, "mine ")
    await attach(s, "/shots/one.png")
    await begin(s, OPUS, "x ")
    await attach(s, "/shots/two.png")
    await key(s, ESC)
    expect(prompt(s)).toBe("mine [Image #1] ")
    await key(s, ENTER)
    expect(lastSent(s).attachments.map((file) => file.sha256[0])).toEqual(["1"])
  })

  test("a refused send keeps every image where it was", async () => {
    let refuse = true
    const { reply } = files((command) => command.type === "user.submit" && refuse ? { ok: false, error: { code: "invalid_command", message: "no images" } } as CommandReply : undefined)
    const s = await open({}, reply)
    await begin(s, OPUS, "this ")
    await attach(s, "/shots/two.png")
    await key(s, ENTER)
    await attach(s, "/shots/one.png")
    await key(s, ENTER)
    expect(prompt(s).trim()).toBe("[Image #2]")
    refuse = false
    await key(s, ENTER)
    expect(lastSent(s).attachments.map((file) => file.label)).toEqual(["[Image #1]", "[Image #2]"])
  })

  test("a queued message pulled back gives its image to its comment and the other to the prompt", async () => {
    const { reply } = files((command) => command.type === "queue.remove" ? { ok: true } : undefined)
    const s = await open({}, reply)
    await begin(s, OPUS, "this ")
    await attach(s, "/shots/two.png")
    await key(s, ENTER)
    await attach(s, "/shots/one.png")
    await key(s, ENTER)
    const { text, attachments } = lastSent(s)
    s.talk.emit({ type: "turn.started", turnId: "turn_other", queueId: "queue_other" })
    s.talk.emit({ type: "queue.added", queueId: "queue_mine", text, attachments: attachments as never })
    s.talk.emit({ type: "queue.changed", queue: [{ queueId: "queue_mine", preview: "this", attachments: 2 }] })
    await key(s, "\x1b[1;3A")
    await Bun.sleep(5)
    expect(prompt(s).trim()).toBe("[Image #2]")
    expect(has(screen(s.h), "■1")).toBe(true)
    s.talk.emit({ type: "queue.changed", queue: [] })
    await key(s, ENTER)
    expect(s.h.sentOf("user.submit")).toHaveLength(2)
    expect(lastSent(s).attachments.map((file) => file.label)).toEqual(["[Image #1]", "[Image #2]"])
  })

  test("the draft brings back saved comments, the one being typed and the prompt, each with its own", async () => {
    const { reply } = files()
    const s = await open({}, reply)
    await begin(s, OPUS, "first ")
    await attach(s, "/shots/one.png")
    await key(s, ENTER)
    await typeText(s, "note ")
    await attach(s, "/shots/two.png")
    await begin(s, CODEX, "second ")
    await attach(s, "/docs/design-spec.pdf")
    await Bun.sleep(450)
    const again = await scene(SIZE, { reply, dataDir: s.dataDir, directory: s.directory, sessionId: s.h.sessionId, replay: s.log })
    await again.h.app.start()
    await Bun.sleep(10)
    again.h.app.render()
    expect(prompt(again).trim()).toBe("second [PDF design-spec.pdf]")
    await key(again, ENTER)
    expect(prompt(again).trim()).toBe("note [Image #2]")
    await key(again, ENTER)
    expect(lastSent(again).attachments.map((file) => file.label)).toEqual(["[Image #1]", "[PDF design-spec.pdf]", "[Image #2]"])
    expect(submitted(again)[0]).toContain("first [Image #1]")
  })

  test("a text file goes as an attachment of the comment, under its own name", async () => {
    const { reply, texts } = files()
    const s = await open({}, reply)
    await begin(s, OPUS, "per ")
    await attach(s, "/docs/notes.txt")
    expect(prompt(s)).toBe("per [notes.txt] ")
    await key(s, ENTER)
    await key(s, ENTER)
    expect(texts).toEqual(["line one\nline two"])
    expect(lastSent(s).attachments).toEqual([expect.objectContaining({ mime: "text/plain", label: "[notes.txt]" })])
  })

  test("a paste keeps its words: inside the comment when they fit, as a text file when they do not", async () => {
    const { reply, texts } = files()
    const s = await open({}, reply)
    const short = Array.from({ length: 12 }, (_, n) => `row ${n}`).join("\n")
    await begin(s, OPUS, "log: ")
    await typeText(s, paste(short))
    await key(s, ENTER)
    const long = Array.from({ length: 400 }, (_, n) => `line number ${n}`).join("\n")
    await begin(s, CODEX, "all of it: ")
    await typeText(s, paste(long))
    await key(s, ENTER)
    await Bun.sleep(10)
    await key(s, ENTER)
    const sent = parseCommentMessage(lastSent(s).text)!
    expect(sent.comments[0]!.text).toBe(`log: ${short}`)
    expect(sent.comments[1]!.text).toStartWith("all of it: [Pasted")
    expect(texts).toEqual([long])
    expect(lastSent(s).attachments[0]!.label).toBe(sent.comments[1]!.text.replace("all of it: ", ""))
  })

  test("typed words over the limit are kept in the editor, not cut", async () => {
    const s = await open()
    await begin(s, OPUS, "")
    await typeText(s, "x".repeat(2100))
    await key(s, ENTER)
    expect(prompt(s)).toHaveLength(2100)
  })

  test("Enter picks an open @ entry and Esc closes the list: neither ends the comment", async () => {
    const { reply } = files((command) => command.type === "files.search" ? { ok: true, result: { files: [{ path: "src/app.ts", kind: "file" }] } } as CommandReply : undefined)
    const s = await open({}, reply)
    const mention = async () => { await typeText(s, "@ap"); await Bun.sleep(250); s.h.app.render() }
    await begin(s, OPUS, "in ")
    await mention()
    expect(has(screen(s.h), "src/app.ts")).toBe(true)
    await key(s, ENTER)
    expect(prompt(s).trim()).toBe("in @src/app.ts")
    await mention()
    await key(s, ESC)
    expect(prompt(s)).toBe("in @src/app.ts @ap")
    await key(s, ESC)
    expect(prompt(s)).toBe("")
  })

  test("the selected row of the list keeps the token's own fill, so its dark letters stay readable", () => {
    const comments = [{ id: 1, quote: OPUS, text: "like [Image #1]", attachments: [{ kind: "image" as const, name: "one.png", label: "[Image #1]", ref: { sha256: "7".repeat(64), bytes: 1, mime: "image/png" } }] }]
    const spans = commentList({ comments, selected: 0, width: 80, maxRows: 9 }, glyphs({})).flat()
    expect(spans.find((span) => span.text === "[Image #1]")?.bg).toBe("accent")
    expect(spans.find((span) => span.text.includes("like"))?.bg).toBe("element")
  })

  test("the sent message draws a comment's token as a chip and names a file that has none", async () => {
    const parsed = parseCommentMessage(buildCommentMessage({ comments: [{ id: 1, quote: OPUS, text: "like [Image #1]" }], general: "go" }))!
    const rows = sentRows({ parsed, width: 80, style: { layout: "quiet", icon: "", lead: "›", label: "", tint: false }, expanded: false, attachments: [{ mime: "image/png", label: "[Image #1]" }, { mime: "image/png", name: "loose.png" }] }, glyphs({}))
    expect(rows.flat().find((span) => span.text === "[Image #1]")?.bg).toBe("accent")
    expect(rows.map((row) => row.map((span) => span.text).join("")).join("\n")).toContain("■ loose.png")
  })

  test("the sent message draws a file only in the comment it goes with, or in the note, wherever else its token is named", async () => {
    const chips = async (s: Scene) => {
      await key(s, ENTER)
      const { text, attachments } = lastSent(s)
      s.talk.emit({ type: "turn.started", turnId: "turn_mine", queueId: "queue_mine" })
      s.talk.emit({ type: "item.started", turnId: "turn_mine", itemId: "itm_mine", kind: "user_message" })
      s.talk.emit({ type: "item.completed", turnId: "turn_mine", itemId: "itm_mine", status: "ok", text, attachments: attachments as never })
      s.h.app.render()
      return s.h.frames.at(-1)!.filter((row) => row.some((span) => span.bg === "accent" && span.text === "[Image #1]")).map((row) => row.map((span) => span.text).join("").trim())
    }
    const s = await open()
    await namedAndOwned(s)
    expect(await chips(s)).toEqual([expect.stringMatching(/mine \[Image #1\]$/)])
    const other = await open()
    await attach(other, "/shots/one.png")
    await begin(other, OPUS, "compare with [Image #1]")
    await key(other, ENTER)
    expect(await chips(other)).toEqual([expect.not.stringContaining("compare")])
  })

  /** The same session in a new terminal, with the draft the last one saved. */
  async function restart(s: Scene, reply: SceneOptions["reply"]) {
    const again = await scene(SIZE, { ...(reply ? { reply } : {}), dataDir: s.dataDir, directory: s.directory, sessionId: s.h.sessionId, replay: s.log })
    await again.h.app.start()
    await Bun.sleep(10)
    again.h.app.render()
    return again
  }
  /** Which comment each file of the sent message stands in: its number, or 0 for the note. */
  const where = (sent: Sent) => sent.attachments.map(({ at }) => {
    const head = sent.text.lastIndexOf("<comment n=", at)
    return head >= 0 && sent.text.indexOf("</comment>", head) >= at! ? Number(/\d+/.exec(sent.text.slice(head))![0]) : 0
  })
  /** The first comment only names the token; the second one, under it in the list until `K`, has the file. */
  async function namedAndOwned(s: Scene) {
    await begin(s, OPUS, "mine ")
    await attach(s, "/shots/one.png")
    await key(s, ENTER)
    await begin(s, CODEX, "like [Image #1]")
    await key(s, ENTER)
    await key(s, ALT_L)
    await key(s, "\x1b[B")
    await key(s, "K")
    await key(s, ESC)
  }

  test("a comment that only names another one's token does not take its file, before or after it", async () => {
    const s = await open()
    await namedAndOwned(s)
    await key(s, ENTER)
    expect(parseCommentMessage(lastSent(s).text)!.comments.map((one) => one.text)).toEqual(["like [Image #1]", "mine [Image #1]"])
    expect(where(lastSent(s))).toEqual([2])
  })

  test("nor does it with a wording of the user's or an entry that puts the words first", async () => {
    const s = await open({ profile: { commentTemplate: "Read [Image #1]:\\n{note}\\n{comments}", commentEntry: '<comment n="{n}">\\n{text}\\n{quote}\\n</comment>' } })
    await namedAndOwned(s)
    await key(s, ENTER)
    expect(where(lastSent(s))).toEqual([2])
  })

  test("the prompt's own image stays in the prompt when a comment names it", async () => {
    const s = await open()
    await attach(s, "/shots/one.png")
    await begin(s, OPUS, "compare with [Image #1]")
    await key(s, ENTER)
    await key(s, ENTER)
    expect(where(lastSent(s))).toEqual([0])
  })

  test("a new file never takes a token that is already written in a quote, a comment or the prompt", async () => {
    const quote = "Open [notes.txt] and check the list first."
    const s = await open({ exchanges: [["Look", `${quote}\n\nOther passage stays here.`]] })
    await typeText(s, "see [Image #1] ")
    await begin(s, quote, "as in [Image #2]")
    await key(s, ENTER)
    await begin(s, "Other passage stays here.", "use ")
    await attach(s, "/docs/notes.txt")
    await attach(s, "/shots/one.png")
    expect(prompt(s)).toBe("use [notes.txt #2] [Image #3] ")
  })

  test("a queued message pulled back gives the file to the comment that has it, not to one that names it", async () => {
    const { reply } = files((command) => command.type === "queue.remove" ? { ok: true } : undefined)
    const s = await open({}, reply)
    await namedAndOwned(s)
    await key(s, ENTER)
    const { text, attachments } = lastSent(s)
    const ahead = "[while the session was stopped, this happened]\nx\n\n[the user's message]\n"
    s.talk.emit({ type: "turn.started", turnId: "turn_other", queueId: "queue_other" })
    s.talk.emit({ type: "queue.added", queueId: "queue_mine", text: ahead + text, displayText: text, authorityText: text, attachments: attachments.map((file) => ({ ...file, at: file.at! + ahead.length })) as never })
    s.talk.emit({ type: "queue.changed", queue: [{ queueId: "queue_mine", preview: "this", attachments: 1 }] })
    await key(s, "\x1b[1;3A")
    await Bun.sleep(5)
    s.talk.emit({ type: "queue.changed", queue: [] })
    await key(s, ENTER)
    expect(s.h.sentOf("user.submit")).toHaveLength(2)
    expect(where(lastSent(s))).toEqual([2])
  })

  test("so does a saved draft", async () => {
    const { reply } = files()
    const s = await open({}, reply)
    await namedAndOwned(s)
    await attach(s, "/shots/two.png")
    await Bun.sleep(450)
    const again = await scene(SIZE, { reply, dataDir: s.dataDir, directory: s.directory, sessionId: s.h.sessionId, replay: s.log })
    await again.h.app.start()
    await Bun.sleep(10)
    await key(again, ENTER)
    expect(where(lastSent(again))).toEqual([2, 0])
  })

  test("a comment being typed comes back whole after a restart: a long paste, and the image after it", async () => {
    const { reply, texts } = files()
    const s = await open({}, reply)
    const long = Array.from({ length: 400 }, (_, n) => `line number ${n}`).join("\n")
    await begin(s, OPUS, "log ")
    await typeText(s, paste(long))
    await typeText(s, " and ")
    await attach(s, "/shots/one.png")
    await Bun.sleep(450)
    const again = await scene(SIZE, { reply, dataDir: s.dataDir, directory: s.directory, sessionId: s.h.sessionId, replay: s.log })
    await again.h.app.start()
    await Bun.sleep(10)
    expect(has(screen(again.h), "stash")).toBe(false)
    // As it was: the paste under its label, the typed words and the image around it.
    expect(prompt(again).trim()).toBe(`log [Pasted Content ${long.length} chars] and [Image #1]`)
    await key(again, ENTER)
    await Bun.sleep(10)
    expect(prompt(again)).toBe("")
    await key(again, ENTER)
    expect(texts).toEqual([long])
    expect(parseCommentMessage(lastSent(again).text)!.comments[0]!.text).toBe(`log [Pasted Content ${long.length} chars] and [Image #1]`)
    expect(lastSent(again).attachments).toHaveLength(2)
  })

  test("the file of a restored paste is the one that was pasted: first indentation, last line break and all", async () => {
    const { reply, texts } = files()
    const s = await open({}, reply)
    const code = `    def first():\n${"        return 1\n".repeat(300)}`
    await begin(s, OPUS, "")
    await typeText(s, paste(code))
    await Bun.sleep(450)
    const again = await restart(s, reply)
    await key(again, ENTER)
    await Bun.sleep(10)
    expect(texts).toEqual([code])
  })

  /** A terminal whose saved draft arrives only when `release` is called. */
  async function late(s: Scene, reply: (command: CommandInput) => CommandReply | undefined) {
    let release = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const again = await scene(SIZE, { reply: ((command: CommandInput) => command.type === "draft.get" ? gate.then(() => reply(command)) : reply(command)) as SceneOptions["reply"], dataDir: s.dataDir, directory: s.directory, sessionId: s.h.sessionId, replay: s.log })
    const started = again.h.app.start()
    await Bun.sleep(5)
    again.h.app.render()
    return { again, arrive: async () => { release(); await started; await Bun.sleep(10); again.h.app.render() } }
  }

  test("a saved draft with the same comment but another prompt and file is kept, not taken for the one on screen", async () => {
    const { reply } = files()
    const s = await open({}, reply)
    await typeText(s, "the prompt I had ")
    await attach(s, "/shots/one.png")
    await begin(s, OPUS, "same words")
    await Bun.sleep(450)
    const { again, arrive } = await late(s, reply)
    await begin(again, OPUS, "same words")
    await arrive()
    expect(prompt(again)).toBe("same words")
    expect(has(screen(again.h), "kept in the stash")).toBe(true)
    await key(again, ESC)
    await typeText(again, "\x18o")
    // Back as it was: the comment open on its passage, over the prompt with its file.
    expect(prompt(again)).toBe("same words")
    await key(again, ENTER)
    expect(prompt(again).trim()).toBe("the prompt I had [Image #1]")
    await key(again, ENTER)
    expect(parseCommentMessage(lastSent(again).text)!.comments.map((one) => one.text)).toEqual(["same words"])
    expect(where(lastSent(again))).toEqual([0])
  })

  test("a saved draft that arrives while a comment is typed waits whole in the stash, and comes back with every file in its place", async () => {
    const { reply } = files()
    const s = await open({}, reply)
    await begin(s, OPUS, "saved ")
    await attach(s, "/shots/one.png")
    await key(s, ENTER)
    await typeText(s, "general ")
    await attach(s, "/shots/two.png")
    await begin(s, CODEX, "half ")
    await attach(s, "/docs/design-spec.pdf")
    await Bun.sleep(450)
    const { again, arrive } = await late(s, reply)
    await begin(again, CODEX, "")
    await arrive()
    expect(prompt(again)).toBe("")
    await typeText(again, "new")
    await key(again, ENTER)
    // The one being typed was not touched, and the saved one does not mix with it.
    await typeText(again, "\x18o")
    expect(has(screen(again.h), "send or drop the ones here first")).toBe(true)
    await key(again, ENTER)
    expect(parseCommentMessage(lastSent(again).text)!.comments.map((one) => one.text)).toEqual(["new"])
    await typeText(again, "\x18o")
    expect(prompt(again).trim()).toBe("half [PDF design-spec.pdf]")
    await key(again, ENTER)
    expect(prompt(again).trim()).toBe("general [Image #2]")
    await key(again, ENTER)
    const sent = parseCommentMessage(lastSent(again).text)!
    expect([...sent.comments.map((one) => one.text), sent.note]).toEqual(["saved [Image #1]", "half [PDF design-spec.pdf]", "general [Image #2]"])
    expect(where(lastSent(again))).toEqual([1, 2, 0])
  })

  test("a saved edit that arrives late changes only its own comment, once it is back from the stash", async () => {
    const { reply } = files()
    const s = await open({}, reply)
    await begin(s, OPUS, "first")
    await key(s, ENTER)
    await key(s, ALT_L)
    await key(s, "e")
    await typeText(s, " reworded")
    await Bun.sleep(450)
    const { again, arrive } = await late(s, reply)
    await begin(again, CODEX, "mine")
    await key(again, ENTER)
    await arrive()
    await key(again, ENTER)
    expect(parseCommentMessage(lastSent(again).text)!.comments.map((one) => one.text)).toEqual(["mine"])
    await typeText(again, "\x18o")
    expect(prompt(again)).toBe("first reworded")
    await key(again, ENTER)
    await key(again, ENTER)
    expect(parseCommentMessage(lastSent(again).text)!.comments.map((one) => one.text)).toEqual(["first reworded"])
  })

  test("comments set aside stay aside when their draft arrives late: not sent, and still aside from the stash", async () => {
    const { reply } = files()
    const s = await open({}, reply)
    await begin(s, OPUS, "aside")
    await key(s, ENTER)
    await key(s, "\x03")
    await Bun.sleep(450)
    const { again, arrive } = await late(s, reply)
    await begin(again, CODEX, "mine")
    await key(again, ENTER)
    await arrive()
    await key(again, ENTER)
    expect(parseCommentMessage(lastSent(again).text)!.comments.map((one) => one.text)).toEqual(["mine"])
    await typeText(again, "\x18o")
    await typeText(again, "plain")
    await key(again, ENTER)
    expect(lastSent(again).text).toBe("plain")
    await key(again, ALT_L)
    await key(again, ESC)
    await key(again, ENTER)
    expect(parseCommentMessage(lastSent(again).text)!.comments.map((one) => one.text)).toEqual(["aside"])
  })

  /** A draft with a comment as it is saved, for a user who pastes one to ask about it. */
  const COPIED = buildCommentDraft({ comments: [{ id: 1, quote: "a passage", text: "not mine" }], draft: "", parked: false, limit: 4_000 })

  test("a stashed prompt with a copied draft in it comes back word for word with its file, and makes no comment", async () => {
    const s = await open()
    const words = `why does this fail?\n${COPIED}\nit is in `
    s.h.app.editor.insert(words)
    await attach(s, "/shots/one.png")
    const before = prompt(s)
    await typeText(s, "\x18p")
    expect(prompt(s)).toBe("")
    await typeText(s, "\x18o")
    expect(prompt(s)).toBe(before)
    expect(has(screen(s.h), "■1")).toBe(false)
    await key(s, ENTER)
    expect(lastSent(s).text).toContain("why does this fail?")
    expect(lastSent(s).attachments).toHaveLength(1)
  })

  test("so does a saved draft that only has one pasted in it", async () => {
    const { reply } = files()
    const s = await open({}, reply)
    const words = `why does this fail?\n${COPIED}\nthanks`
    s.h.app.editor.insert(words)
    await typeText(s, "!")
    await Bun.sleep(450)
    expect(prompt(await restart(s, reply))).toBe(`${words}!`)
  })

  test("another session's draft that quotes a copied one leaves the comments pending here alone", async () => {
    const other = "ses_other"
    const saved = buildCommentDraft({ comments: [{ id: 1, quote: "its passage", text: "its comment" }], draft: `look at this:\n${COPIED}`, parked: false, limit: 8_000 })
    const { reply } = files((command) => command.type === "draft.list" ? { ok: true, result: { drafts: [{ sessionId: other, title: "", chars: 9, attachments: 0, preview: "x", updatedAt: 1 }] } } as unknown as CommandReply
      : command.type === "draft.get" && command.sessionId === other ? { ok: true, result: { draft: { text: saved } } } as unknown as CommandReply : undefined)
    const s = await open({}, reply)
    await begin(s, OPUS, "mine")
    await key(s, ENTER)
    await s.h.app.start()
    await Bun.sleep(10)
    await key(s, "\x12")
    await Bun.sleep(10)
    expect(prompt(s)).toContain("its comment")
    await key(s, ENTER)
    expect(parseCommentMessage(lastSent(s).text)!.comments.map((one) => one.text)).toEqual(["mine"])
  })

  test("typed words over the limit stay typed words after a restart: not cut, not turned into a file", async () => {
    const { reply, texts } = files()
    const s = await open({}, reply)
    await begin(s, OPUS, "")
    await typeText(s, "x".repeat(2100))
    await Bun.sleep(450)
    const again = await restart(s, reply)
    await key(again, ENTER)
    expect(prompt(again)).toBe("x".repeat(2100))
    expect(texts).toEqual([])
  })

  test("a comment with more than sixteen images brings them all back, also while it is edited", async () => {
    const { reply } = files()
    const s = await open({}, reply)
    await begin(s, OPUS, "all ")
    for (let n = 0; n < 20; n++) await attach(s, "/shots/one.png")
    await key(s, ENTER)
    await key(s, ALT_L)
    await key(s, "e")
    await typeText(s, "now ")
    await Bun.sleep(450)
    const again = await restart(s, reply)
    expect(prompt(again)).toEndWith("now ")
    await key(again, ENTER)
    await key(again, ENTER)
    expect(new Set(lastSent(again).attachments.map((file) => file.at)).size).toBe(20)
    expect(where(lastSent(again))).toEqual(Array(20).fill(1))
  })

  for (const [what, inComment] of [["a comment", true], ["the prompt", false]] as const) {
    // A comment's draft carries its path; the prompt's draft has nowhere to, so it is named.
    test(`a file that goes by its path ${inComment ? "comes back to" : "and cannot come back to"} ${what} after a restart${inComment ? "" : " is named, not lost in silence"}`, async () => {
      const { reply } = files()
      const s = await open({}, reply)
      if (inComment) await begin(s, OPUS, "see ")
      await attach(s, "/docs/board.excalidraw")
      await Bun.sleep(450)
      const again = await restart(s, reply)
      expect(prompt(again)).toContain("[File: board.excalidraw")
      expect(has(screen(again.h), "attach it again")).toBe(!inComment)
    })
  }

  test("a file that goes by its path comes back to its comments after a restart, the saved one and the one being typed", async () => {
    const { reply } = files()
    const s = await open({}, reply)
    await begin(s, OPUS, "see ")
    await attach(s, "/docs/board.excalidraw")
    await key(s, ENTER)
    await begin(s, CODEX, "and ")
    await attach(s, "/docs/board.excalidraw")
    await Bun.sleep(450)
    const again = await restart(s, reply)
    expect(has(screen(again.h), "attach it again")).toBe(false)
    await key(again, ENTER)
    await key(again, ENTER)
    expect(lastSent(again).text.match(/\[attached file: board\.excalidraw/g)).toHaveLength(2)
  })

  test("a file whose path holds a secret is not kept in a comment's draft, and the restore names it", async () => {
    const path = `/d/ghp_${"a1".repeat(18)}/k.bin`
    const { reply } = files((command) => command.type === "attachment.paste" ? { ok: true, result: { kind: "file", name: "k.bin", path, size: 1, type: "binary" } } as CommandReply : undefined)
    const s = await open({}, reply)
    await begin(s, OPUS, "see ")
    await attach(s, path)
    await Bun.sleep(450)
    const again = await restart(s, reply)
    expect(prompt(again)).toContain("[File: k.bin · 1 B]")
    expect(has(screen(again.h), "B] did not come back")).toBe(true)
  })

  test("in numbered decisions a file stays with the first one that has its token; naming it in another sends one file", async () => {
    const s = await open()
    await key(s, ALT_Q)
    await key(s, "d")
    await typeText(s, "1: like ")
    await attach(s, "/shots/one.png")
    await typeText(s, ", 2: compare with [Image #1]")
    await key(s, ENTER)
    await key(s, ENTER)
    expect(parseCommentMessage(lastSent(s).text)!.comments).toHaveLength(2)
    expect(where(lastSent(s))).toEqual([1])
  })

  /** A paste the service answers late, and what the user does meanwhile. */
  const slow = () => {
    const { reply } = files()
    return ((command: CommandInput) => {
      const now = command.type === "attachment.clipboard" ? { ok: true, result: { attachment: FILES["/shots/two.png"]!.attachment, name: "clipboard.png" } } as CommandReply : reply(command)
      return command.type.startsWith("attachment.") ? new Promise((done) => setTimeout(() => done(now), 40)) : now
    }) as typeof reply
  }
  const arrives = async (s: Scene) => { await Bun.sleep(120); s.h.app.render() }

  for (const [what, path] of [["an image", "/shots/one.png"], ["a text file", "/docs/notes.txt"]] as const) {
    test(`${what} still arriving when the comment is closed goes nowhere, and says so`, async () => {
      const s = await open({}, slow())
      await begin(s, OPUS, "one ")
      void s.h.app.onInput(paste(path))
      await Bun.sleep(5)
      await key(s, ESC)
      await begin(s, CODEX, "two ")
      await arrives(s)
      expect(prompt(s)).toBe("two ")
      expect(has(screen(s.h), "not attached")).toBe(true)
      await key(s, ESC)
      expect(prompt(s)).toBe("")
    })

    test(`Enter waits for ${what} still arriving`, async () => {
      const s = await open({}, slow())
      await begin(s, OPUS, "one ")
      void s.h.app.onInput(paste(path))
      await Bun.sleep(5)
      await key(s, ENTER)
      await arrives(s)
      expect(prompt(s)).toBe("")
      await key(s, ENTER)
      await arrives(s)
      const sent = lastSent(s)
      expect(parseCommentMessage(sent.text)!.comments[0]!.text).toStartWith("one [")
      expect(sent.attachments).toHaveLength(1)
    })
  }

  test("the clipboard's image does not follow the user out of the comment it was pasted in", async () => {
    const s = await open({}, slow())
    await begin(s, OPUS, "one ")
    void s.h.app.onInput("\x16")
    await Bun.sleep(5)
    expect(s.h.sentOf("attachment.clipboard")).toHaveLength(1)
    await key(s, ESC)
    await arrives(s)
    expect(prompt(s)).toBe("")
  })

  test("a file refused after Enter leaves the comment open instead of saving it without the file", async () => {
    const { reply } = files()
    const s = await open({}, ((command: CommandInput) => command.type === "attachment.paste" ? new Promise((done) => setTimeout(() => done({ ok: false, error: { code: "invalid_command", message: "too big" } }), 40)) : reply(command)) as typeof reply)
    await begin(s, OPUS, "one ")
    void s.h.app.onInput(paste("/shots/one.png"))
    await Bun.sleep(5)
    await key(s, ENTER)
    await arrives(s)
    expect(prompt(s)).toBe("one ")
  })
})
