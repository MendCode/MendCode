import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { attachmentPlacementProblem, inlineTexts, splitLongText, TEXT_PUT_MAX_BYTES, type BlobRef } from "@mendcode/protocol"
import { fitPrompt, MAX_ATTACHMENTS, type PromptPiece } from "../src/http-prompt"
import { remoteTokens } from "../src/remote"
import { boot, openSession, stop, type NativeHarness, type Step } from "./native-harness"

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })

async function rest(steps: Step[]) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "mend-long-rest-")))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const token = remoteTokens(dir).create({ name: "full" }).token
  const h: NativeHarness = await boot({ steps, http: true, dir })
  cleanup.push(() => h.cleanup())
  const sessionId = await openSession(h)
  const post = async (route: string, value: unknown) => {
    const response = await h.daemon.httpAdapter!.fetch(new Request(`http://127.0.0.1:4096${route}`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(value) }))
    if (!response) throw new Error("unexpected upgrade")
    return response
  }
  const read = (index: number) => (h.requests[index]!.messages.at(-1) as { content?: string }).content!
  const shown = async () => {
    const response = await h.daemon.httpAdapter!.fetch(new Request(`http://127.0.0.1:4096/session/${sessionId}/message`, { headers: { Authorization: `Bearer ${token}` } }))
    const rows = await response!.json() as Array<{ info: { role: string }; parts: Array<{ type: string; text?: string }> }>
    return rows.filter((row) => row.info.role === "user").map((row) => row.parts.filter((part) => part.type === "text").map((part) => part.text).join("\n"))
  }
  return { h, sessionId, post, read, shown }
}

const line = "una línea del informe, con acentos y ñ 🙂\n"
const long = (chars: number, end: string) => line.repeat(Math.ceil(chars / line.length)).slice(0, chars - end.length) + end
const dataUrl = (text: string) => `data:text/markdown;base64,${Buffer.from(text).toString("base64")}`

test("a long message with a Markdown file of 111,249 characters reaches the model whole, and the chat shows the text and the file's name", async () => {
  const t = await rest([stop("read")])
  const text = long(60_000, "END-OF-TEXT"), file = long(111_249, "END-OF-FILE")
  const response = await t.post(`/session/${t.sessionId}/message`, { parts: [{ type: "text", text }, { type: "file", mime: "text/markdown", filename: "plan.md", url: dataUrl(file) }] })
  expect(response.status).toBe(200)
  expect(t.read(0)).toContain(text)
  expect(t.read(0)).toContain(file)
  // The file did not take the message's room: the text is still whole in the chat.
  const stored = t.h.store.readAfter(t.sessionId, 0, 50).flatMap((event) => event.type === "item.completed" && "text" in event && typeof event.text === "string" ? [event.text] : [])
  expect(stored.includes(`${text}\n[file plan.md]`)).toBe(true)
})

test("a small file beside a long message goes apart, and the message stays whole in the chat", async () => {
  const text = long(60_000, "END-OF-TEXT")
  for (const files of [["a.txt"], ["a.txt", "b.txt"]]) {
    const t = await rest([stop("read")])
    const parts = files.map((filename) => ({ type: "file", mime: "text/plain", filename, url: dataUrl(long(100, filename)) }))
    expect((await t.post(`/session/${t.sessionId}/message`, { parts: [{ type: "text", text }, ...parts] })).status).toBe(200)
    expect(t.read(0)).toContain(text)
    for (const name of files) expect(t.read(0)).toContain(long(100, name))
    const stored = t.h.store.readAfter(t.sessionId, 0, 50).flatMap((event) => event.type === "item.completed" && "text" in event && typeof event.text === "string" ? [event.text] : [])
    expect(stored.includes([text, ...files.map((name) => `[file ${name}]`)].join("\n"))).toBe(true)
  }
})

test("a message of one million characters is read whole, on both message routes; the chat keeps its beginning and a label", async () => {
  const t = await rest([stop("one"), stop("two")])
  const text = long(1_000_000, "END-OF-TEXT")
  expect((await t.post(`/session/${t.sessionId}/message`, { parts: [{ type: "text", text }] })).status).toBe(200)
  expect((await t.post(`/api/session/${t.sessionId}/prompt`, { prompt: { text } })).status).toBe(200)
  const { head, label, rest: tail } = splitLongText(text)
  for (const index of [0, 1]) expect(t.read(index)).toContain(`${head}${label}\n<pasted>\n${tail}\n</pasted>`)
  expect(await t.shown()).toEqual([head + label, head + label])
})

