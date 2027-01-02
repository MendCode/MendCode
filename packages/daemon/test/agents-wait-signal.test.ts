import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import path from "node:path"
import { createIdFactory, type SessionEvent, type SessionId } from "@mendcode/protocol"
import { openStore } from "@mendcode/store"
import { createChildTasks } from "../src/child-tasks"

const setup = () => {
  const dir = mkdtempSync(path.join(process.cwd(), ".child-signal-"))
  const store = openStore({ dir })
  const ids = createIdFactory()
  const parent = ids("session") as SessionId
  store.createSession({ id: parent, directory: dir, title: "Parent" })
  return { dir, store, ids, parent, close: () => { store.close(); rmSync(dir, { recursive: true, force: true }) } }
}

test("waiters do not poll and text deltas never look up tasks", async () => {
  const h = setup()
  try {
    const tasks = createChildTasks({ store: h.store, now: Date.now, id: () => h.ids("session") as SessionId, queueId: () => h.ids("queue"), changed() {}, wake() {}, background() {}, agent: () => true, model: () => undefined, permission: () => "full", bare() {}, async submit() {}, async cancel() {} })
    let reads = 0
    const get = h.store.tasks.get, list = h.store.tasks.list, unsettled = h.store.tasks.unsettled
    h.store.tasks.get = (...args) => { reads++; return get(...args) }
    let scans = 0
    h.store.tasks.list = (...args) => { reads++; scans++; return list(...args) }
    h.store.tasks.unsettled = (...args) => { reads++; scans++; return unsettled(...args) }
    const foreground = tasks.port.run(h.parent, { description: "Work", prompt: "go" }, new AbortController().signal)
    await Bun.sleep(0)
    expect(scans).toBe(0)
    const child = list(h.parent)[0]!
    const waiting = tasks.port.status(h.parent, { task_id: child.taskId, action: "wait", timeout_ms: 1000 }, new AbortController().signal)
    const before = reads
    tasks.observe({ type: "turn.started", sessionId: child.taskId } as SessionEvent)
    tasks.observe({ type: "server.request", sessionId: child.taskId } as SessionEvent)
    tasks.observe({ type: "server.request.resolved", sessionId: child.taskId } as SessionEvent)
    for (const sessionId of [child.taskId, h.parent, h.ids("session")]) tasks.observe({ type: "item.delta", sessionId } as SessionEvent)
    await Bun.sleep(100)
    expect(reads).toBe(before)
    tasks.observe({ type: "turn.completed", sessionId: child.taskId } as SessionEvent)
    expect((await foreground).state).toBe("completed")
    expect(await waiting).toContain("wait_timed_out: false")
  } finally { h.close() }
})

test("recovery interrupts active children, replay shares a place, and resume counts once", async () => {
  const h = setup()
  try {
    h.store.settings.set({ ...h.store.settings.get(), subagentMaxChildren: 1 })
    const options: Parameters<typeof createChildTasks>[0] = { store: h.store, now: Date.now, id: () => h.ids("session") as SessionId, queueId: () => h.ids("queue"), changed() {}, wake() {}, background() {}, agent: () => true, model: () => undefined, permission: () => "full", bare() {}, async submit() {}, async cancel() {} }
    const first = createChildTasks(options)
    const input = { description: "Work", prompt: "go", background: true, clientRequestId: "request" }
    const child = await first.port.run(h.parent, input, new AbortController().signal)
    expect((await first.port.run(h.parent, input, new AbortController().signal)).taskId).toBe(child.taskId)
    expect(h.store.tasks.list(h.parent)).toHaveLength(1)
    await expect(first.port.run(h.parent, { ...input, prompt: "different" }, new AbortController().signal)).rejects.toThrow("Conflicting clientRequestId")
    const recovered = createChildTasks(options)
    expect(await recovered.port.status(h.parent, { task_id: child.taskId, action: "wait" }, new AbortController().signal)).toContain("Daemon restarted; resume with task_id.")
    const resumed = await recovered.port.run(h.parent, { description: "Resume", prompt: "go", background: true, task_id: child.taskId }, new AbortController().signal)
    expect(resumed.generation).toBe(2)
    await expect(recovered.port.run(h.parent, { description: "Other", prompt: "go", background: true }, new AbortController().signal)).rejects.toThrow("direct-child limit")
    await expect(recovered.port.run(h.parent, input, new AbortController().signal)).rejects.toThrow("no longer replayable")
    recovered.observe({ type: "turn.completed", sessionId: child.taskId } as SessionEvent)
    expect((await recovered.port.run(h.parent, { description: "Other", prompt: "go", background: true }, new AbortController().signal)).state).toBe("queued")
  } finally { h.close() }
})

