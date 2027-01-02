import { afterEach, expect, spyOn, test } from "bun:test"
import * as kernel from "@mendcode/kernel"
import { createClient } from "@mendcode/client"
import { createIdFactory, type SessionId, type TaskRecord, type TurnId } from "@mendcode/protocol"
import { createChildTasks } from "../src/child-tasks"
import { boot, callTool, hang, openSession, stop, until, type NativeHarness } from "./native-harness"

const all: NativeHarness[] = []
afterEach(async () => { for (const h of all.splice(0).reverse()) await h.cleanup() })
const start = async (options: Parameters<typeof boot>[0] = {}) => { const h = await boot(options); all.push(h); return h }
const control = (h: NativeHarness, sessionId: SessionId) => h.client.send({ type: "session.control", sessionId, action: "stop" })
const background = async (h: NativeHarness, parent: SessionId) => {
  const reply = await h.client.send({ type: "task.run", sessionId: parent, input: { description: "Work", prompt: "Wait", background: true } })
  if (!reply.ok) throw new Error(reply.error.message)
  return reply.result?.task as TaskRecord
}

test("walks a large active tree with one read", async () => {
  const { activeDescendants } = await import("../src/agent-tree")
  const root = "root" as SessionId
  const rows = Array.from({ length: 10_000 }, (_, i) => ({
    taskId: `task-${i}` as SessionId,
    parentId: (i === 0 ? root : `task-${i - 1}`) as SessionId,
    rootId: root,
  }) as TaskRecord).reverse()
  let reads = 0
  const found = activeDescendants(root, () => { reads++; return rows })
  expect(reads).toBe(1)
  expect(new Set(found.map((row) => row.taskId)).size).toBe(10_000)
})

test("walks wide trees across the old limit without duplicates or other roots", async () => {
  const { activeDescendants } = await import("../src/agent-tree")
  const root = "root" as SessionId
  for (const count of [0, 63, 64, 65, 10_000]) {
    const rows = Array.from({ length: count }, (_, i) => ({ taskId: `task-${i}` as SessionId, parentId: root, rootId: root }) as TaskRecord)
    const other = { taskId: "other" as SessionId, parentId: "other-root" as SessionId, rootId: "other-root" as SessionId } as TaskRecord
    let reads = 0
    const found = activeDescendants(root, () => { reads++; return [...rows.reverse(), ...rows.slice(0, 1), other] })
    expect(reads).toBe(1)
    expect(found).toHaveLength(count)
    expect(new Set(found.map((row) => row.taskId)).size).toBe(count)
  }
})

test("keeps an orphaned root descendant but confines a branch and handles cycles", async () => {
  const { activeDescendants } = await import("../src/agent-tree")
  const root = "root" as SessionId
  const branch = "branch" as SessionId
  const rows = [
    { taskId: branch, parentId: root, rootId: root },
    { taskId: "leaf", parentId: branch, rootId: root },
    { taskId: "orphan", parentId: "finished", rootId: root },
    { taskId: "sibling", parentId: root, rootId: root },
    { taskId: root, parentId: "leaf", rootId: root },
  ] as TaskRecord[]
  expect(new Set<string>(activeDescendants(root, () => rows).map((row) => row.taskId))).toEqual(new Set<string>([branch, "leaf", "orphan", "sibling"]))
  expect<string[]>(activeDescendants(branch, () => rows).map((row) => row.taskId)).toEqual(["leaf", root, "sibling"])
})

test("stop settles a wide queued tree and orphan, without touching another chat", async () => {
  const h = await start()
  const root = await openSession(h)
  const other = await openSession(h)
  const ids = createIdFactory()
  const make = (parentId: SessionId, rootId: SessionId, state: TaskRecord["state"]): TaskRecord => ({
    taskId: ids("session"), parentId, rootId, depth: parentId === rootId ? 1 : 2, generation: 1,
    description: "Work", agent: "general", background: false, state, result: "", createdAt: 1, startedAt: 1, updatedAt: 1,
  })
  const children = Array.from({ length: 64 }, () => make(root, root, "queued"))
  const grandchildren = Array.from({ length: 36 }, (_, i) => make(children[i % children.length]!.taskId, root, "queued"))
  const finishedParent = ids("session")
  const orphan = make(finishedParent, root, "queued")
  const untouched = make(other, other, "queued")
  const terminal = make(root, root, "completed")
  h.store.createSession({ id: finishedParent, directory: h.project, title: "Finished", parentId: root })
  for (const row of [...children, ...grandchildren, orphan, untouched, terminal]) {
    h.store.createSession({ id: row.taskId, directory: h.project, title: "Work", parentId: row.parentId })
    h.store.tasks.put(row)
  }
  expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledTurn: false, cancelledChildren: 101 } })
  for (const row of [...children, ...grandchildren, orphan]) expect(h.store.tasks.get(row.taskId)?.state).toBe("cancelled")
  expect(h.store.tasks.get(untouched.taskId)?.state).toBe("queued")
  expect(h.store.tasks.get(terminal.taskId)?.state).toBe("completed")
  expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 0 } })
})

