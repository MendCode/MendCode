import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import type { EnginePort } from "@mendcode/kernel"
import type { SessionEvent, SessionId, TaskRecord } from "@mendcode/protocol"
import { startDaemon } from "../src"
import { remoteTokens } from "../src/remote"
import { canonical } from "../src/sync/ingest"

/**
 * The sub-agents and workflow tasks of a hub chat, seen from a device (docs/sync.md, "Workflows and sub-agents of a hub chat"): copied
 * read-only the first time someone opens one, followed live while it is open, cancelled on the hub, and nothing of them is copied before
 * that. Two daemons in this process on temp data dirs; the engine echoes, "stream" writes words steadily.
 */
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn() })
const tempDir = (label: string) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), `mend-kids-${label}-`)))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
async function until(check: () => boolean | Promise<boolean>, what: string, ms = 8_000) {
  const start = Date.now()
  while (!(await check())) {
    if (Date.now() - start > ms) throw new Error(`timed out: ${what}`)
    await Bun.sleep(10)
  }
}
const WORDS = 20
const engine = () => ({
  async runTurn(input: { text: string; newItemId(): string; emit(event: unknown): void; signal?: AbortSignal; ask(request: Record<string, unknown>): Promise<{ kind: string }> }) {
    const itemId = input.newItemId()
    input.emit({ type: "item.started", itemId, kind: "agent_message" })
    const answer = input.text.startsWith("ask") ? (await input.ask({ kind: "approval", title: "run it", detail: "echo hi", tool: "bash", permission: "execute" })).kind : "none"
    if (input.text.startsWith("stream")) for (let i = 0; i < WORDS && !input.signal?.aborted; i++) { input.emit({ type: "item.delta", itemId, text: `w${i} ` }); await Bun.sleep(30) }
    input.emit({ type: "item.completed", itemId, status: "ok", text: `re: ${input.text} (${answer})` })
    return { status: "ok" }
  },
  needsCompaction: () => false,
  compact: async () => ({ status: "ok" }),
}) as unknown as EnginePort

async function boot(dir: string, extra: Partial<Parameters<typeof startDaemon>[0]> = {}) {
  const globals: Array<Record<string, unknown>> = []
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "d.sock"), log: () => {}, engine, ...extra })
  const client = createClient({ socketPath: daemon.socketPath, name: "test", reconnect: false, timeoutMs: 10_000, onGlobal: (body) => { globals.push(body as unknown as Record<string, unknown>) } })
  await client.connect()
  let stopped = false
  cleanups.push(async () => { if (stopped) return; stopped = true; client.close(); await daemon.stop() })
  return { dir, daemon, client, globals }
}
type Node = Awaited<ReturnType<typeof boot>>
const events = (node: Node, sessionId: SessionId): SessionEvent[] => {
  const out: SessionEvent[] = []
  for (;;) {
    const page = node.daemon.store.readExactAfter(sessionId, out.at(-1)?.seq ?? 0, 1000)
    if (!page.length) return out
    out.push(...page)
  }
}
const bare = (list: SessionEvent[]) => list.map((event) => canonical(event.type === "session.created" ? { ...event, directory: "" } : event))
const turnsDone = (node: Node, sessionId: SessionId) => events(node, sessionId).filter((event) => event.type === "turn.completed").length

/** A hub with a chat and a sub-agent below it that ran one turn, and a device that syncs (with a run token or only a sync token). */
async function pair(run: boolean, hubEngine?: Parameters<typeof startDaemon>[0]["engine"]) {
  const hubFolder = path.join(tempDir("hubroot"), "app")
  mkdirSync(hubFolder, { recursive: true })
  const hub = await boot(tempDir("hub"), { listen: "127.0.0.1:0", sync: { leaseMs: 60_000 }, ...(hubEngine ? { engine: hubEngine } : {}) })
  const create = async (extra: Record<string, unknown> = {}) => ((await hub.client.send({ type: "session.create", directory: hubFolder, ...extra } as never)) as unknown as { result: { sessionId: SessionId } }).result.sessionId
  const seed = await create()
  await hub.client.send({ type: "user.submit", sessionId: seed, text: "first", attachments: [] })
  await until(() => turnsDone(hub, seed) === 1, "the chat's turn")
  const kid = await create({ parentId: seed })
  await hub.client.send({ type: "user.submit", sessionId: kid, text: "kid work", attachments: [] })
  await until(() => turnsDone(hub, kid) === 1, "the sub-agent's turn")
  const here = path.join(tempDir("deviceroot"), "app")
  mkdirSync(here, { recursive: true })
  const dir = tempDir("device")
  const token = remoteTokens(hub.dir).create({ name: "laptop", sync: true, ...(run ? { run: true } : {}) }).token
  mkdirSync(path.join(dir, "remote"), { recursive: true })
  writeFileSync(path.join(dir, "remote", "hub.sync-token"), `${token}\n`, { mode: 0o600 })
  writeFileSync(path.join(dir, "remotes.json"), JSON.stringify({ remotes: { hub: { connect: `127.0.0.1:${hub.daemon.remotePort}` } } }), { mode: 0o600 })
  writeFileSync(path.join(dir, "sync.json"), JSON.stringify({ remote: "hub", tokenFile: path.join(dir, "remote", "hub.sync-token"), pathMap: [{ from: here, to: hubFolder }] }), { mode: 0o600 })
  const device = await boot(dir, { sync: { tickMs: 600_000, leaseMs: 60_000, idleReleaseMs: 600_000 } })
  expect(await device.client.send({ type: "sync.control", input: { action: "now" } } as never)).toMatchObject({ ok: true })
  return { hub, device, seed, kid, token }
}

