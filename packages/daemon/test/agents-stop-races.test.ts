import { joinInstructions } from "../src/child-tasks"
import { afterEach, expect, spyOn, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdirSync } from "node:fs"
import path from "node:path"
import type { TurnInput } from "@mendcode/kernel"
import { createIdFactory, encodeFrame, PROTOCOL_VERSION, type Command, type Frame, type SessionId, type TaskRecord } from "@mendcode/protocol"
import { boot, callTool, hang, openSession, stop, until, type NativeHarness } from "./native-harness"

const all: NativeHarness[] = []
afterEach(async () => { for (const h of all.splice(0)) await h.cleanup() })
const control = (h: NativeHarness, sessionId: SessionId, action: "pause" | "resume" | "stop" = "stop") => h.client.send({ type: "session.control", sessionId, action })

test("branch walk batches 10000 distinct finished parents", async () => {
  const { activeDescendants } = await import("../src/agent-tree")
  const h = await boot({})
  all.push(h)
  const root = await openSession(h)
  const other = await openSession(h)
  const ids = createIdFactory()
  const tasks = h.store.tasks
  function seed(parentId: SessionId, state: TaskRecord["state"], rootId = root, taskId = ids("session")) {
    h.store.createSession({ id: taskId, directory: h.project, title: "Work", parentId })
    tasks.put({ taskId, parentId, rootId, depth: parentId === rootId ? 1 : 2, generation: 1, state,
      description: "Work", agent: "general", background: false, result: "", createdAt: 1, startedAt: 1, updatedAt: 1 })
    return taskId
  }
  const branch = seed(root, "completed")
  const expected = new Set<SessionId>()
  for (let i = 0; i < 10_000; i++) expected.add(seed(seed(branch, "completed"), "running"))
  seed(seed(other, "completed", other), "running", other)
  seed(root, "queued")
  let snapshots = 0
  let singles = 0
  let batches = 0
  const discover = () => activeDescendants(branch, () => { snapshots++; return tasks.unsettled() }, (id) => { singles++; return tasks.get(id) }, {
    rootId: root,
    read: (seeds) => { batches++; return tasks.ancestors(seeds, branch, root) },
  })
  expect(new Set(discover().map((task) => task.taskId))).toEqual(expected)
  expect(snapshots).toBe(1)
  expect(singles).toBe(0)
  expect(batches).toBe(20)
  const cycle = seed(root, "completed")
  const back = seed(cycle, "completed")
  tasks.put({ ...tasks.get(cycle)!, parentId: back })
  seed(cycle, "running")
  const missing = seed(root, "running")
  tasks.put({ ...tasks.get(missing)!, parentId: ids("session") })
  expect(new Set(discover().map((task) => task.taskId))).toEqual(expected)
}, 30_000)

async function pausedChild() {
  const h = await boot({ steps: [stop("done"), hang] })
  all.push(h)
  const root = await openSession(h)
  await h.client.send({ type: "settings.set", patch: { subagentOwnerWake: false } })
  const run = (prompt: string, task_id?: SessionId) => h.client.send({ type: "task.run", sessionId: root, input: { description: "Work", prompt, background: true, ...(task_id ? { task_id } : {}) } })
  const first = await run("first")
  if (!first.ok) throw new Error(first.error.message)
  const child = (first.result?.task as TaskRecord).taskId
  await until(() => h.store.tasks.get(child)?.state === "completed")
  expect((await control(h, child, "pause")).ok).toBe(true)
  return { h, root, child, run }
}

async function held() {
  const { h, root, child, run } = await pausedChild()
  expect((await run("obsolete instruction", child)).ok).toBe(true)
  const queueId = h.store.queueOf(child)[0]!.queueId
  return { h, root, child, queueId, fresh: () => run("fresh instruction", child) }
}

async function onlyFresh(h: NativeHarness, child: SessionId) {
  await until(() => h.requests.length >= 2)
  expect(h.requests).toHaveLength(2)
  const messages = JSON.stringify(h.requests[1]!.messages)
  expect(messages).not.toContain("obsolete instruction")
  expect(messages).toContain("fresh instruction")
  expect(h.store.tasks.get(child)).toMatchObject({ generation: 3, state: "running" })
}

test("dispose before parent stop discards the held delivery before a new generation", async () => {
  const { h, child, root, fresh } = await held()
  expect((await h.client.send({ type: "server.dispose" })).ok).toBe(true)
  expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 1 } })
  expect((await fresh()).ok).toBe(true)
  expect((await control(h, child, "resume")).ok).toBe(true)
  await onlyFresh(h, child)
})