test("stop on a branch cancels its turn and descendant, not parent or sibling", async () => {
  const h = await start({ steps: [hang, hang, hang, hang] })
  const root = await openSession(h)
  await h.client.send({ type: "settings.set", patch: { subagentDepth: 2 } })
  await h.client.send({ type: "user.submit", sessionId: root, text: "Wait", attachments: [] })
  await until(() => h.requests.length === 1)
  const branch = await background(h, root)
  const sibling = await background(h, root)
  const leaf = await background(h, branch.taskId)
  await until(() => h.requests.length === 4)
  expect(await control(h, branch.taskId)).toMatchObject({ ok: true, result: { cancelledTurn: true, cancelledChildren: 1 } })
  await until(() => h.store.tasks.get(leaf.taskId)?.state === "cancelled" && h.store.tasks.get(branch.taskId)?.state === "cancelled")
  expect(h.store.tasks.get(sibling.taskId)?.state).toBe("running")
  expect(h.store.turns.list(root).at(-1)?.status).toBe("running")
  expect(await control(h, branch.taskId)).toMatchObject({ ok: true, result: { cancelledTurn: false, cancelledChildren: 0 } })
})

test("stop removes a held child submission, preserves another message and permits an explicit new generation", async () => {
  const h = await start({ steps: [stop("first"), stop("other"), stop("resumed")] })
  const root = await openSession(h)
  const child = await background(h, root)
  await until(() => h.store.tasks.get(child.taskId)?.state === "completed")
  expect((await h.client.send({ type: "session.control", sessionId: child.taskId, action: "pause" })).ok).toBe(true)
  const other = await h.client.send({ type: "user.submit", sessionId: child.taskId, text: "Other message", attachments: [] })
  expect(other.ok).toBe(true)
  const input = { description: "Resume", prompt: "Cancelled work", task_id: child.taskId, background: true, clientRequestId: "request-1" }
  const submitted = await h.client.send({ type: "task.run", sessionId: root, input })
  expect(submitted.ok).toBe(true)
  expect(h.store.tasks.get(child.taskId)).toMatchObject({ generation: 2, state: "queued" })
  expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 1 } })
  expect(h.store.tasks.get(child.taskId)).toMatchObject({ generation: 2, state: "cancelled" })
  const replay = await h.client.send({ type: "task.run", sessionId: root, input })
  expect(replay).toMatchObject({ ok: true, result: { task: { generation: 2, state: "cancelled" } } })
  expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 0 } })
  await h.client.send({ type: "session.control", sessionId: child.taskId, action: "resume" })
  await until(() => h.store.tasks.get(child.taskId)?.state === "completed")
  expect(h.requests).toHaveLength(2)
  const resumed = await h.client.send({ type: "task.run", sessionId: root, input: { description: "Again", prompt: "New work", task_id: child.taskId, background: true } })
  expect(resumed.ok).toBe(true)
  await until(() => h.requests.length === 3)
})

test("a queued generation cancelled while submission waits stays cancelled and replays its receipt", async () => {
  const h = await start()
  const root = await openSession(h)
  const ids = createIdFactory()
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const changes: string[] = []
  let launches = 0
  const tasks = createChildTasks({
    store: h.store, now: Date.now, id: () => ids("session"), queueId: () => ids("queue"),
    changed: (task) => changes.push(task.state), wake: () => {}, background: () => {},
    agent: () => true, model: () => undefined, permission: () => "full", bare: () => {}, cancel: async () => {},
    submit: async (session, _text, _mode, _command, generation) => {
      await gate
      const current = h.store.tasks.get(session)
      if (current?.generation === generation && current.state === "queued") launches++
    },
  })
  const input = { description: "Work", prompt: "Wait", background: true, clientRequestId: "request-1" }
  const running = tasks.port.run(root, input, new AbortController().signal)
  const task = h.store.tasks.list(root)[0]!
  expect(tasks.cancelQueued(task.taskId, task.generation + 1)).toBe(false)
  expect(tasks.cancelQueued(task.taskId, task.generation)).toBe(true)
  expect(tasks.cancelQueued(task.taskId, task.generation)).toBe(false)
  release()
  expect((await running).state).toBe("cancelled")
  expect((await tasks.port.run(root, input, new AbortController().signal)).generation).toBe(1)
  expect(changes).toEqual(["queued", "cancelled"])
  expect(launches).toBe(0)
})