test("tree reservations cover different parents but not another root", async () => {
  const h = setup()
  try {
    h.store.settings.set({ ...h.store.settings.get(), subagentDepth: 2, subagentMaxChildren: 4, subagentMaxDescendants: 1 })
    const parent2 = h.ids("session") as SessionId, other = h.ids("session") as SessionId
    for (const id of [parent2, other]) h.store.createSession({ id, directory: h.dir, title: "Parent" })
    h.store.meta.set(`orchestration.lineage:${parent2}`, JSON.stringify({ rootId: h.parent, depth: 1 }))
    let release!: () => void, made = 0
    const barrier = new Promise<void>((resolve) => { release = resolve })
    const tasks = createChildTasks({ store: h.store, now: Date.now, id: () => h.ids("session") as SessionId, queueId: () => h.ids("queue"), changed() {}, wake() {}, background() {}, agent: () => true, model: () => undefined, permission: () => "full", bare() {}, async submit() {}, async cancel() {}, isolation: { refused: () => undefined, worktrees: { async create(directory: string) { made++; await barrier; return { directory, worktree: { path: directory, base: "base" } } } } as never } })
    const run = (parent: SessionId) => tasks.port.run(parent, { description: "Work", prompt: "go", background: true, isolation: "worktree" }, new AbortController().signal)
    const first = run(h.parent)
    await expect(run(parent2)).rejects.toThrow("descendant limit")
    const independent = run(other)
    expect(made).toBe(2)
    release()
    expect((await first).rootId).toBe(h.parent)
    expect((await independent).rootId).toBe(other)
  } finally { h.close() }
})

test("answers, usage and edits survive changes and a new generation occupies a place", async () => {
  const h = setup()
  try {
    h.store.settings.set({ ...h.store.settings.get(), subagentMaxChildren: 1 })
    const tasks = createChildTasks({ store: h.store, now: Date.now, id: () => h.ids("session") as SessionId, queueId: () => h.ids("queue"), changed() {}, wake() {}, background() {}, agent: () => true, model: () => undefined, permission: () => "full", bare() {}, async submit() {}, async cancel() {} })
    const child = await tasks.port.run(h.parent, { description: "Work", prompt: "go", background: true }, new AbortController().signal)
    const event = (value: object) => tasks.observe({ ...value, sessionId: child.taskId } as SessionEvent)
    event({ type: "turn.started" })
    event({ type: "server.request" })
    event({ type: "server.request.resolved" })
    event({ type: "item.started", kind: "agent_message", itemId: "answer" })
    event({ type: "item.completed", itemId: "answer", status: "ok", text: "result" })
    event({ type: "item.started", kind: "tool_call", itemId: "tool", meta: { tool: "write" } })
    event({ type: "item.completed", itemId: "tool", status: "ok", toolInput: JSON.stringify({ path: "/srv/app/file" }) })
    event({ type: "usage.recorded", input: 10, output: 4, cacheRead: 2, cacheWrite: 3, costMicros: 7 })
    event({ type: "turn.completed" })
    expect(h.store.tasks.get(child.taskId)).toMatchObject({ result: "result", stats: { input: 15, output: 4, calls: 1, costMicros: 7, files: ["/srv/app/file"] } })
    event({ type: "turn.started" })
    expect(h.store.tasks.get(child.taskId)).toMatchObject({ state: "running", generation: 2, result: "" })
    await expect(tasks.port.run(h.parent, { description: "Other", prompt: "go", background: true }, new AbortController().signal)).rejects.toThrow("direct-child limit")
    event({ type: "turn.completed" })
    expect((await tasks.port.run(h.parent, { description: "Other", prompt: "go", background: true }, new AbortController().signal)).state).toBe("queued")
  } finally { h.close() }
})