async function batch(h: NativeHarness, commands: Parameters<NativeHarness["client"]["send"]>[0][]) {
  const ids = createIdFactory()
  const clientId = ids("client")
  const replies = new Map<string, Frame>()
  let buffer = ""
  const socket = await Bun.connect({ unix: h.daemon.socketPath, socket: { data(_socket, bytes) {
    const lines = (buffer + new TextDecoder().decode(bytes)).split("\n")
    buffer = lines.pop()!
    for (const line of lines) {
      const frame: Frame = JSON.parse(line)
      if ((frame.kind === "ack" || frame.kind === "error") && frame.id) replies.set(frame.id, frame)
    }
  } } })
  const frame = (body: Command) => encodeFrame({ v: PROTOCOL_VERSION, kind: "command", body })
  try {
    const hello = ids("command")
    socket.write(frame({ id: hello, clientId, type: "hello", protocolVersion: PROTOCOL_VERSION, client: { name: "stop", version: "test" }, capabilities: [] }))
    await until(() => replies.get(hello)?.kind === "ack")
    const bodies = commands.map((command) => ({ ...command, id: ids("command"), clientId }))
    socket.write(bodies.map(frame).join(""))
    await until(() => bodies.every(({ id }) => replies.has(id)))
    return bodies.map(({ id }) => replies.get(id))
  } finally { socket.end() }
}

test("resume, parent stop and task.run in one socket read reject only the old delivery", async () => {
  const { h, child, root } = await held()
  const [resume, stopped, run] = await batch(h, [
    { type: "session.control", sessionId: child, action: "resume" },
    { type: "session.control", sessionId: root, action: "stop" },
    { type: "task.run", sessionId: root, input: { description: "Work", prompt: "fresh instruction", task_id: child, background: true } },
  ])
  expect(resume?.kind).toBe("ack")
  expect(stopped).toMatchObject({ kind: "ack", result: { cancelledChildren: 1 } })
  expect(run?.kind).toBe("ack")
  await onlyFresh(h, child)
  expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 1 } })
})

test("consecutive resume and pause hold the next message without a cancelled delivery", async () => {
  const { h, child } = await pausedChild()
  const [resume, pause] = await batch(h, [
    { type: "session.control", sessionId: child, action: "resume" },
    { type: "session.control", sessionId: child, action: "pause" },
  ])
  expect(resume).toMatchObject({ kind: "ack", result: { paused: false } })
  expect(pause).toMatchObject({ kind: "ack", result: { paused: true } })
  expect((await h.client.send({ type: "user.submit", sessionId: child, text: "still paused", attachments: [] })).ok).toBe(true)
  expect(h.store.queueOf(child).map((entry) => entry.text)).toEqual(["still paused"])
  expect(h.requests).toHaveLength(1)
})

test("consecutive resume and pause leave a cancelled delivery paused", async () => {
  const { h, child, root } = await held()
  const [resume, pause, stopped] = await batch(h, [
    { type: "session.control", sessionId: child, action: "resume" },
    { type: "session.control", sessionId: child, action: "pause" },
    { type: "session.control", sessionId: root, action: "stop" },
  ])
  expect(resume).toMatchObject({ kind: "ack", result: { paused: false } })
  expect(pause).toMatchObject({ kind: "ack", result: { paused: true } })
  expect(stopped).toMatchObject({ kind: "ack", result: { cancelledChildren: 1 } })
  expect((await h.client.send({ type: "user.submit", sessionId: child, text: "still paused", attachments: [] })).ok).toBe(true)
  expect(h.store.queueOf(child).map((entry) => entry.text)).toEqual(["still paused"])
  expect(h.requests).toHaveLength(1)
})

test("consecutive submit and stop after dispose keep only the person's message", async () => {
  const { h, child, root } = await held()
  expect((await h.client.send({ type: "server.dispose" })).ok).toBe(true)
  const [submit, stopped] = await batch(h, [
    { type: "user.submit", sessionId: child, text: "independent message", attachments: [] },
    { type: "session.control", sessionId: root, action: "stop" },
  ])
  expect(submit).toMatchObject({ kind: "ack" })
  expect(stopped).toMatchObject({ kind: "ack", result: { cancelledChildren: 1 } })
  await until(() => h.requests.length >= 2)
  const messages = JSON.stringify(h.requests.flatMap((request) => request.messages))
  expect(messages.match(/independent message/g)).toHaveLength(1)
  expect(messages).not.toContain("obsolete instruction")
  expect(h.store.queueOf(child)).toEqual([])
})