test("simultaneous stops count a queued generation only once", async () => {
  const h = await start({ steps: [stop("first")] })
  const root = await openSession(h)
  const child = await background(h, root)
  await until(() => h.store.tasks.get(child.taskId)?.state === "completed")
  await h.client.send({ type: "session.control", sessionId: child.taskId, action: "pause" })
  await h.client.send({ type: "task.run", sessionId: root, input: { description: "Wait", prompt: "Wait", task_id: child.taskId, background: true } })
  const replies = await Promise.all([control(h, root), control(h, root)])
  expect(replies.every((reply) => reply.ok)).toBe(true)
  expect(replies.reduce((sum, reply) => sum + (reply.ok ? Number(reply.result?.cancelledChildren) : 0), 0)).toBe(1)
  expect(h.store.tasks.get(child.taskId)?.state).toBe("cancelled")
})

test("stop counts a real turn and a queued child but not an active row without a turn", async () => {
  const h = await start({ steps: [hang] })
  const root = await openSession(h)
  const child = await background(h, root)
  await until(() => h.store.tasks.get(child.taskId)?.state === "running")
  const ids = createIdFactory()
  const queued = { ...child, taskId: ids("session"), state: "queued" as const }
  const finishing = { ...child, taskId: ids("session"), state: "needs_input" as const }
  for (const row of [queued, finishing]) {
    h.store.createSession({ id: row.taskId, directory: h.project, title: "Work", parentId: root })
    h.store.tasks.put(row)
  }
  expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 2 } })
  await until(() => h.store.tasks.get(child.taskId)?.state === "cancelled")
  expect(h.store.tasks.get(queued.taskId)?.state).toBe("cancelled")
  expect(h.store.tasks.get(finishing.taskId)?.state).toBe("needs_input")
  expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 0 } })
})

test("stop cancels 64 running children and 36 running background grandchildren", async () => {
  const h = await start({ steps: Array.from({ length: 101 }, () => hang) })
  const root = await openSession(h)
  const other = await openSession(h)
  const settings = await h.client.send({ type: "settings.set", patch: { subagentDepth: 2, subagentMaxChildren: 64, subagentMaxDescendants: 128, subagentOwnerWake: false } })
  expect(settings.ok).toBe(true)
  const children: TaskRecord[] = []
  for (let i = 0; i < 64; i++) children.push(await background(h, root))
  const grandchildren: TaskRecord[] = []
  for (let i = 0; i < 36; i++) grandchildren.push(await background(h, children[i]!.taskId))
  const unrelated = await background(h, other)
  await until(() => h.requests.length === 101, 30_000)
  const tree = [...children, ...grandchildren]
  expect(tree.every((task) => h.store.tasks.get(task.taskId)?.state === "running")).toBe(true)
  expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 100 } })
  await until(() => tree.every((task) => h.store.tasks.get(task.taskId)?.state === "cancelled"), 30_000)
  expect(h.store.tasks.get(unrelated.taskId)?.state).toBe("running")
  expect(h.store.tasks.unsettled(["queued", "running", "needs_input"]).filter((task) => task.rootId === root)).toHaveLength(0)
  expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 0 } })
}, 60_000)

test("stop reports a storage failure after stopping the other descendants and retries only the survivor", async () => {
  const h = await start({ steps: [hang, hang] })
  const root = await openSession(h)
  const first = await background(h, root)
  const second = await background(h, root)
  await until(() => h.requests.length === 2)
  const get = h.store.tasks.get
  let fail = true
  h.store.tasks.get = (id) => {
    if (fail && id === first.taskId) { fail = false; throw new Error("example storage failure") }
    return get(id)
  }
  try {
    const reply = await control(h, root)
    expect(reply).toMatchObject({ ok: false, error: { code: "target_mismatch", message: "Error: example storage failure" } })
    await until(() => get(second.taskId)?.state === "cancelled")
    expect(get(first.taskId)?.state).toBe("running")
    expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 1 } })
    await until(() => get(first.taskId)?.state === "cancelled")
    expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 0 } })
  } finally { h.store.tasks.get = get }
})

