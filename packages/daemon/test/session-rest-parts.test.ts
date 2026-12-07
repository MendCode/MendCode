import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createFauxEngine } from "@mendcode/engine-faux"
import { createIdFactory, type ItemId, type SessionId } from "@mendcode/protocol"
import { startDaemon } from "../src/daemon"
import { remoteTokens } from "../src/remote"

const ids = createIdFactory()
const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })

type Part = { id: string; type: string }
type Message = { info: { id: string; role: string }; parts: Part[]; partsMore?: boolean; partsCursor?: string }

async function boot() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "mend-rparts-"))), project = path.join(dir, "project")
  mkdirSync(path.join(project, ".git"), { recursive: true })
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const token = remoteTokens(dir).create({ name: "full" }).token
  const daemon = await startDaemon({ dir, defaultDirectory: project, socketPath: path.join(dir, "mendd.sock"), extensionsEnabled: false, http: { enabled: true }, httpListen: false,
    models: { selectable: true, list: () => [{ id: "echo", name: "Echo", efforts: [], provider: "faux" }], defaults: { model: "echo" } },
    engine: ({ clock }) => createFauxEngine({ clock, deltaMs: 1 }),
  })
  cleanup.push(() => daemon.stop())
  const request = async (route: string) => {
    const response = await daemon.httpAdapter!.fetch(new Request(`http://127.0.0.1:4096${route}`, { headers: { Authorization: `Bearer ${token}` } }))
    if (!response) throw new Error("unexpected upgrade")
    return response
  }
  const created = await daemon.httpAdapter!.fetch(new Request("http://127.0.0.1:4096/session", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ title: "big message" }) }))
  const session = await created!.json() as { id: SessionId }
  return { daemon, request, session }
}

/** One turn whose answer is made of `tools` tool calls of `bytes` bytes each, then a final text. Returns the ids of the parts in order. */
function bigTurn(h: Awaited<ReturnType<typeof boot>>, tools: number, bytes: number) {
  const sink = h.daemon.store.sessionSink, sessionId = h.session.id, turnId = ids("turn"), user = ids("item")
  sink.append({ type: "turn.started", sessionId, turnId, queueId: ids("queue") })
  sink.append({ type: "item.started", sessionId, turnId, itemId: user, kind: "user_message" })
  sink.append({ type: "item.completed", sessionId, itemId: user, status: "ok", text: "read everything" })
  const order: ItemId[] = []
  for (let index = 0; index < tools; index++) {
    const tool = ids("item")
    sink.append({ type: "item.started", sessionId, turnId, itemId: tool, kind: "tool_call", meta: { tool: "read" } })
    sink.append({ type: "item.completed", sessionId, itemId: tool, status: "ok", text: `${index}:`.padEnd(bytes, "x"), toolInput: JSON.stringify({ path: `file-${index}.ts` }) })
    order.push(tool)
  }
  const answer = ids("item")
  sink.append({ type: "item.started", sessionId, turnId, itemId: answer, kind: "agent_message" })
  sink.append({ type: "item.completed", sessionId, itemId: answer, status: "ok", text: "done" })
  order.push(answer)
  sink.append({ type: "turn.completed", sessionId, turnId })
  return order
}

const items = (parts: Part[]) => parts.filter((part) => part.type === "tool" || part.type === "text").map((part) => part.id)

test("every part of a message larger than a frame can be read in order by paging with the parts cursor", async () => {
  const h = await boot()
  const expected = bigTurn(h, 40, 60_000)
  const listed = await (await h.request(`/session/${h.session.id}/message?limit=5`)).json() as Message[]
  const assistant = listed.find((message) => message.info.role === "assistant")!
  expect(assistant.partsMore).toBe(true)
  expect(assistant.partsCursor).toBe(assistant.parts.at(-1)!.id)
  expect(items(assistant.parts).length).toBeLessThan(expected.length)

  // The cursor the list gave leads to the rest, page after page, until the message ends.
  const seen = [...assistant.parts]
  let cursor = assistant.partsCursor
  for (let pages = 0; cursor && pages < 20; pages++) {
    const response = await h.request(`/session/${h.session.id}/message/${assistant.info.id}?partsAfter=${cursor}`)
    expect(response.status).toBe(200)
    const next = await response.json() as Message
    expect(next.parts.length).toBeGreaterThan(0)
    seen.push(...next.parts)
    cursor = next.partsMore ? next.partsCursor : undefined
  }
  expect(items(seen)).toEqual(expected)

  // A small window pages the same way, and its last part is the answer.
  const window: Part[] = []
  let after = ""
  for (let pages = 0; pages < 60; pages++) {
    const next = await (await h.request(`/session/${h.session.id}/message/${assistant.info.id}?partsLimit=3${after ? `&partsAfter=${after}` : ""}`)).json() as Message
    window.push(...next.parts)
    if (!next.partsMore) break
    after = next.partsCursor!
  }
  expect(items(window)).toEqual(expected)
  expect((await h.request(`/session/${h.session.id}/message/${assistant.info.id}?partsAfter=missing`)).status).toBe(400)
}, 60_000)

test("a message that fits a frame comes whole from the message route", async () => {
  const h = await boot()
  const expected = bigTurn(h, 3, 2_000)
  const listed = await (await h.request(`/session/${h.session.id}/message?limit=5`)).json() as Message[]
  const assistant = listed.find((message) => message.info.role === "assistant")!
  expect(assistant.partsMore).toBeUndefined()
  const whole = await (await h.request(`/session/${h.session.id}/message/${assistant.info.id}`)).json() as Message
  expect(whole.partsMore).toBeUndefined()
  expect(items(whole.parts)).toEqual(expected)
})
