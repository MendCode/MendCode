import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createFauxEngine } from "@mendcode/engine-faux"
import { createIdFactory, type SessionId } from "@mendcode/protocol"
import { startDaemon } from "../src/daemon"
import { remoteTokens } from "../src/remote"

const ids = createIdFactory()
const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })

const TURNS = 1_200
async function boot() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "mend-rb-"))), project = path.join(dir, "project")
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
  const created = await daemon.httpAdapter!.fetch(new Request("http://127.0.0.1:4096/session", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ title: "long" }) }))
  const session = await created!.json() as { id: SessionId }
  const store = daemon.store
  const texts: string[] = []
  for (let turn = 0; turn < TURNS; turn++) {
    const turnId = ids("turn"), user = ids("item"), tool = ids("item"), answer = ids("item")
    const sink = store.sessionSink
    sink.append({ type: "turn.started", sessionId: session.id, turnId, queueId: ids("queue") })
    sink.append({ type: "item.started", sessionId: session.id, turnId, itemId: user, kind: "user_message" })
    sink.append({ type: "item.completed", sessionId: session.id, itemId: user, status: "ok", text: `question ${turn}` })
    sink.append({ type: "item.started", sessionId: session.id, turnId, itemId: tool, kind: "tool_call", meta: { tool: turn === 3 ? "todowrite" : "read" } })
    sink.append({ type: "item.completed", sessionId: session.id, itemId: tool, status: "ok", text: "body ".repeat(40), toolInput: turn === 3 ? JSON.stringify({ items: [{ text: "ancient", status: "pending" }] }) : JSON.stringify({ path: "a.ts" }) })
    sink.append({ type: "item.started", sessionId: session.id, turnId, itemId: answer, kind: "agent_message" })
    sink.append({ type: "item.completed", sessionId: session.id, itemId: answer, status: "ok", text: `answer ${turn}` })
    sink.append({ type: "turn.completed", sessionId: session.id, turnId })
    texts.push(`question ${turn}`, `answer ${turn}`)
  }
  // Counts the events the daemon reads from the store for one request.
  let read = 0
  const readAfter = store.readAfter.bind(store)
  store.readAfter = (...args: Parameters<typeof readAfter>) => { const page = readAfter(...args); read += page.length; return page }
  const reads = async (route: string) => {
    read = 0
    const started = performance.now()
    const response = await request(route)
    const body = await response.json() as Array<{ info: { id: string; role: string }; parts: Array<{ type: string; text?: string }> }>
    return { response, body, read, ms: performance.now() - started }
  }
  /** One more finished turn; `todo` makes it write that todo list. */
  const turn = (todo?: Array<{ text: string; status: string }>) => {
    const turnId = ids("turn"), user = ids("item"), tool = ids("item"), sink = store.sessionSink
    sink.append({ type: "turn.started", sessionId: session.id, turnId, queueId: ids("queue") })
    sink.append({ type: "item.started", sessionId: session.id, turnId, itemId: user, kind: "user_message" })
    sink.append({ type: "item.completed", sessionId: session.id, itemId: user, status: "ok", text: "more" })
    sink.append({ type: "item.started", sessionId: session.id, turnId, itemId: tool, kind: "tool_call", meta: { tool: todo ? "todowrite" : "read" } })
    sink.append({ type: "item.completed", sessionId: session.id, itemId: tool, status: "ok", text: "ok", toolInput: JSON.stringify(todo ? { items: todo } : { path: "a.ts" }) })
    sink.append({ type: "turn.completed", sessionId: session.id, turnId })
  }
  return { session, reads, texts, turn }
}

const textOf = (message: { parts: Array<{ type: string; text?: string }> }) => message.parts.filter((part) => part.type === "text").map((part) => part.text).join("")

test("the newest page of a long session reads only its newest turns and stays fast", async () => {
  const h = await boot()
  await h.reads(`/session/${h.session.id}/message?limit=30`)
  const latest = await h.reads(`/session/${h.session.id}/message?limit=30`)
  expect(latest.body.length).toBe(30)
  expect(latest.body.map(textOf).at(-1)).toBe(`answer ${TURNS - 1}`)
  expect(latest.read).toBeLessThan(500)
  expect(latest.ms).toBeLessThan(100)
  expect(latest.response.headers.get("X-Older-Cursor")).toBeTruthy()
}, 120_000)

test("paging back through a long session returns every message once, oldest last", async () => {
  const h = await boot()
  const seen: string[] = []
  let route = `/session/${h.session.id}/message?limit=200`
  for (let pages = 0; pages < 40; pages++) {
    const page = await h.reads(route)
    seen.unshift(...page.body.map(textOf))
    const older = page.response.headers.get("X-Older-Cursor")
    if (!older) break
    route = `/session/${h.session.id}/message?limit=200&before=${encodeURIComponent(older)}`
  }
  expect(seen).toEqual(h.texts)
}, 120_000)

test("paging back without a limit, by the older cursor alone, also returns every message once and never stops early", async () => {
  const h = await boot()
  const seen: string[] = []
  let route = `/session/${h.session.id}/message`
  for (let pages = 0; pages < 200; pages++) {
    const page = await h.reads(route)
    expect(page.response.status).toBe(200)
    seen.unshift(...page.body.map(textOf))
    const older = page.response.headers.get("X-Older-Cursor")
    if (!older) break
    expect(page.body.length).toBeGreaterThan(0)
    route = `/session/${h.session.id}/message?cursor=${encodeURIComponent(older)}`
  }
  expect(seen).toEqual(h.texts)
}, 120_000)

