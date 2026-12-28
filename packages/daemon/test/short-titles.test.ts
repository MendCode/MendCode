import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import { createFauxEngine } from "@mendcode/engine-faux"
import type { SessionId, Settings } from "@mendcode/protocol"
import { startDaemon } from "../src"
import { createSessionMetadata, shortTitle, TITLE_MAX_CHARS } from "../src/session-metadata"

const cleanup: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn() })

test("an answer that is a short title is kept as it is", () => {
  for (const title of ["Planificación universal", "Postgres vs Convex", "Node.js upgrade", "v0.0.23 release", "C# migration plan"]) expect(shortTitle(title)).toBe(title)
  expect(shortTitle("\"Facturas en PC de Ana.\"")).toBe("Facturas en PC de Ana")
})

test("reasoning written in front of the title is asked about again, and dropped from the second answer", async () => {
  expect(shortTitle("We need inspect spec diff.Title: Review test isolation", true)).toBe("Review test isolation")
  expect(shortTitle("The last answer was long, so a Title: line it is.\nTitle: **Review idempotency change**", true)).toBe("Review idempotency change")
  for (const last of [false, true]) expect(shortTitle("Title: Universal planning", last)).toBe("Universal planning")
  // Without the mark nothing is cut out of the model's notes: a dotted code name looks like the end of a sentence.
  for (const said of ["We need inspect spec diff.Review test isolation", "We need inspect node.Buffer before proceeding", "We need inspect System.IO before proceeding", "We need inspect fs.Stats before proceeding", "Title: I can't see it", "Title:", "Let me read Foo.Bar and more"]) for (const last of [false, true]) expect(shortTitle(said, last)).toBeUndefined()
  const t = await service(["We need inspect System.IO before proceeding", "We need name the chat.Title: Buffered file reads"])
  expect(await t.regenerate()).toBe(true)
  expect(t.title()).toBe("Buffered file reads")
  expect(t.asked).toHaveLength(2)
  expect(t.asked[1]!.prompt).toContain("Title: and 2 to 4 words")
})

test("JSON, a sentence and a title too long for the list are no titles", () => {
  expect(shortTitle('{"verdict":"merge","findings":[]}')).toBeUndefined()
  expect(shortTitle("We need read files.{\"spec\":\"# Design\"}")).toBeUndefined()
  expect(shortTitle("Diseñar un modo universal de planificación para CLI y MendCode Space")).toBeUndefined()
  expect(shortTitle("Todavía no tengo el resultado de las pruebas en los datos disponibles; te responderé cuando lo compruebe.")).toBeUndefined()
  expect(shortTitle("")).toBeUndefined()
  for (const json of ['```json\n{"title":"Universal planning"}\n```', '["Universal planning"]', '[{"title":"x"}]', "<think>hm</think>\n```json\n[]\n```", "[1, 2]", "[true]", "[null]", "null", "true", "false"]) for (const said of [json, `Title: ${json}`, `Title:\n${json}`]) for (const last of [false, true]) expect(shortTitle(said, last)).toBeUndefined()
})

test("a short sentence of the model's own, or more words than a list row reads, is no title", () => {
  for (const said of ["I can't see the image.", "I can’t see the image", "Let me inspect the code.", "I'll check the logs", "Sorry, no context", "No puedo ver la imagen.", "Voy a revisar el código", "One two three four five six seven"]) expect(shortTitle(said)).toBeUndefined()
  expect(shortTitle("I can't see the image.Title: Review hold expiry", true)).toBe("Review hold expiry")
  // More of the same answer, or the end of a dotted name, is no title either.
  for (const said of ["I can't see the image. Please upload it.", "I can't see the image. Upload it again", "We need look at how the reader uses System.IO", "Rewrite how every reader of the project uses System.IO"]) for (const last of [false, true]) expect(shortTitle(said, last)).toBeUndefined()
  for (const title of ["Let's Encrypt renewal", "I/O errors", "iOS build", "[WIP] tag filter", "Sorting chats", "Needs you page"]) expect(shortTitle(title)).toBe(title)
})