test("stop does not cancel a generation replaced after the tree snapshot", async () => {
  const h = await start({ steps: [hang, hang] })
  const root = await openSession(h)
  const replaced = await background(h, root)
  const other = await background(h, root)
  await until(() => h.requests.length === 2)
  const unsettled = h.store.tasks.unsettled
  let replace = true
  h.store.tasks.unsettled = (states) => {
    const rows = unsettled(states)
    if (replace) {
      replace = false
      const current = h.store.tasks.get(replaced.taskId)!
      h.store.tasks.put({ ...current, generation: current.generation + 1 })
    }
    return rows
  }
  try {
    expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 1 } })
    await until(() => h.store.tasks.get(other.taskId)?.state === "cancelled")
    expect(h.store.tasks.get(replaced.taskId)).toMatchObject({ generation: 2, state: "running" })
    expect(h.store.turns.list(replaced.taskId).at(-1)?.status).toBe("running")
  } finally { h.store.tasks.unsettled = unsettled }
})

test("stop before the real child submit prevents the turn from starting", async () => {
  const h = await start({ steps: [hang] })
  const root = await openSession(h)
  let release!: () => void
  let blocked!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const waiting = new Promise<void>((resolve) => { blocked = resolve })
  const create = kernel.createSessionActor
  const spy = spyOn(kernel, "createSessionActor").mockImplementation((options) => {
    const actor = create(options)
    const handle = actor.handle
    actor.handle = async (...args) => {
      if (args[0].type === "session.permission.set" && options.sessionId !== root) {
        blocked()
        await gate
      }
      return handle(...args)
    }
    return actor
  })
  try {
    const started = h.client.send({ type: "task.run", sessionId: root, input: { description: "Work", prompt: "Wait", background: true } })
    await waiting
    const child = h.store.tasks.list(root)[0]!
    expect(child.state).toBe("queued")
    expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 1 } })
    release()
    expect((await started).ok).toBe(true)
    expect(h.store.tasks.get(child.taskId)?.state).toBe("cancelled")
    expect(h.store.turns.list(child.taskId)).toHaveLength(0)
    expect(h.requests).toHaveLength(0)
  } finally { release(); spy.mockRestore() }
})

test("an actor rejecting cancellation does not prevent the other stops and retry counts the remaining turn", async () => {
  const h = await start({ steps: [hang, hang, hang] })
  const root = await openSession(h)
  const create = kernel.createSessionActor
  let rejected: SessionId | undefined
  let reject = true
  const spy = spyOn(kernel, "createSessionActor").mockImplementation((options) => {
    const actor = create(options)
    const handle = actor.handle
    actor.handle = async (...args) => {
      if (args[0].type === "turn.cancel" && options.sessionId === rejected && reject) {
        reject = false
        return { ok: false, code: "invalid_command", message: "example actor failure" }
      }
      return handle(...args)
    }
    return actor
  })
  try {
    const first = await background(h, root)
    rejected = first.taskId
    const second = await background(h, root)
    await h.client.send({ type: "user.submit", sessionId: root, text: "Wait", attachments: [] })
    await until(() => h.requests.length === 3)
    expect(await control(h, root)).toMatchObject({ ok: false, error: { code: "target_mismatch", message: "Error: example actor failure" } })
    await until(() => h.store.tasks.get(second.taskId)?.state === "cancelled" && h.store.turns.list(root).at(-1)?.status === "cancelled")
    expect(h.store.tasks.get(first.taskId)?.state).toBe("running")
    expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledTurn: false, cancelledChildren: 1 } })
    await until(() => h.store.tasks.get(first.taskId)?.state === "cancelled")
    expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 0 } })
  } finally { spy.mockRestore() }
})