test("resume and stop keep independent queued messages once and in order", async () => {
  const { h, child, root } = await held()
  for (const text of ["first independent", "second independent"]) {
    expect((await h.client.send({ type: "user.submit", sessionId: child, text, attachments: [] })).ok).toBe(true)
  }
  const [resume, stopped] = await batch(h, [
    { type: "session.control", sessionId: child, action: "resume" },
    { type: "session.control", sessionId: root, action: "stop" },
  ])
  expect(resume?.kind).toBe("ack")
  expect(stopped).toMatchObject({ kind: "ack", result: { cancelledChildren: 1 } })
  await until(() => h.requests.length >= 2)
  const messages = JSON.stringify(h.requests.flatMap((request) => request.messages))
  expect(messages).not.toContain("obsolete instruction")
  expect(messages.match(/(?:first|second) independent/g)).toEqual(["first independent", "second independent"])
  expect(h.store.queueOf(child)).toEqual([])
})

async function separateTurn() {
  const { h, root, child, run } = await pausedChild()
  expect((await h.client.send({ type: "user.submit", sessionId: child, text: "personal message", attachments: [], selection: { model: { model: "gpt-6-luna" } } })).ok).toBe(true)
  expect((await run("obsolete instruction", child)).ok).toBe(true)
  const entry = h.store.queueOf(child)[1]
  if (entry === undefined) throw new Error("missing task delivery")
  return { h, root, child, run, queueId: entry.queueId }
}

test("parent stop still reaches the personal turn after manual task removal", async () => {
  const { h, child, root, queueId, run } = await separateTurn()
  h.steps.unshift(stop("idle answer"))
  expect((await run("idle sibling")).ok).toBe(true)
  await until(() => h.store.tasks.list(root).some((task) => task.state === "completed"))
  await control(h, child, "resume")
  await until(() => h.requests.length === 3)
  expect((await h.client.send({ type: "queue.remove", sessionId: child, queueId })).ok).toBe(true)
  expect(h.store.tasks.get(child)?.state).toBe("cancelled")
  expect(JSON.stringify(h.requests[2]?.messages)).toContain("personal message")
  expect(h.requests[2]?.signal.aborted).toBe(false)
  expect(h.store.tasks.stopCandidates("task.cancelled-delivery:", []).map((task) => task.taskId)).toEqual([child])
  expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 1 } })
  expect(h.requests[2]?.signal.aborted).toBe(true)
  expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 0 } })
  expect(h.store.tasks.list(root).find((task) => task.state === "completed")?.result).toBe("idle answer")
  expect(JSON.stringify(h.requests.map((request) => request.messages))).not.toContain("obsolete instruction")
})

test("manual removal settles only the pending delivery and permits a fresh task", async () => {
  const { h, child, queueId, fresh } = await held()
  expect((await h.client.send({ type: "queue.remove", sessionId: child, queueId })).ok).toBe(true)
  await control(h, child, "resume")
  expect(h.store.tasks.get(child)?.state).toBe("cancelled")
  expect((await fresh()).ok).toBe(true)
  await onlyFresh(h, child)
})

test("steering into an existing turn completes the task and permits another generation", async () => {
  const { h, child, queueId, run } = await separateTurn()
  let release = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  h.steps.unshift(async () => { await gate; return callTool("probe", {}) }, stop("steered answer"))
  await control(h, child, "resume")
  await until(() => h.requests.length === 2)
  const steer = await h.client.send({ type: "queue.steer", sessionId: child, queueId })
  release()
  expect(steer).toMatchObject({ ok: true, result: { steered: true } })
  await until(() => h.store.readAfter(child, 0, 100).filter((e) => e.type === "turn.completed").length === 2)
  expect(JSON.stringify(h.requests[2]?.messages).match(/obsolete instruction/g)).toHaveLength(1)
  expect(h.store.tasks.get(child)).toMatchObject({ generation: 2, state: "completed", result: "steered answer" })
  expect(h.store.meta.get(`task.pending-delivery:${child}`)).toBeUndefined()
  expect((await run("fresh instruction", child)).ok).toBe(true)
  await until(() => h.requests.length === 4)
  expect(JSON.stringify(h.requests[3]?.messages)).toContain("fresh instruction")
  expect(h.store.tasks.get(child)).toMatchObject({ generation: 3, state: "running" })
})

