import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, expect, test } from "bun:test"
import { threadsTool } from "../src/thread-tool"
import { createClient, type CommandInput } from "@mendcode/client"
import { remoteTokens } from "../src/remote"
import { Command, createIdFactory, type SessionDetail, type SessionId, type SessionPlaceItem } from "@mendcode/protocol"
import { boot, callTool, hang, jumpClock, openSession, say, stop, until, type NativeHarness } from "./native-harness"

const HOUR = 3_600_000
let h: NativeHarness | undefined
const closers: Array<() => void> = []
afterEach(async () => { await h?.cleanup(); h = undefined; for (const close of closers.splice(0)) close() })

const keptDir = () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "mendd-places-")))
  closers.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
type ListInput = Omit<Extract<CommandInput, { type: "session.list" }>, "type">
async function list(input: ListInput = {}) {
  const reply = await h!.client.send({ type: "session.list", ...input })
  if (!reply.ok) throw new Error(JSON.stringify(reply))
  return reply.result as { sessions: SessionDetail[]; counts?: { later: number; tucked: number } }
}
const idsOf = async (input?: ListInput) => (await list(input)).sessions.map((session) => session.sessionId)
const placed = (items: Parameters<NativeHarness["client"]["placeSessions"]>[0], options?: Parameters<NativeHarness["client"]["placeSessions"]>[1]) =>
  h!.client.placeSessions(items, options).then((reply) => { if (!reply.ok) throw new Error(JSON.stringify(reply)); return reply })
/** A chat another one opened from its shell. */
async function opened(by: SessionId) {
  const id = await openSession(h!)
  h!.store.launchers.set(id, by)
  return id
}
/** The person's own terminal: what it sends is typed. */
async function terminal() {
  const client = createClient({ socketPath: h!.daemon.socketPath, name: "mendcode", capabilities: ["extension-dialogs"] })
  await client.connect()
  closers.push(() => client.close())
  return client
}

test("a chat says who started it, from any of the three records, and a fork says nobody", async () => {
  h = await boot({ steps: [stop("one")] })
  const mother = await openSession(h)
  await say(h, mother, "start")
  const shell = await opened(mother)
  const tool = await openSession(h)
  h.store.meta.set(`session.started-by:${tool}`, mother)
  const child = (await h.client.send({ type: "session.create", directory: h.project, parentId: mother }))
  const childId = (child.ok ? child.result?.sessionId : "") as SessionId
  const forked = await h.client.send({ type: "session.fork", sessionId: mother })
  const forkId = (forked.ok ? forked.result?.sessionId : "") as SessionId
  const rows = new Map((await list({ roots: false })).sessions.map((session) => [session.sessionId, session.launchedBy]))
  expect(rows.get(shell)).toBe(mother)
  expect(rows.get(tool)).toBe(mother)
  expect(rows.get(childId)).toBe(mother)
  expect(rows.has(forkId)).toBe(true)
  expect(rows.get(forkId)).toBeUndefined()
  await h.client.send({ type: "session.rename", sessionId: shell, title: "renamed" })
  await until(() => h!.globals.some((event) => event.type === "session.activity" && event.sessionId === shell && event.launchedBy === mother))
})

test("tucking a chat away takes its family, and sending back what moved undoes it", async () => {
  h = await boot({ steps: [hang] })
  const mother = await openSession(h)
  const child = await opened(mother)
  const grandchild = await opened(child)
  const apart = await opened(mother)
  const other = await openSession(h)
  await placed([{ sessionId: apart, place: "tucked" }])
  await h.client.send({ type: "user.submit", sessionId: child, text: "work", attachments: [] })
  await until(() => h!.requests.length === 1)

  const done = await placed([{ sessionId: mother, place: "tucked" }], { family: true, reason: "done for today" })
  expect(done.working).toBe(1)
  expect(done.moved).toEqual([mother, child, grandchild].map((sessionId) => ({ sessionId, place: "list" })))
  expect(h.requests[0]!.signal.aborted).toBe(false)
  expect(await idsOf({ place: "list" })).toEqual([other])
  expect(new Set(await idsOf({ place: "tucked" }))).toEqual(new Set([mother, child, grandchild, apart]))
  expect((await list({ place: "list", counts: true })).counts).toEqual({ later: 0, tucked: 4 })
  expect((await h.client.getSession(mother))).toMatchObject({ session: { lifecycle: { settledReason: "done for today" } } })

  await placed(done.moved)
  expect(new Set(await idsOf({ place: "list" }))).toEqual(new Set([mother, child, grandchild, other]))
  expect(await idsOf({ place: "tucked" })).toEqual([apart])
  const back = await h.client.getSession(mother)
  expect(back.ok && back.session.lifecycle?.settledReason).toBeFalsy()
})