test("a turn replaced while cancellation is in flight does not cancel the new generation", async () => {
  const h = await start({ steps: [hang, hang] })
  const root = await openSession(h)
  const create = kernel.createSessionActor
  let target: SessionId | undefined
  let release!: () => void
  let blocked!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const waiting = new Promise<void>((resolve) => { blocked = resolve })
  let intercept = true
  const spy = spyOn(kernel, "createSessionActor").mockImplementation((options) => {
    const actor = create(options)
    const handle = actor.handle
    actor.handle = async (...args) => {
      if (args[0].type === "turn.cancel" && options.sessionId === target && intercept) { intercept = false; blocked(); await gate }
      return handle(...args)
    }
    return actor
  })
  const client = createClient({ socketPath: h.daemon.socketPath, name: "other-test" })
  await client.connect()
  try {
    const child = await background(h, root)
    target = child.taskId
    await until(() => h.requests.length === 1)
    const stopping = control(h, root)
    await waiting
    const turn = h.store.turns.list(child.taskId).at(-1)!
    expect((await client.send({ type: "turn.cancel", sessionId: child.taskId, turnId: turn.turnId as TurnId })).ok).toBe(true)
    await until(() => h.store.tasks.get(child.taskId)?.state === "cancelled")
    const resumed = await client.send({ type: "task.run", sessionId: root, input: { description: "Again", prompt: "Wait", task_id: child.taskId, background: true } })
    expect(resumed.ok).toBe(true)
    await until(() => h.requests.length === 2 && h.store.tasks.get(child.taskId)?.state === "running")
    release()
    expect(await stopping).toMatchObject({ ok: true, result: { cancelledChildren: 0 } })
    expect(h.store.tasks.get(child.taskId)).toMatchObject({ generation: 2, state: "running" })
    expect(h.store.turns.list(child.taskId).at(-1)?.status).toBe("running")
  } finally { release(); client.close(); spy.mockRestore() }
})

test("stop cancels an orphaned grandchild waiting on a real approval", async () => {
  let finish!: () => void
  const gate = new Promise<void>((resolve) => { finish = resolve })
  const h = await start({ shell: true, steps: [async () => { await gate; return stop("finished") }, callTool("shell", { command: "echo example" })] })
  try {
    const root = await openSession(h, "ask")
    await h.client.send({ type: "settings.set", patch: { subagentDepth: 2, subagentOwnerWake: false } })
    const parent = await background(h, root)
    await until(() => h.requests.length === 1)
    const child = await background(h, parent.taskId)
    await until(() => h.store.tasks.get(child.taskId)?.state === "needs_input")
    expect(h.store.turns.list(child.taskId).at(-1)?.status).toBe("running")
    const pending = await h.client.pendingInteractions(h.project, "permission")
    expect(pending.ok && pending.requests.some((request) => request.sessionID === child.taskId)).toBe(true)
    finish()
    await until(() => h.store.tasks.get(parent.taskId)?.state === "completed")
    expect(h.store.tasks.get(child.taskId)).toMatchObject({ parentId: parent.taskId, rootId: root, state: "needs_input" })
    expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 1 } })
    await until(() => h.store.tasks.get(child.taskId)?.state === "cancelled")
    const remaining = await h.client.pendingInteractions(h.project, "permission")
    expect(remaining.ok).toBe(true)
    expect(remaining.ok && remaining.requests.some((request) => request.sessionID === child.taskId)).toBe(false)
    expect(h.store.tasks.unsettled(["queued", "running", "needs_input"]).filter((task) => task.rootId === root)).toHaveLength(0)
  } finally { finish() }
})

test("a child finishing naturally during stop keeps its result and is not counted", async () => {
  let finish!: () => void
  let release!: () => void
  let blocked!: () => void
  const work = new Promise<void>((resolve) => { finish = resolve })
  const gate = new Promise<void>((resolve) => { release = resolve })
  const waiting = new Promise<void>((resolve) => { blocked = resolve })
  const h = await start({ steps: [async () => { await work; return stop("finished naturally") }] })
  const root = await openSession(h)
  const create = kernel.createSessionActor
  let target: SessionId | undefined
  const spy = spyOn(kernel, "createSessionActor").mockImplementation((options) => {
    const actor = create(options)
    const handle = actor.handle
    actor.handle = async (...args) => {
      if (args[0].type === "turn.cancel" && options.sessionId === target) { blocked(); await gate }
      return handle(...args)
    }
    return actor
  })
  try {
    const child = await background(h, root)
    target = child.taskId
    await until(() => h.requests.length === 1)
    const stopping = control(h, root)
    await waiting
    finish()
    await until(() => h.store.tasks.get(child.taskId)?.state === "completed")
    const completed = h.store.tasks.get(child.taskId)!
    expect(completed.result).toContain("finished naturally")
    release()
    expect(await stopping).toMatchObject({ ok: true, result: { cancelledChildren: 0 } })
    expect(h.store.tasks.get(child.taskId)).toEqual(completed)
  } finally { finish(); release(); spy.mockRestore() }
})