test("stop on the paused child cancels its delivery without counting itself", async () => {
  const { h, child } = await held()
  expect(await control(h, child)).toMatchObject({ ok: true, result: { cancelledTurn: false, cancelledChildren: 0, paused: true } })
  expect(h.store.tasks.get(child)?.state).toBe("cancelled")
  expect((await control(h, child, "resume")).ok).toBe(true)
  expect(h.store.queueOf(child)).toEqual([])
  expect(h.requests).toHaveLength(1)
})

for (const action of ["stop", "return", "promote", "read", "replace", "replace twice", "replace and restart"]) test(`handed delivery: ${action}`, async () => {
  const kernel = await import("@mendcode/kernel")
  const create = kernel.createSessionActor
  let input: TurnInput | undefined
  let release = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  let received: Awaited<ReturnType<NonNullable<TurnInput["takeQueued"]>>>
  const spy = spyOn(kernel, "createSessionActor").mockImplementation((options) => create({ ...options, engine: {
    ...options.engine, runTurn(turn) {
      input = turn
      const result = options.engine.runTurn({ ...turn, takeQueued: async (take) => {
        if (received === undefined) return turn.takeQueued?.(take)
        const entry = received
        received = undefined
        entry.read?.(true)
        return entry
      } })
      return action.startsWith("replace") && turn.text === "personal message" ? result.finally(() => gate) : result
    },
  } }))
  try {
    const { h, root, child, queueId, run } = await separateTurn()
    if (action === "read") h.steps.unshift(async () => { await gate; return callTool("probe", {}) }, stop("read answer"))
    await control(h, child, "resume")
    await until(() => h.requests.length === 2)
    expect((await h.client.send({ type: "queue.steer", sessionId: child, queueId })).ok).toBe(true)
    const handed = await input?.takeQueued?.({ whileTools: true })
    expect(handed?.text).toBe("obsolete instruction")
    expect(h.store.tasks.get(child)?.state).toBe("queued")
    expect((await h.client.send({ type: "queue.remove", sessionId: child, queueId })).ok).toBe(false)
    if (action.startsWith("replace")) {
      h.steps.push(stop("fresh answer"))
      expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 1 } })
      if (action === "replace and restart") {
        expect((await run("intermediate instruction", child)).ok).toBe(true)
        const db = new Database(path.join(h.dir, "mendd.db"))
        const dir = path.join(h.dir, "restored")
        mkdirSync(dir)
        try {
          db.run("CREATE TRIGGER hold_both BEFORE DELETE ON queue_items BEGIN SELECT RAISE(ABORT, 'pending removal'); END")
          expect(await control(h, child)).toMatchObject({ ok: false, error: { message: expect.stringContaining("pending removal") } })
          db.run("DROP TRIGGER hold_both")
          expect(h.store.meta.list(`task.cancelled-delivery:${child}`)).toHaveLength(2)
          db.run("VACUUM INTO ?", [path.join(dir, "mendd.db")])
        } finally { db.close() }
        release()
        const restored = await boot({ dir, project: h.project, steps: [stop("fresh answer")] })
        all.unshift(restored)
        expect((await control(restored, child, "resume")).ok).toBe(true)
        expect(restored.store.queueOf(child)).toEqual([])
        expect(restored.store.tasks.get(child)?.state).toBe("cancelled")
        expect((await restored.client.send({ type: "task.run", sessionId: root, input: { description: "Work", prompt: "fresh instruction", task_id: child } })).ok).toBe(true)
        expect(restored.requests).toHaveLength(1)
        const messages = JSON.stringify(restored.requests[0]?.messages)
        expect(messages).toContain("fresh instruction")
        expect(messages).not.toMatch(/obsolete instruction|intermediate instruction/)
        expect(restored.store.tasks.get(child)?.result).toBe("fresh answer")
        return
      }
      if (action === "replace twice") {
        expect(await run("intermediate instruction", child)).toMatchObject({ ok: true, result: { task: { state: "queued" } } })
        expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 1 } })
      }
      expect(await run("fresh instruction", child)).toMatchObject({ ok: true, result: { task: { state: "queued" } } })
      expect(h.requests).toHaveLength(2)
      release()
      await until(() => h.store.tasks.get(child)?.state === "completed")
      expect(h.requests).toHaveLength(3)
      const messages = JSON.stringify(h.requests[2]?.messages)
      expect(messages.match(/fresh instruction/g)).toHaveLength(1)
      expect(messages).not.toMatch(/obsolete instruction|intermediate instruction/)
      expect(h.store.tasks.get(child)?.result).toBe("fresh answer")
      expect(h.store.queueOf(child)).toEqual([])
      return
    }
    if (action === "read") {
      received = handed
      release()
      await until(() => h.store.tasks.get(child)?.state === "completed")
      expect(JSON.stringify(h.requests[2]?.messages).match(/obsolete instruction/g)).toHaveLength(1)
      expect(h.store.tasks.get(child)?.result).toBe("read answer")
      return
    }
    await control(h, child, "pause")
    if (action === "return") handed?.read?.(false)
    if (action === "promote") {
      h.steps.push(stop("promoted answer"))
      await control(h, child, "resume")
      expect((await h.client.send({ type: "queue.promote", sessionId: child, queueId })).ok).toBe(true)
      await until(() => h.store.tasks.get(child)?.state === "completed")
      expect(JSON.stringify(h.requests[2]?.messages).match(/obsolete instruction/g)).toHaveLength(1)
      expect(h.store.tasks.get(child)?.result).toBe("promoted answer")
      return
    }
    expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 1 } })
    await control(h, child, "resume")
    expect(h.store.queueOf(child)).toEqual([])
    expect(h.store.meta.list(`task.cancelled-delivery:${child}`)).toEqual([])
    expect(h.store.tasks.get(child)?.state).toBe("cancelled")
    expect(JSON.stringify(h.requests.map((r) => r.messages))).not.toContain("obsolete instruction")
    expect(h.requests).toHaveLength(2)
  } finally { release(); spy.mockRestore() }
})