test("what a person types in a chat that is away brings it back with its family; a script's message does not", async () => {
  h = await boot({ steps: [stop("a"), stop("b")] })
  const mother = await openSession(h)
  const child = await opened(mother)
  await placed([{ sessionId: mother, place: "tucked" }], { family: true })
  await say(h, mother, "from a script")
  expect(await idsOf({ place: "list" })).toEqual([])
  const person = await terminal()
  await person.send({ type: "user.submit", sessionId: mother, text: "typed", attachments: [] })
  await until(() => h!.store.sessionInfo(child)?.archivedAt === null)
  expect(new Set(await idsOf({ place: "list" }))).toEqual(new Set([mother, child]))
  await until(() => h!.store.turns.list(mother).filter((turn) => turn.status === "completed").length === 2)
})

test("typing in a chat that waits in Later takes it out of there, also one archived by the older command", async () => {
  h = await boot({ steps: [stop("a"), stop("b")] })
  const later = await openSession(h)
  const archived = await openSession(h)
  await placed([{ sessionId: later, place: "later", until: null }])
  await h.client.archiveSession(archived)
  const person = await terminal()
  for (const sessionId of [later, archived]) {
    await person.send({ type: "user.submit", sessionId, text: "typed", attachments: [] })
    await until(() => h!.store.turns.list(sessionId).some((turn) => turn.status === "completed"))
  }
  const sessions = (await list({ place: "list" })).sessions
  expect(new Set(sessions.map((session) => session.sessionId))).toEqual(new Set([later, archived]))
  expect(sessions.every((session) => session.later === undefined)).toBe(true)
})

test("a family that is away comes back when one of it waits for an answer, not when one ends", async () => {
  h = await boot({ shell: true, steps: [stop("finished"), callTool("shell", { command: "touch made" }), stop("after")] })
  const mother = await openSession(h)
  const child = await openSession(h, "ask")
  h.store.launchers.set(child, mother)
  await placed([{ sessionId: mother, place: "tucked" }], { family: true })
  await say(h, child, "end quietly")
  expect(await idsOf({ place: "list" })).toEqual([])
  await h.client.send({ type: "user.submit", sessionId: child, text: "ask me", attachments: [] })
  await until(() => h!.store.sessionInfo(mother)?.archivedAt === null)
  const sessions = (await list({ place: "list" })).sessions
  expect(new Set(sessions.map((session) => session.sessionId))).toEqual(new Set([mother, child]))
  expect(sessions.find((session) => session.sessionId === mother)?.backAt).toBeNumber()
  // Put away with the question open, it says so: that same question does not bring it back.
  const again = await placed([{ sessionId: mother, place: "tucked" }], { family: true })
  expect(again).toMatchObject({ working: 0, waiting: 1 })
  expect(again.moved).toHaveLength(2)
})

test("a snooze survives a restart and ends at its hour, and one that ended while the daemon was off is back at the start", async () => {
  const dir = keptDir()
  const start = Date.now()
  h = await boot({ dir, clock: jumpClock(start) })
  const [soon, missed, open] = [await openSession(h), await openSession(h), await openSession(h)]
  await placed([{ sessionId: soon, place: "later", until: start + 5 * HOUR }, { sessionId: missed, place: "later", until: start + HOUR }, { sessionId: open, place: "later" }])
  expect(await idsOf({ place: "later" })).toEqual([missed, soon, open])
  expect(await idsOf({ place: "list" })).toEqual([])
  expect(await idsOf()).toHaveLength(3)
  await h.cleanup()

  const clock = jumpClock(start + 2 * HOUR)
  h = await boot({ dir, clock })
  const first = await list({ place: "later", counts: true })
  expect(first.sessions.map((session) => [session.sessionId, session.later])).toEqual([[soon, { until: start + 5 * HOUR }], [open, { until: null }]])
  expect(first.counts).toEqual({ later: 2, tucked: 0 })
  expect((await list({ place: "list" })).sessions).toMatchObject([{ sessionId: missed, backAt: expect.any(Number) }])
  clock.jump(4 * HOUR)
  await until(() => h!.globals.some((event) => event.type === "session.activity" && event.sessionId === soon && event.later === null && typeof event.backAt === "number"))
  expect(new Set(await idsOf({ place: "list" }))).toEqual(new Set([missed, soon]))
})