test("stop does not count an already stopping child but counts a newly cancelled child", async () => {
  const h = await start({ steps: [hang, hang] })
  const root = await openSession(h)
  const create = kernel.createSessionActor
  let target: SessionId | undefined
  let intercepted = false
  const spy = spyOn(kernel, "createSessionActor").mockImplementation((options) => {
    const actor = create(options)
    const handle = actor.handle
    actor.handle = async (...args) => {
      if (args[0].type === "turn.cancel" && options.sessionId === target) {
        intercepted = true
        return { ok: true, result: { alreadyStopping: true } }
      }
      return handle(...args)
    }
    return actor
  })
  try {
    const first = await background(h, root)
    target = first.taskId
    const second = await background(h, root)
    await until(() => h.requests.length === 2)
    expect(h.store.turns.list(first.taskId).at(-1)?.status).toBe("running")
    expect(h.store.turns.list(second.taskId).at(-1)?.status).toBe("running")
    expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 1 } })
    expect(intercepted).toBe(true)
    await until(() => h.store.tasks.get(second.taskId)?.state === "cancelled")
    expect(h.store.tasks.get(first.taskId)?.state).toBe("running")
  } finally { spy.mockRestore() }
})

test("stop cancels a resumed generation while its previous engine is shutting down", async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const h = await start({ cancelGraceMs: 60_000, steps: [async (request) => {
    await new Promise<void>((resolve) => request.signal.addEventListener("abort", () => resolve(), { once: true }))
    await gate
    return stop("old")
  }, hang] })
  try {
    const root = await openSession(h)
    const child = await background(h, root)
    await until(() => h.requests.length === 1)
    expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 1 } })
    const resumed = await h.client.send({ type: "task.run", sessionId: root, input: { description: "Resume", prompt: "Wait", task_id: child.taskId, background: true } })
    expect(resumed.ok).toBe(true)
    expect(h.store.tasks.get(child.taskId)).toMatchObject({ generation: 2, state: "queued" })
    expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 1 } })
    expect(h.store.tasks.get(child.taskId)).toMatchObject({ generation: 2, state: "cancelled" })
    release()
    await h.client.send({ type: "session.control", sessionId: child.taskId, action: "resume" })
    const queue = await h.client.send({ type: "queue.list", sessionId: child.taskId })
    expect(queue).toMatchObject({ ok: true, result: { entries: [] } })
    expect(h.requests).toHaveLength(1)
  } finally { release() }
})

test("stop retries a rejected queue removal before the child resumes", async () => {
  const h = await start({ steps: [stop("first"), hang] })
  const root = await openSession(h)
  const create = kernel.createSessionActor
  let target: SessionId | undefined
  let reject = true
  let removals = 0
  const spy = spyOn(kernel, "createSessionActor").mockImplementation((options) => {
    const actor = create(options)
    const handle = actor.handle
    actor.handle = async (...args) => {
      if (args[0].type === "queue.remove" && options.sessionId === target) {
        removals++
        if (reject) { reject = false; return { ok: false, code: "invalid_command", message: "example removal failure" } }
      }
      return handle(...args)
    }
    return actor
  })
  try {
    const child = await background(h, root)
    target = child.taskId
    await until(() => h.store.tasks.get(child.taskId)?.state === "completed")
    await h.client.send({ type: "session.control", sessionId: child.taskId, action: "pause" })
    expect((await h.client.send({ type: "task.run", sessionId: root, input: { description: "Resume", prompt: "Wait", task_id: child.taskId, background: true } })).ok).toBe(true)
    expect(await control(h, root)).toMatchObject({ ok: false, error: { message: "Error: example removal failure" } })
    expect(h.store.tasks.get(child.taskId)?.state).toBe("cancelled")
    expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 0 } })
    expect(removals).toBe(2)
    await h.client.send({ type: "session.control", sessionId: child.taskId, action: "resume" })
    expect(await h.client.send({ type: "queue.list", sessionId: child.taskId })).toMatchObject({ ok: true, result: { entries: [] } })
    expect(h.requests).toHaveLength(1)
  } finally { spy.mockRestore() }
})