test("isolated settlement holds capacity and preserves the latest answer and footer", async () => {
  const h = setup()
  try {
    h.store.settings.set({ ...h.store.settings.get(), subagentMaxChildren: 1 })
    let release!: () => void, settles = 0
    const barrier = new Promise<void>((resolve) => { release = resolve })
    const tasks = createChildTasks({ store: h.store, now: Date.now, id: () => h.ids("session") as SessionId, queueId: () => h.ids("queue"), changed() {}, wake() {}, background() {}, agent: () => true, model: () => undefined, permission: () => "full", bare() {}, async submit() {}, async cancel() {}, isolation: { refused: () => undefined, worktrees: { async create(directory: string) { return { directory, worktree: { path: directory, base: "base" } } }, async settle() { settles++; await barrier; return { path: "/srv/app", base: "base", branch: "example" } } } as never } })
    const run = () => tasks.port.run(h.parent, { description: "Work", prompt: "go", background: true, isolation: "worktree" }, new AbortController().signal)
    const child = await run()
    const event = (value: object) => tasks.observe({ ...value, sessionId: child.taskId } as SessionEvent)
    event({ type: "item.started", kind: "agent_message", itemId: "answer" })
    event({ type: "item.completed", itemId: "answer", status: "ok", text: "latest" })
    event({ type: "item.started", kind: "tool_call", itemId: "tool", meta: { tool: "write" } })
    event({ type: "usage.recorded", input: 10, output: 4, cacheRead: 2, cacheWrite: 3, costMicros: 7 })
    const waiting = tasks.port.status(h.parent, { task_id: child.taskId, action: "wait", timeout_ms: 1000 }, new AbortController().signal)
    event({ type: "turn.completed" })
    event({ type: "turn.completed" })
    await expect(run()).rejects.toThrow("direct-child limit")
    expect(settles).toBe(1)
    release()
    expect(await waiting).toContain("latest\n\n[worktree] /srv/app")
    await tasks.port.run(h.parent, { description: "Resume", prompt: "go", background: true, task_id: child.taskId }, new AbortController().signal)
    event({ type: "item.started", kind: "tool_call", itemId: "tool2", meta: { tool: "write" } })
    event({ type: "usage.recorded", input: 5, output: 2, cacheRead: 1, cacheWrite: 0, costMicros: 3 })
    const resumed = tasks.port.status(h.parent, { task_id: child.taskId, action: "wait", timeout_ms: 1000 }, new AbortController().signal)
    event({ type: "turn.completed" })
    await resumed
    expect(h.store.tasks.get(child.taskId)?.stats).toMatchObject({ input: 21, output: 6, calls: 2, costMicros: 10 })
    expect((await run()).state).toBe("queued")
  } finally { h.close() }
})

test("worktree creation reserves the last place and a failure releases it", async () => {
  const h = setup()
  try {
    h.store.settings.set({ ...h.store.settings.get(), subagentMaxChildren: 1 })
    let release!: () => void, made = 0
    const barrier = new Promise<void>((resolve) => { release = resolve })
    const tasks = createChildTasks({ store: h.store, now: Date.now, id: () => h.ids("session") as SessionId, queueId: () => h.ids("queue"), changed() {}, wake() {}, background() {}, agent: () => true, model: () => undefined, permission: () => "full", bare() {}, async submit() {}, async cancel() {}, isolation: { refused: () => undefined, worktrees: { async create() { made++; await barrier; throw new Error("create failed") } } as never } })
    const run = (clientRequestId = "creation-failure") => tasks.port.run(h.parent, { description: "Work", prompt: "go", background: true, isolation: "worktree", clientRequestId }, new AbortController().signal)
    const first = run()
    await expect(run()).rejects.toThrow("Task request is still being created")
    // Another request finds the only place taken while the worktree is still being made.
    await expect(run("another-request")).rejects.toThrow("direct-child limit")
    expect(made).toBe(1)
    release()
    await expect(first).rejects.toThrow("create failed")
    expect(h.store.meta.get(`orchestration.spawns:${h.parent}`)).toBe("1 0")
    await expect(run()).rejects.toThrow("create failed")
    expect(h.store.meta.get(`orchestration.spawns:${h.parent}`)).toBe("2 0")
    expect(made).toBe(2)
  } finally { h.close() }
})