test("two long files with the same name are each read under their own label", async () => {
  const t = await rest([stop("read")])
  const files = ["FIRST", "SECOND"].map((end) => ({ type: "file", mime: "text/plain", filename: "log.txt", url: dataUrl(long(90_000, end)) }))
  expect((await t.post(`/session/${t.sessionId}/message`, { parts: [{ type: "text", text: "compare" }, ...files] })).status).toBe(200)
  const content = t.read(0)
  expect(content.indexOf("FIRST")).toBeGreaterThan(0)
  expect(content.indexOf("SECOND")).toBeGreaterThan(content.lastIndexOf("[file log.txt]"))
  expect(content.indexOf("FIRST")).toBeLessThan(content.lastIndexOf("[file log.txt]"))
})

test("small text and files stay in the message, with nothing stored apart", async () => {
  const t = await rest([stop("read")])
  expect((await t.post(`/session/${t.sessionId}/message`, { parts: [{ type: "text", text: "read it" }, { type: "file", mime: "text/plain", filename: "a.txt", url: dataUrl("notes") }] })).status).toBe(200)
  expect(t.read(0)).toContain("read it\nFile a.txt:\nnotes")
  expect(t.read(0)).not.toContain("<pasted>")
})

test("text only the chat shows stays whole in it and never reaches the model; more than the chat holds is refused, not cut", async () => {
  const t = await rest([stop("read")])
  const notes = ["ONE", "TWO"].map((end) => ({ type: "text", text: "n".repeat(16_000 - end.length) + end, ignored: true }))
  expect((await t.post(`/session/${t.sessionId}/message`, { parts: [{ type: "text", text: "go" }, ...notes] })).status).toBe(200)
  expect(await t.shown()).toEqual([["go", ...notes.map((note) => note.text)].join("\n")])
  expect(JSON.stringify(t.h.requests[0]!.messages)).not.toContain("nnn")
  const over = await t.post(`/session/${t.sessionId}/message`, { parts: [{ type: "text", text: "go" }, { type: "text", text: long(90_000, "HIDDEN-END"), ignored: true }] })
  expect(over.status).toBe(400)
  expect((await over.json()).error.message).toContain("ignored text cannot be shortened")
  expect(t.h.requests).toHaveLength(1)
})

test("as many long parts as a request takes are all read whole, with instructions and an empty file among them", async () => {
  const t = await rest([stop("one"), stop("two"), stop("three")])
  const parts = (count: number, chars: number) => Array.from({ length: count }, (_, index) => ({ type: "text", text: `${"x".repeat(chars)}END-${index}.` }))
  const system = `${"s".repeat(3_000)}END-SYSTEM`
  expect((await t.post(`/session/${t.sessionId}/message`, { system, parts: parts(32, 3_000) })).status).toBe(200)
  for (const end of [...Array.from({ length: 32 }, (_, index) => `END-${index}.`), "END-SYSTEM"]) expect(t.read(0)).toContain(end)
  // Quotes and line breaks are stored escaped, so they take more room than their length says.
  const code = '"a":1,\n'.repeat(8_500)
  expect((await t.post(`/session/${t.sessionId}/message`, { parts: [{ type: "text", text: `${code}END-CODE` }] })).status).toBe(200)
  expect(t.read(1)).toContain("END-CODE")
  const empty = { type: "file", mime: "text/plain", filename: "empty.txt", url: "data:text/plain;base64," }
  expect((await t.post(`/session/${t.sessionId}/message`, { parts: [...parts(1, 64_000), empty] })).status).toBe(200)
  expect(t.read(2)).toContain("END-0.")
  expect(t.read(2)).toContain("File empty.txt:")
})

test("a text and a file are limited by their own bytes: accents count as two, and a percent-encoded file as what it decodes to", async () => {
  const t = await rest([stop("read")])
  const over = "é".repeat(TEXT_PUT_MAX_BYTES / 2 + 1)
  const text = await t.post(`/session/${t.sessionId}/message`, { parts: [{ type: "text", text: over }] })
  expect((await text.json()).error.message).toBe("parts.0.text is too long; the limit is 4,194,304")
  expect((await (await t.post(`/api/session/${t.sessionId}/prompt`, { prompt: { text: over } })).json()).error.message).toBe("prompt.text is too long; the limit is 4,194,304")
  const file = (url: string) => t.post(`/session/${t.sessionId}/message`, { parts: [{ type: "file", mime: "text/plain", filename: "big.txt", url }] })
  expect((await (await file(dataUrl(over))).json()).error.message).toBe("big.txt is too long; the limit of a file is 4,194,304 bytes")
  expect(t.h.requests).toHaveLength(0)
  expect((await file(`data:text/plain,${"%20".repeat(2 * 1024 * 1024)}END`)).status).toBe(200)
  expect(t.read(0)).toContain("END")
})