async function service(answers: string[], settings: Settings = {}, name = "mend-titles-", turns = 1) {
  const dir = mkdtempSync(path.join(tmpdir(), name))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "d.sock"), engine: ({ clock }) => createFauxEngine({ clock, deltaMs: 1 }) })
  cleanup.push(() => daemon.stop())
  const client = createClient({ socketPath: daemon.socketPath, name: "titles-test" })
  await client.connect()
  cleanup.push(() => client.close())
  const created = await client.send({ type: "session.create", directory: dir, title: "original" })
  const id = (created.ok ? created.result?.sessionId : undefined) as SessionId
  const until = async (check: () => boolean) => { const end = Date.now() + 3_000; while (!check()) { if (Date.now() > end) throw new Error("timeout"); await Bun.sleep(5) } }
  for (let turn = 1; turn <= turns; turn++) {
    await client.send({ type: "user.submit", sessionId: id, text: "design a planning mode", attachments: [] })
    await until(() => daemon.store.turns.answeredCount(id) === turn && daemon.store.lastTurnStatus(id) === "completed")
  }
  const asked: Array<{ system: string; prompt: string }> = []
  const metadata = createSessionMetadata({ store: daemon.store, settings: () => settings, model: () => ({ model: "fake-title" }), complete: async ({ system, prompt }) => { asked.push({ system, prompt }); return answers[asked.length - 1]! } })
  cleanup.push(() => metadata.stop())
  return { asked, until, /** A turn ended in a chat nobody named: this one was opened with a title. */
    turnEnded: () => { daemon.store.meta.set(`session.title.manual:${id}`, ""); metadata.observe({ type: "turn.completed", sessionId: id } as never) }, regenerate: () => metadata.regenerate(id), title: () => daemon.store.sessionInfo(id)!.title, folder: path.basename(dir) }
}

test("a long answer is asked for once more, and the folder's name goes with the request", async () => {
  const t = await service(["Design a universal planning mode for the terminal and the desktop app", "Universal planning"])
  expect(await t.regenerate()).toBe(true)
  expect(t.title()).toBe("Universal planning")
  expect(t.asked).toHaveLength(2)
  expect(t.asked[0]!.prompt).toStartWith(`Folder, already shown beside the title: ${t.folder}\n`)
})

test("a folder named with a credential is redacted before the title model reads it", async () => {
  const key = `ghp_${"a1B2".repeat(9)}`
  const t = await service(["no title at all, only a very long answer about it", "Universal planning"], {}, `${key}-`)
  expect(await t.regenerate()).toBe(true)
  expect(t.asked).toHaveLength(2)
  for (const { prompt } of t.asked) { expect(prompt).toStartWith("Folder, already shown"); expect(prompt).not.toContain(key) }
})

test("two bad answers leave the title there was", async () => {
  const t = await service(["x".repeat(TITLE_MAX_CHARS + 1), '{"title":1}'])
  expect(await t.regenerate()).toBe(false)
  expect(t.title()).toBe("original")
  expect(t.asked).toHaveLength(2)
})

test("a title prompt of the user's own decides the length", async () => {
  const long = "A long title because the person asked for one with every detail in it"
  const t = await service([long], { agent: { title: { prompt: "Write long titles" } } } as Settings)
  expect(await t.regenerate()).toBe(true)
  expect(t.title()).toBe(long)
  expect(t.asked).toEqual([{ system: "Write long titles", prompt: expect.not.stringContaining("Folder") }])
})

test("a later look at the title asks for a short one, and not when the user wrote the prompt", async () => {
  for (const prompt of [undefined, "Write long titles"]) {
    const t = await service(["Universal planning"], prompt ? { agent: { title: { prompt } } } as Settings : {}, "mend-titles-", 3)
    t.turnEnded()
    await t.until(() => t.asked.length === 1)
    expect(t.asked[0]!.prompt).toContain(prompt ? "if it still fits.\n" : "if it still fits and is short.\n")
  }
})