test("the todo list reads a bounded window: a write older than it is not worth the whole log", async () => {
  const h = await boot()
  const todo = await h.reads(`/session/${h.session.id}/todo`)
  expect(todo.body).toEqual([])
  expect(todo.read).toBeLessThan(2_000)
  expect(todo.ms).toBeLessThan(150)
}, 120_000)

test("a todo list asked again follows the newest write and does not reread the log", async () => {
  const h = await boot()
  expect((await h.reads(`/session/${h.session.id}/todo`)).body).toEqual([])
  h.turn([{ text: "first", status: "pending" }])
  const first = await h.reads(`/session/${h.session.id}/todo`)
  expect(first.body as unknown).toEqual([{ content: "first", status: "pending", priority: "medium" }])
  h.turn()
  const quiet = await h.reads(`/session/${h.session.id}/todo`)
  expect(quiet.body).toEqual(first.body)
  expect(quiet.read).toBeLessThan(100)
  h.turn([{ text: "second", status: "done" }])
  expect((await h.reads(`/session/${h.session.id}/todo`)).body as unknown).toEqual([{ content: "second", status: "completed", priority: "medium" }])
}, 120_000)

test("without order or limit a page is the end of the chat, trimmed from its old side", async () => {
  const h = await boot()
  const page = await h.reads(`/session/${h.session.id}/message`)
  expect(page.response.status).toBe(200)
  const texts = page.body.map(textOf)
  expect(texts.at(-1)).toBe(`answer ${TURNS - 1}`)
  expect(texts.length).toBeGreaterThan(10)
  expect(texts.length).toBeLessThan(h.texts.length)
  expect(texts).toEqual(h.texts.slice(-texts.length))
  expect(page.response.headers.get("X-Older-Cursor")).toBeTruthy()
  expect(page.response.headers.get("X-Truncated")).toBe("true")
  expect(page.read).toBeLessThan(6_000)
  const limited = await h.reads(`/session/${h.session.id}/message?limit=30`)
  expect(limited.body.map(textOf)).toEqual(h.texts.slice(-30))
}, 120_000)

test("order=desc&limit=N is the N newest messages, newest first", async () => {
  const h = await boot()
  const page = await h.reads(`/session/${h.session.id}/message?order=desc&limit=2`)
  expect(page.body.map(textOf)).toEqual([`answer ${TURNS - 1}`, `question ${TURNS - 1}`])
  expect(page.response.headers.get("X-Older-Cursor")).toBeTruthy()
  expect(page.response.headers.get("X-Newer-Cursor")).toBeNull()
}, 120_000)

test("a desc cursor keeps its order on follow-up requests: older and newer headers, next cursor and link", async () => {
  const h = await boot()
  const first = await h.reads(`/session/${h.session.id}/message?order=desc&limit=4`)
  const older = first.response.headers.get("X-Older-Cursor")!
  expect(first.response.headers.get("X-Next-Cursor")).toBe(older)
  const second = await h.reads(`/session/${h.session.id}/message?limit=4&cursor=${encodeURIComponent(older)}`)
  expect(second.body.map(textOf)).toEqual(h.texts.slice(-8, -4).reverse())
  const olderStill = second.response.headers.get("X-Older-Cursor")!
  const newer = second.response.headers.get("X-Newer-Cursor")!
  expect(olderStill).toBeTruthy()
  expect(newer).toBeTruthy()
  expect(second.response.headers.get("X-Next-Cursor")).toBe(olderStill)
  expect(second.response.headers.get("Link")).toContain(`cursor=${encodeURIComponent(olderStill)}`.replaceAll("%3D", "=").slice(0, 20))
  const back = await h.reads(`/session/${h.session.id}/message?limit=4&cursor=${encodeURIComponent(newer)}`)
  expect(back.body.map(textOf)).toEqual(first.body.map(textOf))
}, 120_000)

test("before and after accept a desc cursor: before is older, after is newer", async () => {
  const h = await boot()
  const first = await h.reads(`/session/${h.session.id}/message?order=desc&limit=4`)
  const older = first.response.headers.get("X-Older-Cursor")!
  const before = await h.reads(`/session/${h.session.id}/message?limit=4&before=${encodeURIComponent(older)}`)
  expect(before.response.status).toBe(200)
  expect(before.body.map(textOf)).toEqual(h.texts.slice(-8, -4).reverse())
  const after = await h.reads(`/session/${h.session.id}/message?limit=4&after=${encodeURIComponent(before.response.headers.get("X-Newer-Cursor")!)}`)
  expect(after.response.status).toBe(200)
  expect(after.body.map(textOf)).toEqual(first.body.map(textOf))
}, 120_000)

test("one message of a long chat answers at once, and a deep cursor widens only as far as it must", async () => {
  const h = await boot()
  await h.reads(`/session/${h.session.id}/message?limit=1`)
  const one = await h.reads(`/session/${h.session.id}/message?limit=1`)
  expect(one.body.map(textOf)).toEqual([`answer ${TURNS - 1}`])
  expect(one.ms).toBeLessThan(100)
  expect(one.read).toBeLessThan(300)
}, 120_000)