test("separate model turn leaves the delivery queued until parent stop", async () => {
  const { h, root, child } = await separateTurn()
  await control(h, child, "resume")
  await until(() => h.requests.length === 2)
  expect(h.store.tasks.get(child)?.state).toBe("queued")
  expect(h.store.sessionBackground.get(child)?.state).toBe("queued")
  expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 1 } })
  expect(h.requests[1]?.signal.aborted).toBe(true)
  expect((await control(h, child, "resume")).ok).toBe(true)
  expect(h.store.queueOf(child)).toEqual([])
  expect(h.store.tasks.get(child)?.state).toBe("cancelled")
  expect(JSON.stringify(h.requests[1]?.messages)).toContain("personal message")
  expect(JSON.stringify(h.requests.map((r) => r.messages))).not.toContain("obsolete instruction")
})

test("independent turn during resume, stop and task.run cannot claim the new delivery", async () => {
  const { h, root, child } = await held()
  h.steps.unshift([{ type: "usage", usage: { input: 37, output: 3, reasoning: 0, cacheRead: 0, cacheWrite: 0 } }, ...stop("personal answer")])
  h.steps[1] = stop("task answer")
  const stats = h.store.tasks.get(child)?.stats
  expect((await h.client.send({ type: "user.submit", sessionId: child, text: "personal message", attachments: [] })).ok).toBe(true)
  const [resume, stopped, run] = await batch(h, [
    { type: "session.control", sessionId: child, action: "resume" },
    { type: "session.control", sessionId: root, action: "stop" },
    { type: "task.run", sessionId: root, input: { description: "Work", prompt: "fresh instruction", task_id: child, background: true } },
  ])
  expect(resume?.kind).toBe("ack")
  expect(stopped).toMatchObject({ kind: "ack", result: { cancelledChildren: 1 } })
  expect(run?.kind).toBe("ack")
  expect(h.store.readAfter(child, 0, 100).some((event) => event.type === "queue.added" && event.text === "fresh instruction")).toBe(true)
  await until(() => h.requests.length >= 3)
  expect(JSON.stringify(h.requests[1]?.messages)).toContain("personal message")
  expect(JSON.stringify(h.requests[2]?.messages).match(/fresh instruction/g)).toHaveLength(1)
  expect(JSON.stringify(h.requests.map((r) => r.messages))).not.toContain("obsolete instruction")
  await until(() => h.store.tasks.get(child)?.state === "completed")
  expect(h.store.tasks.get(child)).toMatchObject({ generation: 3, result: "task answer", stats })
})