test("completion before submit returns and submit failure release their places", async () => {
  const h = setup()
  try {
    h.store.settings.set({ ...h.store.settings.get(), subagentMaxChildren: 1 })
    let fail = false
    let tasks: ReturnType<typeof createChildTasks>
    tasks = createChildTasks({ store: h.store, now: Date.now, id: () => h.ids("session") as SessionId, queueId: () => h.ids("queue"), changed() {}, wake() {}, background() {}, agent: () => true, model: () => undefined, permission: () => "full", bare() {}, async submit(id) { if (fail) throw new Error("submit failed"); tasks.observe({ type: "turn.completed", sessionId: id } as SessionEvent) }, async cancel() {} })
    const run = () => tasks.port.run(h.parent, { description: "Work", prompt: "go" }, new AbortController().signal)
    expect((await run()).state).toBe("completed")
    fail = true
    await expect(run()).rejects.toThrow("submit failed")
    expect(h.store.tasks.list(h.parent).at(-1)).toMatchObject({ state: "failed", result: "Error: submit failed" })
    fail = false
    expect((await run()).state).toBe("completed")
  } finally { h.close() }
})

test("each terminal event wakes a waiter and an aborted status does not cancel the child", async () => {
  const h = setup()
  try {
    let cancelled = 0
    const tasks = createChildTasks({ store: h.store, now: Date.now, id: () => h.ids("session") as SessionId, queueId: () => h.ids("queue"), changed() {}, wake() {}, background() {}, agent: () => true, model: () => undefined, permission: () => "full", bare() {}, async submit() {}, async cancel() { cancelled++ } })
    for (const state of ["completed", "failed", "cancelled", "interrupted"] as const) {
      const child = await tasks.port.run(h.parent, { description: state, prompt: "go", background: true }, new AbortController().signal)
      const controller = new AbortController()
      const aborted = tasks.port.status(h.parent, { task_id: child.taskId, action: "wait", timeout_ms: 1000 }, controller.signal)
      const waiting = tasks.port.status(h.parent, { task_id: child.taskId, action: "wait", timeout_ms: 1000 }, new AbortController().signal)
      controller.abort()
      expect(await aborted).toContain("wait_timed_out: true")
      tasks.observe({ type: `turn.${state}`, sessionId: child.taskId, error: { message: "failed" } } as SessionEvent)
      expect(await waiting).toContain(`state: ${state}`)
      expect(cancelled).toBe(0)
    }
    const child = await tasks.port.run(h.parent, { description: "Timeout", prompt: "go", background: true }, new AbortController().signal)
    tasks.observe({ type: "item.started", sessionId: child.taskId, kind: "agent_message", itemId: "answer" } as SessionEvent)
    tasks.observe({ type: "item.completed", sessionId: child.taskId, itemId: "answer", status: "ok", text: "latest" } as SessionEvent)
    expect(await tasks.port.status(h.parent, { task_id: child.taskId, action: "wait", timeout_ms: 1 }, new AbortController().signal)).toContain("wait_timed_out: true")
    expect(await tasks.port.status(h.parent, { task_id: child.taskId, action: "wait" }, AbortSignal.abort())).toContain("latest")
    const later = tasks.port.status(h.parent, { task_id: child.taskId, action: "wait", timeout_ms: 1000 }, new AbortController().signal)
    tasks.observe({ type: "turn.completed", sessionId: child.taskId } as SessionEvent)
    expect(await later).toContain("wait_timed_out: false")
    const other = h.ids("session") as SessionId
    const signal = AbortSignal.abort()
    await expect(tasks.port.status(other, { task_id: child.taskId, action: "wait" }, signal)).rejects.toThrow("unknown child task")
  } finally { h.close() }
})

test("completion while installing an abort listener wakes the waiter", async () => {
  const h = setup()
  try {
    const tasks = createChildTasks({ store: h.store, now: Date.now, id: () => h.ids("session") as SessionId, queueId: () => h.ids("queue"), changed() {}, wake() {}, background() {}, agent: () => true, model: () => undefined, permission: () => "full", bare() {}, async submit() {}, async cancel() {} })
    const child = await tasks.port.run(h.parent, { description: "Work", prompt: "go", background: true }, new AbortController().signal)
    const signal = new AbortController().signal
    const add = signal.addEventListener.bind(signal)
    signal.addEventListener = ((...args: Parameters<typeof add>) => { add(...args); tasks.observe({ type: "turn.completed", sessionId: child.taskId } as SessionEvent) }) as typeof signal.addEventListener
    const waiting = tasks.port.status(h.parent, { task_id: child.taskId, action: "wait", timeout_ms: 300_000 }, signal)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("waiter was not notified")), 200) })
      expect(await Promise.race([waiting, deadline])).toContain("state: completed")
    } finally { if (timer) clearTimeout(timer) }
  } finally { h.close() }
})
