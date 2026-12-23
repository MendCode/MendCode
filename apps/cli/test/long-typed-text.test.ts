import { describe, expect, test } from "bun:test"
import type { CommandInput, CommandReply } from "@mendcode/client"
import { inlineTexts, splitLongText } from "@mendcode/protocol/wire"
import { moveLongText, moveTextFiles } from "../src/ui/app/paste-upload"
import { composeSubmission } from "../src/view/attachments"

/** A daemon that keeps the texts it is sent, pieces joined, under a hash per file. */
function uploads() {
  const stored = new Map<string, string>()
  let pieces: Buffer[] = []
  const send = async (command: CommandInput): Promise<CommandReply> => {
    if (command.type !== "attachment.put") throw new Error(`unexpected ${command.type}`)
    pieces.push(Buffer.from(command.data, "base64"))
    if (command.part && !command.part.last) return { ok: true, result: { received: 1 } }
    const whole = Buffer.concat(pieces)
    pieces = []
    const sha256 = String(stored.size + 1).padStart(64, "0")
    stored.set(sha256, whole.toString("utf8"))
    return { ok: true, result: { attachment: { sha256, bytes: whole.length, mime: "text/plain" }, name: command.name } }
  }
  /** The message as an engine that reads text gets it. */
  const read = (message: ReturnType<typeof composeSubmission>) => inlineTexts(message.text, message.attachments, new Map(message.attachments.flatMap((ref, index) => ref.mime === "text/plain" ? [[index, stored.get(ref.sha256)!] as const] : []))).text
  return { stored, send, read }
}

const long = (chars: number, end: string) => "una línea larga con ñ 🙂\n".repeat(Math.ceil(chars / 25)).slice(0, chars - end.length) + end

describe("typed text over 64 KB", () => {
  test("goes whole: the prompt keeps its beginning and a label, the rest is an attachment read right there", async () => {
    const daemon = uploads()
    const text = long(500_000, "THE-END")
    const moved = await moveLongText({ send: daemon.send, text, pastes: [], typed: true, labels: [] })
    if (!moved || "error" in moved) throw new Error("not moved")
    const { head, label } = splitLongText(text)
    expect(moved.text).toBe(head + label)
    expect(daemon.read(composeSubmission(moved.text, moved.attachments)).replace(label, "")).toBe(text)
  })

  test("an image and a paste named in it keep their labels in the prompt", async () => {
    const daemon = uploads()
    const text = `[Image #1] ${long(80_000, "A")} [Pasted Content 10 chars] ${long(40_000, "B")}`
    const moved = await moveLongText({ send: daemon.send, text, pastes: [{ label: "[Pasted Content 10 chars]", text: "0123456789" }], typed: true, labels: ["[Image #1]"] })
    if (!moved || "error" in moved) throw new Error("not moved")
    expect(moved.text).toContain("[Image #1]")
    expect(moved.text).toContain("[Pasted Content 10 chars]")
    expect(moved.pastes).toHaveLength(1)
    expect(moved.text.length).toBeLessThan(65_536)
  })

  test("a shorter text full of quotes and line breaks is moved too: escaped, it would not fit in a stored message", async () => {
    const daemon = uploads()
    const text = '"a":1,\n'.repeat(8_500)
    const moved = await moveLongText({ send: daemon.send, text, pastes: [], typed: true, labels: [] })
    if (!moved || "error" in moved) throw new Error("not moved")
    expect(JSON.stringify(moved.text).length).toBeLessThan(76_000)
    expect(daemon.read(composeSubmission(moved.text, moved.attachments)).replace(moved.attachments[0]!.label!, "")).toBe(text)
  })

  test("two stretches of the same length around an image each keep their own label and text", async () => {
    const daemon = uploads()
    const text = `${"a".repeat(80_000)}[Image #1]${"b".repeat(80_000)}`
    const moved = await moveLongText({ send: daemon.send, text, pastes: [], typed: true, labels: ["[Image #1]"] })
    if (!moved || "error" in moved) throw new Error("not moved")
    const labels = moved.attachments.map((item) => item.label!)
    expect(new Set(labels).size).toBe(2)
    expect(labels.reduce((read, label) => read.replace(label, ""), daemon.read(composeSubmission(moved.text, moved.attachments)))).toBe(text)
  })

  test("where nothing can be attached (a shell line, an answer) it is refused with its size", async () => {
    const daemon = uploads()
    expect(await moveLongText({ send: daemon.send, text: "x".repeat(70_000), pastes: [], typed: false, labels: [] })).toEqual({ error: "the text is 69 KB; here it can be at most 64 KB · trim it, or save it to a file and mention it with @" })
    expect(daemon.stored.size).toBe(0)
  })

  test("where nothing can be attached a paste is never left as its label: it expands, or is refused with its size", async () => {
    const daemon = uploads()
    const paste = (text: string) => ({ send: daemon.send, text: "[Pasted Content]", pastes: [{ label: "[Pasted Content]", text }], typed: false, labels: [] })
    expect(await moveLongText(paste('"'.repeat(45_000)))).toBeUndefined()
    expect(await moveLongText(paste("x".repeat(70_000)))).toEqual({ error: expect.stringContaining("69 KB") })
    expect(daemon.stored.size).toBe(0)
  })

  test("over 4 MB it says how much it is and the limit", async () => {
    const daemon = uploads()
    expect(await moveLongText({ send: daemon.send, text: "x".repeat(5 * 1024 * 1024), pastes: [], typed: true, labels: [] })).toEqual({ error: "the message is 5.0 MB, over the 4 MB limit · save it to a file and mention it with @" })
    // The beginning that would stay in the prompt counts too.
    expect(await moveLongText({ send: daemon.send, text: "x".repeat(4 * 1024 * 1024 + 1), pastes: [], typed: true, labels: [] })).toHaveProperty("error")
  })
})

describe("attached text files next to a long message", () => {
  test("a file that does not fit goes as an attachment under its token; the typed text is untouched", async () => {
    const daemon = uploads()
    const text = `${"t".repeat(60_000)} [plan.md] and tell me`
    const content = long(111_249, "END-OF-FILE")
    const files = await moveTextFiles({ send: daemon.send, length: text.length, attachments: [{ kind: "text", name: "plan.md", content, label: "[plan.md]" }] })
    if ("error" in files) throw new Error(files.error)
    const message = composeSubmission(text, files.attachments)
    expect(message.text).toBe(text)
    expect(message.attachments).toEqual([expect.objectContaining({ mime: "text/plain", name: "plan.md.txt", label: "[plan.md]" })])
    expect(daemon.read(message)).toContain(`[plan.md]${content} and tell me`)
  })

  test("a small file stays in the message", async () => {
    const daemon = uploads()
    const attachments = [{ kind: "text" as const, name: "a.txt", content: "notes", label: "[a.txt]" }]
    expect(await moveTextFiles({ send: daemon.send, length: 10, attachments })).toEqual({ attachments })
    expect(daemon.stored.size).toBe(0)
  })
})

test("a long text is never cut inside a character", () => {
  const text = "🙂".repeat(5_000)
  const { head, rest } = splitLongText(`a${text}`)
  expect(head + rest).toBe(`a${text}`)
  expect(head.isWellFormed() && rest.isWellFormed()).toBe(true)
})
