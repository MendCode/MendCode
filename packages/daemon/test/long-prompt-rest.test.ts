import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { splitLongText, TEXT_PUT_MAX_BYTES } from "@mendcode/protocol"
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

test("text only the chat shows never reaches the model, however long", async () => {
  const t = await rest([stop("read")])
  expect((await t.post(`/session/${t.sessionId}/message`, { parts: [{ type: "text", text: "go" }, { type: "text", text: long(90_000, "HIDDEN-END"), ignored: true }] })).status).toBe(200)
  expect(JSON.stringify(t.h.requests[0]!.messages)).not.toContain("HIDDEN-END")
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