test("a sub-agent of a hub chat is copied only when it is opened, read-only, with its parent, and never listed as a chat", async () => {
  const { hub, device, seed, kid } = await pair(true)
  // The chat is mirrored; its sub-agent is not: no round copies it.
  expect(device.daemon.store.hasSession(seed)).toBe(true)
  expect(device.daemon.store.hasSession(kid)).toBe(false)
  expect(await device.client.send({ type: "sync.control", input: { action: "now" } } as never)).toMatchObject({ ok: true })
  expect(device.daemon.store.hasSession(kid)).toBe(false)
  // Opening it copies it.
  expect(await device.client.send({ type: "session.get", sessionId: kid } as never)).toMatchObject({ ok: true })
  expect(device.daemon.store.hasSession(kid)).toBe(true)
  expect(device.daemon.store.sessionInfo(kid)).toMatchObject({ parentId: seed })
  expect(bare(events(device, kid))).toEqual(bare(events(hub, kid)))
  const listed = await device.client.send({ type: "session.list" } as never)
  expect((listed as unknown as { result: { sessions: Array<{ sessionId: string }> } }).result.sessions.map((entry) => entry.sessionId)).toEqual([seed])
  // It is the hub's: a prompt is refused with that said, and the hub's copy is untouched.
  expect(await device.client.send({ type: "user.submit", sessionId: kid, text: "more", attachments: [] })).toMatchObject({ ok: false, error: { message: expect.stringContaining("read-only here") } })
  expect(turnsDone(hub, kid)).toBe(1)
  // A session the hub does not have stays unknown, and is not asked for again at once.
  expect(await device.client.send({ type: "session.get", sessionId: "ses_01M8C6XPXJAV89A3" } as never)).toMatchObject({ ok: false })
}, 30_000)

test("an open sub-agent streams live from the hub, and its tasks, children and cancel are the hub's", async () => {
  const { hub, device, seed } = await pair(true)
  // The hub's chat starts a sub-agent (a real task) that writes words for a while.
  device.globals.length = 0
  const started = await hub.client.send({ type: "task.run", sessionId: seed, input: { description: "Work", prompt: "stream now", background: true } } as never)
  expect(started).toMatchObject({ ok: true })
  const kid = (started as unknown as { result: { task: TaskRecord } }).result.task.taskId
  // The hub's own `task.changed` for it reaches this machine's terminals, so their task list refreshes as for a local chat.
  await until(() => device.globals.some((body) => body.type === "task.changed" && body.parentId === seed && body.sessionId === kid), "the hub's task change reached this machine's terminals")
  expect(await device.client.send({ type: "task.list", sessionId: seed } as never)).toMatchObject({ ok: true, result: { tasks: expect.arrayContaining([expect.objectContaining({ taskId: kid })]) } })
  expect(await device.client.send({ type: "session.children", sessionId: seed } as never)).toMatchObject({ ok: true, result: { sessions: expect.arrayContaining([expect.objectContaining({ sessionId: kid })]) } })
  // Opened while it writes, it arrives whole and live.
  expect(await device.client.send({ type: "session.get", sessionId: kid } as never)).toMatchObject({ ok: true })
  expect(await device.client.subscribe(kid, events(device, kid).at(-1)?.seq ?? 0)).toMatchObject({ ok: true })
  await until(() => turnsDone(device, kid) === 1 && turnsDone(hub, kid) === 1, "the whole turn arrived")
  expect(bare(events(device, kid))).toEqual(bare(events(hub, kid)))
  // Cancelling it from its card reaches the hub, which answers for it; anything else done to it is refused there.
  expect(await device.client.send({ type: "task.status", sessionId: seed, taskId: kid, action: "cancel" } as never)).toMatchObject({ ok: true, result: { text: expect.stringContaining(`task_id: ${kid}`) } })
  expect(await device.client.send({ type: "task.status", sessionId: seed, taskId: kid, action: "detach" } as never)).toMatchObject({ ok: false })
}, 30_000)