test("what is over the limit names the field and the limit, and only a prompt may be that large", async () => {
  const t = await rest([])
  const over = await t.post(`/session/${t.sessionId}/message`, { parts: [{ type: "text", text: "x".repeat(TEXT_PUT_MAX_BYTES + 1) }] })
  expect(over.status).toBe(400)
  expect((await over.json()).error.message).toBe("parts.0.text is too long; the limit is 4,194,304")
  const shell = await t.post(`/session/${t.sessionId}/shell`, { agent: "build", command: "x".repeat(300_000) })
  expect(shell.status).toBe(413)
  expect((await shell.json()).error.message).toBe("The request body is over the 256 KiB limit")
  expect(t.h.requests).toHaveLength(0)
})

test("a file goes where it stood, also when the message names it with the same words", async () => {
  const put = async (_name: string, bytes: Uint8Array) => ({ sha256: "0".repeat(64), bytes: bytes.length, mime: "text/plain" }) as BlobRef
  const said = `see [file a.txt] ${"w".repeat(60_000)}`
  const fitted = await fitPrompt([{ text: "Be brief.", model: true, shown: true }, { text: said, model: true, shown: true }, { text: "one", file: "a.txt", model: true, shown: true }, { text: "two", file: "a.txt", model: true, shown: true }], put)
  expect(attachmentPlacementProblem(fitted.text, fitted.attachments)).toBeUndefined()
  const read = inlineTexts(fitted.text, fitted.attachments, new Map(fitted.attachments.map((_, index) => [index, `<${index}>`]))).text
  expect(read).toBe(`Be brief.\n${said}\n[file a.txt]<0>\n[file a.txt]<1>`)
})

test("small files stay in the message when moving them would take more room than it gives", async () => {
  const t = await rest([stop("read")])
  const files = Array.from({ length: 10 }, (_, index) => ({ type: "file", mime: "text/plain", filename: "a", url: dataUrl(`small-${index}...`) }))
  const ignored = "i".repeat(37_000)
  const reply = await t.post(`/session/${t.sessionId}/message`, { parts: [{ type: "text", text: `${"w ".repeat(2_500)}END-OF-TEXT` }, { type: "text", text: ignored, ignored: true }, ...files] })
  expect(reply.status).toBe(200)
  expect(t.read(0)).toContain("END-OF-TEXT")
  for (let index = 0; index < 10; index++) expect(t.read(0)).toContain(`File a:\nsmall-${index}...`)
  expect((await t.shown())[0]).toContain(ignored)
})

test("as many files as a message has attachments leave one of them to a long text", async () => {
  const files: PromptPiece[] = Array.from({ length: MAX_ATTACHMENTS }, (_, index) => ({ text: "f".repeat(700), file: `${index}.txt`, model: true, shown: true }))
  const put = async (_name: string, bytes: Uint8Array) => ({ sha256: "0".repeat(64), bytes: bytes.length, mime: "text/plain" }) as never
  const fitted = await fitPrompt([{ text: "t".repeat(200_000), model: true, shown: false }, ...files], put)
  expect(fitted.attachments).toHaveLength(1)
})

test("instructions full of quotes take an attachment before the shorter parts the chat shows", async () => {
  const t = await rest([stop("read")])
  const system = `${'"'.repeat(31_990)}END-SYSTEM`
  const parts = Array.from({ length: MAX_ATTACHMENTS }, (_, index) => ({ type: "text", text: `${"x".repeat(3_000)}END-${index}.` }))
  expect((await t.post(`/session/${t.sessionId}/message`, { system, parts })).status).toBe(200)
  for (const end of ["END-SYSTEM", ...parts.map((_, index) => `END-${index}.`)]) expect(t.read(0)).toContain(end)
})

test("a prompt with too many parts to fit is refused without blaming ignored text it does not have", async () => {
  const t = await rest([])
  const over = await t.post(`/session/${t.sessionId}/message`, { system: '"'.repeat(32_000), parts: Array.from({ length: MAX_ATTACHMENTS }, () => ({ type: "text", text: "x".repeat(32_000) })) })
  expect(over.status).toBe(400)
  expect((await over.json()).error.message).toBe("The message is too long: it has too many parts to shorten, so send fewer or join them")
})