test("bringing a chat back leaves its automatic rules on and they do not put it away again at once", async () => {
  h = await boot({ clock: jumpClock() })
  const id = await openSession(h)
  h.store.sessionData.set(id, "lifecycle", JSON.stringify({ rules: { prClosed: true }, pr: { number: 4, url: "https://github.com/o/r/pull/4", title: "", state: "MERGED", branch: "b", checkedAt: 1 } }))
  h.store.settings.set({ features: { session_meta: true } })
  expect(await idsOf()).toEqual([])
  await placed([{ sessionId: id, place: "list" }])
  expect(await idsOf()).toEqual([id])
  expect(await h.client.getSession(id)).toMatchObject({ session: { lifecycle: { rules: { prClosed: true } } } })
})

test("the closed groups are read a page at a time and count without the deleted ones", async () => {
  h = await boot()
  const all: SessionId[] = []
  for (let n = 0; n < 5; n++) all.push(await openSession(h))
  await placed(all.map((sessionId) => ({ sessionId, place: "tucked" as const })))
  const pages = [await idsOf({ place: "tucked", limit: 2 }), await idsOf({ place: "tucked", limit: 2, offset: 2 }), await idsOf({ place: "tucked", limit: 2, offset: 4 })]
  expect(pages.map((page) => page.length)).toEqual([2, 2, 1])
  expect(new Set(pages.flat())).toEqual(new Set(all))
  await h.client.send({ type: "session.delete", sessionId: all[0]! })
  expect((await list({ counts: true })).counts?.tucked).toBe(4)
})

test("a chat opened with the threads tool from one that is away joins it, and comes back with it", async () => {
  const elsewhere = keptDir()
  h = await boot({ extraTools: [threadsTool], steps: [callTool("threads", { action: "start", directory: elsewhere, text: "go" }), stop("opened"), stop("worked")] })
  h.store.settings.set({ experimental: { thread_tools: true } })
  const mother = await openSession(h)
  await placed([{ sessionId: mother, place: "tucked" }])
  await say(h, mother, "open one")
  expect(await idsOf({ place: "list" })).toEqual([])
  expect(await idsOf({ place: "tucked" })).toHaveLength(2)
  const back = await placed([{ sessionId: mother, place: "list" }], { family: true })
  expect(back.moved).toHaveLength(2)
  expect((await list({ place: "list" })).sessions.find((session) => session.sessionId !== mother)?.launchedBy).toBe(mother)
})

test("families add the sub-agents in use after their parents, and leave out the ones of a chat that is not listed", async () => {
  h = await boot()
  const mother = await openSession(h)
  const away = await openSession(h)
  const make = async (parentId: SessionId) => { const made = await h!.client.send({ type: "session.create", directory: h!.project, parentId }); return (made.ok ? made.result?.sessionId : "") as SessionId }
  const child = await make(mother)
  await make(away)
  await placed([{ sessionId: away, place: "tucked" }], { family: true })
  expect(await idsOf({ place: "list" })).toEqual([mother])
  expect(await idsOf({ place: "list", families: true })).toEqual([mother, child])
})

test("whoever works in one folder moves only its chats, also when the family goes along", async () => {
  const dir = keptDir()
  const { token } = remoteTokens(dir).create({ name: "script", readOnly: false })
  h = await boot({ dir, http: true })
  const ids = createIdFactory()
  const over = async (items: SessionPlaceItem[]) => {
    const response = await h!.daemon.httpAdapter!.fetch(new Request("http://127.0.0.1/command", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ id: ids("command"), clientId: ids("client"), type: "session.place", items, family: true }) }))
    return JSON.stringify(await response!.json())
  }
  const mine = await openSession(h)
  const made = await h.client.send({ type: "session.create", directory: keptDir() })
  const theirs = (made.ok ? made.result?.sessionId : "") as SessionId
  h.store.launchers.set(theirs, mine)
  expect(await over([{ sessionId: mine, place: "tucked" }, { sessionId: theirs, place: "tucked" }])).toContain("target_mismatch")
  expect(new Set(await idsOf({ place: "list" }))).toEqual(new Set([mine, theirs]))
  expect(await over([{ sessionId: mine, place: "tucked" }])).toContain(mine)
  expect(await idsOf({ place: "list" })).toEqual([theirs])
})

