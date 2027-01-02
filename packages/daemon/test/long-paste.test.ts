import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import type { TurnInput } from "@mendcode/kernel"
import { inlineTexts, onlyPasted, pastedText } from "@mendcode/protocol"
import { CLAUDE_MODELS } from "../src/claude-models"
import { startDaemon } from "../src/daemon"
import { boot, openSession, stop, until, type NativeHarness } from "./native-harness"

let h: NativeHarness | undefined
afterEach(async () => { await h?.cleanup(); h = undefined })

test("a long paste sent as a text attachment reaches the native model whole, where its label stands, in this turn and the next", async () => {
  h = await boot({ steps: [stop("read it"), stop("still have it")] })
  const sessionId = await openSession(h)
  const paste = `${"una línea del registro\n".repeat(5_000)}END-OF-PASTE`
  const put = await h.client.send({ type: "attachment.put", name: "paste-1.txt", data: Buffer.from(paste).toString("base64") })
  expect(put.ok).toBe(true)
  const attachment = (put as unknown as { result: { attachment: Record<string, unknown> } }).result.attachment
  const label = "[Pasted Content 115012 chars]"
  const text = `look at ${label} and tell me`
  const ack = await h.client.send({ type: "user.submit", sessionId, text, attachments: [{ ...attachment, label, at: `look at ${label}`.length } as never] })
  expect(ack.ok).toBe(true)
  await until(() => h!.requests.length === 1 && h!.store.turns.list(sessionId).every((turn) => turn.status !== "running"))
  const last = h.requests[0]!.messages.at(-1) as { layout?: Array<{ text?: string }> }
  const first = (last.layout ?? []).map((part) => part.text ?? "").join("")
  expect(first).toContain("END-OF-PASTE")
  // An adapter that reads only the text gets it too.
  expect((last as { content?: string }).content).toContain("END-OF-PASTE")
  expect(first.indexOf(label)).toBeLessThan(first.indexOf("END-OF-PASTE"))
  expect(first.indexOf("END-OF-PASTE")).toBeLessThan(first.indexOf("and tell me"))
  // The transcript keeps the short message; the next request still carries the paste from the attachment.
  await h.client.send({ type: "user.submit", sessionId, text: "and now?", attachments: [] })
  await until(() => h!.requests.length === 2)
  expect(JSON.stringify(h.requests[1]!.messages)).toContain("END-OF-PASTE")
})

test("for an engine that reads text, each text attachment goes back after its label; one whose label is gone goes at the end", () => {
  const bytes = new TextEncoder().encode("PASTED")
  const refs = [{ label: "[P1]", at: 7, mime: "text/plain" }, { mime: "image/png" }, { label: "[gone]", mime: "text/plain" }]
  const texts = new Map([[0, pastedText(bytes)], [2, pastedText(new TextEncoder().encode("LATE"))]])
  const out = inlineTexts("see [P1] then", refs, texts)
  expect(out.text).toBe("see [P1]\n<pasted>\nPASTED\n</pasted>\n then\n<pasted>\nLATE\n</pasted>\n")
  expect(out.refs).toEqual([{ mime: "image/png" }])
})

test("two pastes and nothing else read in the order of their labels, whatever the order of the attachments", () => {
  const refs = [{ label: "[P1]", at: 9 }, { label: "[P2]", at: 4 }]
  expect(onlyPasted("[P2] [P1]", refs, new Map([[0, "first"], [1, "second"]]))).toBe("secondfirst")
  expect(onlyPasted("mira [P1]", [{ label: "[P1]", at: 9 }], new Map([[0, "first"]]))).toBeUndefined()
})

test("a message that is only a long paste gives another program's engine the paste as the user's words, apart from what it authorizes", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mendcode-only-paste-"))
  const turns: TurnInput[] = []
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "d.sock"), extensionsEnabled: false, log() {}, models: { selectable: true, list: () => CLAUDE_MODELS, defaults: { model: "claude-opus" } }, info: { engine: "native" }, engine: () => ({ needsCompaction: () => false, async compact() { return { status: "ok" } }, async runShell() { return { status: "ok" } }, async runTurn(turn) { turns.push(turn); return { status: "ok" } } }) })
  const client = createClient({ name: "only-paste", socketPath: daemon.socketPath })
  try {
    await client.connect()
    const created = await client.send({ type: "session.create", directory: dir })
    const sessionId = (created as unknown as { result: { sessionId: string } }).result.sessionId as never
    const paste = "arregla el test que falla y dime qué cambió\n".repeat(300)
    const put = await client.send({ type: "attachment.put", name: "paste-1.txt", data: Buffer.from(paste).toString("base64") })
    const attachment = (put as unknown as { result: { attachment: Record<string, unknown> } }).result.attachment
    const label = "[Pasted Content 13200 chars]"
    const say = async (text: string) => {
      const before = turns.length
      expect((await client.send({ type: "user.submit", sessionId, text, attachments: [{ ...attachment, label, at: text.indexOf(label) + label.length } as never] })).ok).toBe(true)
      await until(() => turns.length > before)
      return turns.at(-1)!
    }
    const only = await say(label)
    expect(only.text).toContain("arregla el test")
    expect(only.authority?.text).toBe(label)
    expect(only.authority?.pasted).toContain("arregla el test")
    // With words of their own next to it, those are the ones judged.
    expect((await say(`what is this? ${label}`)).authority?.pasted).toBeUndefined()
  } finally {
    await client.close()
    await daemon.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})