test("a plain sync token opens no sub-agent and lists no task, and the device says why once instead of asking again", async () => {
  const { hub, device, seed, kid } = await pair(false)
  expect(await device.client.send({ type: "session.get", sessionId: kid } as never)).toMatchObject({ ok: false })
  expect(device.daemon.store.hasSession(kid)).toBe(false)
  const first = await device.client.send({ type: "task.list", sessionId: seed } as never)
  expect(first).toMatchObject({ ok: false, error: { message: expect.stringContaining("--sync --run") } })
  // The hub is asked once: the second answer is the remembered one.
  expect(await device.client.send({ type: "task.list", sessionId: seed } as never)).toEqual(first)
  void hub
}, 30_000)

test("a run token cannot read a sub-agent whose chat a device holds, nor one of a chat that does not exist", async () => {
  const { hub, device, seed, kid, token } = await pair(true)
  const peer = createClient({ name: "runner", remote: { hostname: "127.0.0.1", port: hub.daemon.remotePort!, token }, reconnect: false })
  await peer.connect()
  cleanups.push(() => peer.close())
  expect(await peer.send({ type: "sync.peer", input: { op: "history", sessionId: kid, after: 0 } } as never)).toMatchObject({ ok: true })
  expect(await peer.send({ type: "task.list", sessionId: kid } as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining("no such chat") } })
  expect(await peer.send({ type: "task.status", sessionId: seed, taskId: seed, action: "cancel" } as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining("no such task") } })
  await until(async () => (await device.client.send({ type: "sync.control", input: { action: "take", sessionId: seed } } as never)).ok, "the device took the chat")
  expect(await peer.send({ type: "sync.peer", input: { op: "history", sessionId: kid, after: 0 } } as never)).toMatchObject({ ok: false })
  expect(await peer.send({ type: "task.list", sessionId: seed } as never)).toMatchObject({ ok: false })
})

test("with a plain token, stop, pause and a background stop of a hub chat say the hub refused them", async () => {
  const { device, seed } = await pair(false)
  for (const action of ["stop", "pause", "resume"] as const) expect(await device.client.send({ type: "session.control", sessionId: seed, action } as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining("--sync --run") } })
  expect(await device.client.send({ type: "background.stop", sessionId: seed } as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining("--sync --run") } })
}, 30_000)

test("writes for a hub chat (git, file edit, terminal) are refused with where they would act, and a local chat is not affected", async () => {
  const { device, seed } = await pair(false)
  const dir = tempDir("elsewhere")
  const refused = (command: Record<string, unknown>, text: RegExp) => device.client.send({ ...command, sessionId: seed } as never).then((reply) => expect(reply).toMatchObject({ ok: false, error: { message: expect.stringMatching(text) } }))
  await refused({ type: "git.commit", directory: dir, message: "m", paths: [] }, /runs on hub, so git commit here would act on this machine's copy/)
  await refused({ type: "git.push", directory: dir }, /git push here/)
  await refused({ type: "git.init", directory: dir }, /git init here/)
  await refused({ type: "git.pr.create", directory: dir }, /git pr.create here/)
  await refused({ type: "file.edit", directory: dir, input: { operation: "write", path: "a.txt", content: "x", expected: null } }, /file edit here/)
  await refused({ type: "pty.create", directory: dir, input: {} }, /pty create here/)
  // The agent of a hub chat is the hub's: it goes there, and this device's plain token says what to make.
  await refused({ type: "session.agent.set", agent: "build" }, /--run/)
  // The same command without a hub chat behind it is the machine's own business.
  const own = ((await device.client.send({ type: "session.create", directory: dir } as never)) as unknown as { result: { sessionId: SessionId } }).result.sessionId
  expect(await device.client.send({ type: "git.commit", directory: dir, message: "m", paths: [], sessionId: own } as never)).not.toMatchObject({ error: { message: expect.stringContaining("runs on hub") } })
}, 30_000)

test("an approval asked inside a sub-agent of a hub chat is answered from the device, with the limits of a chat's own", async () => {
  const { hub, device, kid } = await pair(true)
  expect(await device.client.send({ type: "session.get", sessionId: kid } as never)).toMatchObject({ ok: true })
  expect(await device.client.subscribe(kid, events(device, kid).at(-1)?.seq ?? 0)).toMatchObject({ ok: true })
  expect(await hub.client.send({ type: "user.submit", sessionId: kid, text: "ask now", attachments: [] })).toMatchObject({ ok: true })
  await until(() => events(device, kid).some((event) => event.type === "server.request"), "the sub-agent's approval reached the device")
  const request = events(device, kid).find((event) => event.type === "server.request") as Extract<SessionEvent, { type: "server.request" }>
  // Saving a rule or a memory from a device is not allowed, in a sub-agent either.
  expect(await device.client.send({ type: "request.resolve", sessionId: kid, requestId: request.requestId, decision: { kind: "approve", scope: "once", memoryAlways: true } } as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining("cannot save rules") } })
  expect(await device.client.send({ type: "request.resolve", sessionId: kid, requestId: request.requestId, decision: { kind: "approve", scope: "once" } } as never)).toMatchObject({ ok: true })
  await until(() => events(hub, kid).some((event) => event.type === "item.completed" && JSON.stringify(event).includes("re: ask now (approve)")), "the sub-agent went on, on the hub")
}, 30_000)