test("the chats left for later answer the same questions as the list, in the order they come back", async () => {
  h = await boot()
  const [late, soon] = [await openSession(h), await openSession(h)]
  const made = await h.client.send({ type: "session.create", directory: keptDir() })
  const apart = (made.ok ? made.result?.sessionId : "") as SessionId
  await h.client.send({ type: "session.rename", sessionId: soon, title: "Invoices of May" })
  const now = Date.now()
  await placed([{ sessionId: late, place: "later", until: now + 3 * HOUR }, { sessionId: soon, place: "later", until: now + HOUR }, { sessionId: apart, place: "later", until: now + 2 * HOUR }])
  expect(await idsOf({ place: "later" })).toEqual([soon, apart, late])
  expect(await idsOf({ place: "later", find: "invoices" })).toEqual([soon])
  expect(await idsOf({ place: "later", search: "INVOICES" })).toEqual([soon])
  expect(await idsOf({ place: "later", since: now + HOUR })).toEqual([])
  expect(await idsOf({ place: "later", directory: h.project })).toEqual([soon, late])
  expect(await idsOf({ place: "later", agent: "nobody" })).toEqual([])
})

test("another hour for a chat left for later is the hour of its family too, and the undo gives each back its own", async () => {
  h = await boot()
  const mother = await openSession(h)
  const child = await opened(mother)
  const until1 = Date.now() + HOUR
  await placed([{ sessionId: mother, place: "later", until: until1 }], { family: true })
  const again = await placed([{ sessionId: mother, place: "later", until: until1 + HOUR }], { family: true })
  expect(again.moved.map((item) => item.sessionId)).toEqual([mother, child])
  expect((await list({ place: "later" })).sessions.map((session) => session.later?.until)).toEqual([until1 + HOUR, until1 + HOUR])
  await placed(again.moved)
  expect((await list({ place: "later" })).sessions.map((session) => session.later?.until)).toEqual([until1, until1])
  // The undo tied them again.
  expect((await placed([{ sessionId: mother, place: "list" }], { family: true })).moved).toHaveLength(2)
})

test("two chats left for later by name, without their family, each come back at their own hour", async () => {
  const start = Date.now()
  const clock = jumpClock(start)
  h = await boot({ clock })
  const mother = await openSession(h)
  const child = await opened(mother)
  await placed([{ sessionId: mother, place: "later", until: start + HOUR }, { sessionId: child, place: "later", until: start + 5 * HOUR }])
  clock.jump(2 * HOUR)
  expect(await idsOf({ place: "list" })).toEqual([mother])
  expect(await idsOf({ place: "later" })).toEqual([child])
})

test("a chat cannot be tied to one it was not started from, which its question would bring back", async () => {
  h = await boot()
  const [mine, other] = [await openSession(h), await openSession(h)]
  const child = await opened(mine)
  await placed([{ sessionId: other, place: "tucked" }])
  await placed([{ sessionId: mine, place: "later", by: other }, { sessionId: child, place: "later", by: mine }])
  const back = (await placed([{ sessionId: mine, place: "list" }, { sessionId: child, place: "list" }])).moved
  expect(back.find((item) => item.sessionId === mine)).not.toHaveProperty("by")
  expect(back.find((item) => item.sessionId === child)).toMatchObject({ by: mine })
})

test("every kept place is read at the start, however many there are", async () => {
  const dir = keptDir()
  h = await boot({ dir })
  const id = await openSession(h)
  await placed([{ sessionId: id, place: "later" }])
  // Keys that sort before it, more than two pages of them.
  for (let n = 0; n < 10_001; n++) h.store.meta.set(`session.later:ses_0${String(n).padStart(6, "0")}`, "{}")
  await h.cleanup()
  h = await boot({ dir })
  expect(await idsOf({ place: "later" })).toEqual([id])
})

test("the command takes only its own shape", () => {
  const base = { v: 1, id: "cmd_01ARZ3NDEKTSV4RRFFQ69G5FAV", clientId: "cli_01ARZ3NDEKTSV4RRFFQ69G5FAV", type: "session.place" }
  expect(Command.safeParse({ ...base, items: [] }).success).toBe(false)
  expect(Command.safeParse({ ...base, items: [{ sessionId: "ses_01ARZ3NDEKTSV4RRFFQ69G5FAV", place: "gone" }] }).success).toBe(false)
})