test("failed cancellation marker leaves the generation retryable", async () => {
  const { h, root, child, queueId } = await held()
  const db = new Database(path.join(h.dir, "mendd.db"))
  try {
    db.run(`CREATE TRIGGER block_marker BEFORE INSERT ON meta WHEN NEW.value = '${queueId}' BEGIN SELECT RAISE(ABORT, 'blocked marker'); END`)
    expect(await control(h, root)).toMatchObject({ ok: false, error: { message: expect.stringContaining("blocked marker") } })
    expect(h.store.tasks.get(child)?.state).toBe("queued")
    expect(h.store.meta.list(`task.cancelled-delivery:${child}`)).toEqual([])
  } finally { db.run("DROP TRIGGER IF EXISTS block_marker"); db.close() }
  expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 1 } })
  expect((await control(h, child, "resume")).ok).toBe(true)
  expect(h.store.queueOf(child)).toEqual([])
  expect(h.requests).toHaveLength(1)
})

test("promotion rejects a marked delivery restored after a failed removal", async () => {
  const { h, child, queueId } = await failedRemoval()
  expect((await h.client.send({ type: "server.dispose" })).ok).toBe(true)
  expect(await h.client.send({ type: "queue.promote", sessionId: child, queueId })).toMatchObject({ ok: false, error: { code: "target_mismatch" } })
  expect(h.store.queueOf(child)).toEqual([])
  expect(h.requests).toHaveLength(1)
})

async function failedRemoval() {
  const setup = await held()
  const { h, child, root, queueId } = setup
  const db = new Database(path.join(h.dir, "mendd.db"))
  try {
    db.run(`CREATE TRIGGER block_removal BEFORE DELETE ON queue_items WHEN OLD.queue_id = '${queueId}' BEGIN SELECT RAISE(ABORT, 'blocked removal'); END`)
    expect(await control(h, root)).toMatchObject({ ok: false, error: { message: expect.stringContaining("blocked removal") } })
    expect(h.store.tasks.get(child)).toMatchObject({ state: "cancelled", generation: 2 })
    expect(h.store.queueOf(child).map((entry) => entry.queueId)).toEqual([queueId])
  } finally { db.run("DROP TRIGGER IF EXISTS block_removal"); db.close() }
  return setup
}

test("restart and stop retry remove the marked delivery from a restored actor", async () => {
  const { h, root, child } = await failedRemoval()
  await h.daemon.stop()
  h.client.close()
  const next = await boot({ dir: h.dir, project: h.project, steps: [hang] })
  all.unshift(next)
  await control(next, child, "pause")
  expect(await control(next, root)).toMatchObject({ ok: true, result: { cancelledChildren: 0 } })
  expect(await next.client.send({ type: "queue.list", sessionId: child })).toMatchObject({ ok: true, result: { entries: [] } })
  await control(next, child, "resume")
  expect(next.requests).toHaveLength(0)
})

test("a second cancellation cannot replace an unresolved first delivery", async () => {
  const { h, root, child, fresh } = await failedRemoval()
  expect((await fresh()).ok).toBe(true)
  expect(h.store.queueOf(child).map((entry) => entry.text)).toEqual(["fresh instruction"])
  expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 1 } })
  expect((await h.client.send({ type: "server.dispose" })).ok).toBe(true)
  expect((await control(h, child, "resume")).ok).toBe(true)
  expect(h.store.queueOf(child)).toEqual([])
  expect(h.requests).toHaveLength(1)
})

test("failed queue write cannot resurrect a cancelled child", async () => {
  const { h, child, root } = await failedRemoval()
  expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 0 } })
  expect((await h.client.send({ type: "server.dispose" })).ok).toBe(true)
  expect((await control(h, child, "resume")).ok).toBe(true)
  expect(h.store.tasks.get(child)).toMatchObject({ state: "cancelled", generation: 2 })
  expect(h.store.queueOf(child)).toEqual([])
  expect(await control(h, child)).toMatchObject({ ok: true, result: { cancelledTurn: false } })
  expect(h.requests).toHaveLength(1)
})

test("fresh work after failed queue write cannot join a cancelled instruction", async () => {
  const { h, child, fresh } = await failedRemoval()
  expect((await h.client.send({ type: "server.dispose" })).ok).toBe(true)
  expect((await fresh()).ok).toBe(true)
  expect((await control(h, child, "resume")).ok).toBe(true)
  await until(() => h.requests.length === 2)
  const messages = JSON.stringify(h.requests[1]!.messages)
  expect(messages).toContain("fresh instruction")
  expect(messages).not.toContain("obsolete instruction")
  expect(h.store.tasks.get(child)).toMatchObject({ state: "running", generation: 3 })
})