test("a plain token cannot answer a sub-agent's approval, and stop and pause of a hub chat reach the hub", async () => {
  const plain = await pair(false)
  expect(await plain.device.client.send({ type: "request.resolve", sessionId: plain.kid, requestId: "req_01M8C6XPXJAV89A3", decision: { kind: "deny" } } as never)).toMatchObject({ ok: false })
  const { hub, device, seed } = await pair(true)
  expect(await device.client.send({ type: "session.control", sessionId: seed, action: "pause" } as never)).toMatchObject({ ok: true, result: { paused: true } })
  expect(hub.daemon.store.sessionInfo(seed)).toBeDefined()
  expect(await device.client.send({ type: "session.control", sessionId: seed, action: "resume" } as never)).toMatchObject({ ok: true, result: { paused: false } })
  expect(await device.client.send({ type: "user.submit", sessionId: seed, text: "stream long", attachments: [] } as never)).toMatchObject({ ok: true })
  await until(() => events(hub, seed).some((event) => event.type === "item.delta"), "the hub's turn is writing")
  expect(await device.client.send({ type: "session.control", sessionId: seed, action: "stop" } as never)).toMatchObject({ ok: true, result: { cancelledTurn: true } })
  await until(() => events(hub, seed).some((event) => event.type === "turn.cancelled"), "the hub's turn was cancelled")
}, 40_000)

/** A hub whose engine reports background work of its own (Claude Code's agents and commands) through the port it is handed. */
function backgroundEngine() {
  type Report = (sessionId: SessionId, tasks: ReadonlyArray<{ id: string; description: string; kind: string }>) => void
  let report: Report | undefined
  const factory = ((input: { engineBackground: Report }) => { report = input.engineBackground; return engine() }) as unknown as Parameters<typeof startDaemon>[0]["engine"]
  return { factory, report: (...args: Parameters<Report>) => report!(...args) }
}

test("a hub chat's background agents and commands reach the device: the change is relayed to its terminals and the list is the hub's", async () => {
  const hubEngine = backgroundEngine()
  const { device, seed } = await pair(true, hubEngine.factory)
  device.globals.length = 0
  hubEngine.report(seed, [{ id: "a1", description: "Speed up start", kind: "local_agent" }, { id: "b1", description: "bun test", kind: "local_bash" }])
  await until(() => device.globals.some((body) => body.type === "session.background.changed" && body.sessionId === seed), "the hub's background change reached this machine's terminals")
  const listed = await device.client.send({ type: "background.list", sessionId: seed } as never) as unknown as { result: { tasks: Array<{ id: string; kind: string; status: string }> } }
  expect(listed.result.tasks).toEqual(expect.arrayContaining([expect.objectContaining({ id: "engine:a1", kind: "agent", status: "running" }), expect.objectContaining({ id: "engine:b1", kind: "command", status: "running" })]))
  // This machine's own list does not hold the hub's work.
  const own = await device.client.send({ type: "background.list" } as never) as unknown as { result: { tasks: unknown[] } }
  expect(own.result.tasks).toEqual([])
  // Its end is heard the same way.
  device.globals.length = 0
  hubEngine.report(seed, [])
  await until(() => device.globals.some((body) => body.type === "session.background.changed" && body.sessionId === seed), "the end of the hub's background work reached this machine")
}, 30_000)

test("a plain sync token hears no background change of the hub's chats", async () => {
  const hubEngine = backgroundEngine()
  const { hub, device, seed } = await pair(false, hubEngine.factory)
  device.globals.length = 0
  hub.globals.length = 0
  hubEngine.report(seed, [{ id: "a1", description: "Speed up start", kind: "local_agent" }])
  await until(() => hub.globals.some((body) => body.type === "session.background.changed"), "the hub's own terminal heard it")
  await Bun.sleep(200)
  expect(device.globals.some((body) => body.type === "session.background.changed")).toBe(false)
}, 30_000)