test("stop on a branch reaches a running descendant behind a completed child", async () => {
  let finish!: () => void
  const gate = new Promise<void>((resolve) => { finish = resolve })
  const h = await start({ steps: [hang, async () => { await gate; return stop("finished") }, hang, hang] })
  try {
    const root = await openSession(h)
    expect((await h.client.send({ type: "settings.set", patch: { subagentDepth: 3, subagentOwnerWake: false } })).ok).toBe(true)
    const branch = await background(h, root)
    await until(() => h.requests.length === 1)
    const parent = await background(h, branch.taskId)
    await until(() => h.requests.length === 2)
    const leaf = await background(h, parent.taskId)
    const sibling = await background(h, root)
    await until(() => h.requests.length === 4)
    finish()
    await until(() => h.store.tasks.get(parent.taskId)?.state === "completed")
    expect(h.store.tasks.get(leaf.taskId)?.state).toBe("running")
    expect(await control(h, branch.taskId)).toMatchObject({ ok: true, result: { cancelledTurn: true, cancelledChildren: 1 } })
    await until(() => h.store.tasks.get(leaf.taskId)?.state === "cancelled")
    expect(h.store.tasks.get(sibling.taskId)?.state).toBe("running")
    expect(h.store.tasks.get(parent.taskId)?.state).toBe("completed")
  } finally { finish() }
})

test("a late rejected queue removal is reported and remains retryable", async () => {
  const h = await start({ steps: [stop("first"), hang] })
  const root = await openSession(h)
  const create = kernel.createSessionActor
  let target: SessionId | undefined
  let release!: () => void
  let blocked!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const waiting = new Promise<void>((resolve) => { blocked = resolve })
  let hold = false
  let removals = 0
  const spy = spyOn(kernel, "createSessionActor").mockImplementation((options) => {
    const actor = create(options)
    const handle = actor.handle
    actor.handle = async (...args) => {
      if (options.sessionId === target && args[0].type === "queue.remove") {
        removals++
        if (removals === 1) return { ok: false, code: "invalid_command", message: "example late removal failure" }
      }
      const result = await handle(...args)
      if (options.sessionId === target && args[0].type === "user.submit" && hold) { blocked(); await gate }
      return result
    }
    return actor
  })
  const client = createClient({ socketPath: h.daemon.socketPath, name: "other-test" })
  await client.connect()
  try {
    const child = await background(h, root)
    target = child.taskId
    await until(() => h.store.tasks.get(child.taskId)?.state === "completed")
    await h.client.send({ type: "session.control", sessionId: child.taskId, action: "pause" })
    hold = true
    const submitted = client.send({ type: "task.run", sessionId: root, input: { description: "Resume", prompt: "Wait", task_id: child.taskId, background: true } })
    await waiting
    expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 1 } })
    release()
    expect(await submitted).toMatchObject({ ok: false, error: { message: expect.stringContaining("example late removal failure") } })
    expect(h.store.tasks.get(child.taskId)?.state).toBe("cancelled")
    expect(await control(h, root)).toMatchObject({ ok: true, result: { cancelledChildren: 0 } })
    expect(removals).toBe(2)
    await h.client.send({ type: "session.control", sessionId: child.taskId, action: "resume" })
    expect(await h.client.send({ type: "queue.list", sessionId: child.taskId })).toMatchObject({ ok: true, result: { entries: [] } })
    expect(h.requests).toHaveLength(1)
  } finally { release(); client.close(); spy.mockRestore() }
})

test("branch discovery reads a shared missing ancestor once for 10,000 active tasks", async () => {
  const { activeDescendants } = await import("../src/agent-tree")
  const branch = "branch" as SessionId
  const missing = "finished" as SessionId
  const root = "root" as SessionId
  const rows = Array.from({ length: 10_000 }, (_, i) => ({ taskId: `task-${i}` as SessionId, parentId: missing, rootId: root }) as TaskRecord)
  let snapshots = 0
  let reads = 0
  const found = activeDescendants(branch, () => { snapshots++; return rows }, (id) => {
    reads++
    return id === missing ? { taskId: missing, parentId: branch, rootId: root } as TaskRecord : undefined
  })
  expect(found).toHaveLength(10_000)
  expect(snapshots).toBe(1)
  expect(reads).toBe(1)
})