test("task submissions have distinct message identities and stop preserves unrelated entries", async () => {
  const { h, root, child, queueId } = await held()
  const entries = h.store.readAfter(child, 0, 100).filter((event) => event.type === "queue.added")
  expect(new Set(entries.map((event) => event.messageId).filter(Boolean)).size).toBe(2)
  expect((await h.client.send({ type: "user.submit", sessionId: child, text: "independent", attachments: [] })).ok).toBe(true)
  expect((await control(h, root)).ok).toBe(true)
  expect(h.store.queueOf(child).map((entry) => entry.text)).toEqual(["independent"])
  expect(h.store.queueOf(child)[0]!.queueId).not.toBe(queueId)
})

test("resume and parent stop in one socket read", async () => {
  const { h, child, root, queueId, fresh } = await held()
  const ids = createIdFactory()
  const clientId = ids("client")
  const frames: Frame[] = []
  let buffer = ""
  const socket = await Bun.connect({ unix: h.daemon.socketPath, socket: { data(_socket, bytes) {
    const lines = (buffer + new TextDecoder().decode(bytes)).split("\n")
    buffer = lines.pop()!
    for (const line of lines) frames.push(JSON.parse(line))
  } } })
  const frame = (body: Command) => encodeFrame({ v: PROTOCOL_VERSION, kind: "command", body })
  const reply = (id: string) => frames.find((f) => (f.kind === "ack" || f.kind === "error") && f.id === id)
  try {
    const hello = ids("command")
    socket.write(frame({ id: hello, clientId, type: "hello", protocolVersion: PROTOCOL_VERSION, client: { name: "stop", version: "test" }, capabilities: [] }))
    await until(() => reply(hello)?.kind === "ack")
    const id = ids("command")
    socket.write(frame({ id: ids("command"), clientId, type: "session.control", sessionId: child, action: "resume" }) +
      frame({ id, clientId, type: "session.control", sessionId: root, action: "stop" }))
    await until(() => !!reply(id))
    expect(reply(id)).toMatchObject({ kind: "ack", result: { cancelledChildren: 1 } })
    expect(h.store.tasks.get(child)).toMatchObject({ state: "cancelled", generation: 2 })
    const events = h.store.readAfter(child, 0, 100)
    const start = events.find((event) => event.type === "turn.started" && event.queueId === queueId)
    if (start?.type === "turn.started") expect(events.some((event) => event.type === "turn.cancelled" && event.turnId === start.turnId)).toBe(true)
    expect(h.requests).toHaveLength(1)
    expect((await fresh()).ok).toBe(true)
    await until(() => h.requests.length === 2)
    expect(h.store.tasks.get(child)).toMatchObject({ state: "running", generation: 3 })
    expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 1 } })
  } finally { socket.end() }
})

test("stopping the parent after a restart still removes the instruction waiting in a paused child", async () => {
  const { h, root, child } = await held()
  await h.daemon.stop()
  h.client.close()
  const next = await boot({ dir: h.dir, project: h.project, steps: [hang] })
  all.unshift(next)
  await control(next, child, "pause")
  expect((await control(next, root)).ok).toBe(true)
  expect(next.store.queueOf(child)).toEqual([])
  await control(next, child, "resume")
  expect(next.requests).toHaveLength(0)
})

/** The daemon ends with the instruction still waiting in the child, which the next one holds paused. */
async function restarted() {
  const { h, root, child } = await held()
  await h.daemon.stop()
  h.client.close()
  const next = await boot({ dir: h.dir, project: h.project, steps: [hang] })
  all.unshift(next)
  await control(next, child, "pause")
  return { next, root, child, run: (prompt: string) => next.client.send({ type: "task.run", sessionId: root, input: { description: "Work", prompt, background: true, task_id: child } }) }
}

test("stopping a child directly after a restart removes the instruction waiting in it", async () => {
  const { next, child } = await restarted()
  expect((await control(next, child)).ok).toBe(true)
  expect(next.store.queueOf(child)).toEqual([])
  await control(next, child, "resume")
  expect(next.requests).toHaveLength(0)
})

test("a task resumed after a restart keeps the waiting instruction in its one entry, which a stop removes", async () => {
  const { next, root, child, run } = await restarted()
  expect((await run("fresh instruction")).ok).toBe(true)
  expect(next.store.queueOf(child).map((entry) => entry.text)).toEqual(["obsolete instruction\n\nfresh instruction"])
  expect((await control(next, root)).ok).toBe(true)
  expect(next.store.queueOf(child)).toEqual([])
})

test("the instruction waiting after a restart is replaced only once the joined one is stored, and the two fit one entry", async () => {
  const { next, child, run } = await restarted()
  const long = "x".repeat(65_530)
  expect((await next.client.send({ type: "queue.edit", sessionId: child, queueId: next.store.queueOf(child)[0]!.queueId, text: long })).ok).toBe(true)
  const before = next.store.readAfter(child, 0, 100).at(-1)!.seq
  expect((await run("fresh instruction")).ok).toBe(true)
  const queued = next.store.queueOf(child)
  expect(queued).toHaveLength(1)
  expect(queued[0]!.text).toHaveLength(65_536)
  expect(queued[0]!.text.endsWith("x\n\nfresh instruction")).toBe(true)
  const changes = next.store.readAfter(child, before, 100).filter((event) => event.type === "queue.changed")
  expect(changes.filter((event) => event.type === "queue.changed" && !event.queue.length)).toEqual([])
})

test("removing a delivery from a disposed child also updates the queue its events describe", async () => {
  const { h, root, child } = await held()
  expect((await h.client.send({ type: "server.dispose" })).ok).toBe(true)
  expect((await control(h, root)).ok).toBe(true)
  const events = h.store.readAfter(child, 0, 200)
  expect(events.findLast((event) => event.type === "queue.changed")).toMatchObject({ queue: [] })
  expect(events.findLast((event) => event.type === "foreground.state")).toMatchObject({ state: "idle" })
})

test("a child's queued task is forgotten once its turn starts", async () => {
  const { h, child } = await held()
  const key = `task.pending-delivery:${child}`
  expect(h.store.meta.get(key)).toBeDefined()
  await control(h, child, "resume")
  await until(() => h.requests.length === 2)
  expect(h.store.meta.get(key)).toBeUndefined()
})

test("a queued task that joins another message's turn is forgotten too", async () => {
  const { h, child, run } = await pausedChild()
  expect((await h.client.send({ type: "user.submit", sessionId: child, text: "queued first", attachments: [] })).ok).toBe(true)
  expect((await run("then the task", child)).ok).toBe(true)
  const key = `task.pending-delivery:${child}`
  expect(h.store.meta.get(key)).toBeDefined()
  await control(h, child, "resume")
  await until(() => h.requests.length === 2)
  expect(h.store.readAfter(child, 0, 200).findLast((event) => event.type === "turn.started")).toMatchObject({ joinedQueueIds: [expect.any(String)] })
  expect(h.store.meta.get(key)).toBeUndefined()
})

test("a restart recovers a waiting task behind more than a thousand stale rows", async () => {
  const { h, root, child } = await held()
  // "0" sorts before every session id, so the child's row is past the first page.
  for (let i = 0; i < 1_001; i++) h.store.meta.set(`task.pending-delivery:0${String(i).padStart(4, "0")}`, "1:gone")
  await h.daemon.stop()
  h.client.close()
  const next = await boot({ dir: h.dir, project: h.project, steps: [hang] })
  all.unshift(next)
  await control(next, child, "pause")
  expect((await control(next, root)).ok).toBe(true)
  expect(next.store.queueOf(child)).toEqual([])
  expect(next.store.meta.list("task.pending-delivery:0")).toEqual([])
})

test("joined instructions never pass one message, and say when the start is missing", () => {
  const limit = 65_536
  expect(joinInstructions("old", "new", limit)).toEqual({ text: "old\n\nnew", cut: false })
  expect(joinInstructions("a".repeat(limit - 5), "new", limit)).toMatchObject({ cut: false })
  for (const next of [100, limit - 200, limit - 3, limit - 2, limit - 1, limit]) {
    const both = joinInstructions("a".repeat(limit), "n".repeat(next), limit)
    expect(both.cut).toBe(true)
    expect(both.text.length).toBeLessThanOrEqual(limit)
    expect(both.text.endsWith("n".repeat(next))).toBe(true)
    if (both.text.length > next) expect(both.text).toStartWith("[the beginning of an earlier instruction is missing]")
  }
  // No room for any old word, room for the mark.
  expect(joinInstructions("a".repeat(limit), "n".repeat(limit - 54), limit).text).toBe(`[the beginning of an earlier instruction is missing]\n\n${"n".repeat(limit - 54)}`)
})
