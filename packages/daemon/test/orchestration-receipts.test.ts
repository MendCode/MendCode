import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { openStore } from "@mendcode/store"
import { createIdFactory, type SessionId } from "@mendcode/protocol"
import { createChildTasks } from "../src/child-tasks"
import { createOrchestrationReceipts } from "../src/orchestration-receipts"

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
test("lost ACK replays after store restart; changed arguments and scope do not collide", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mend-receipts-")); dirs.push(dir)
  let store = openStore({ dir }), calls = 0
  const input = { project: dir, owner: "owner", operation: "thread_create", requestId: "r1", args: { title: "Child" }, execute: async () => { calls++; return { ok: true as const, output: "sessionId=child state=idle" } } }
  try {
    expect(await createOrchestrationReceipts(store.meta).run(input)).toMatchObject({ ok: true })
    store.close()
    store = openStore({ dir })
    const receipts = createOrchestrationReceipts(store.meta)
    expect(await receipts.run(input)).toEqual({ ok: true, output: "sessionId=child state=idle" })
    expect(calls).toBe(1)
    expect(await receipts.run({ ...input, args: { title: "Different" } })).toMatchObject({ ok: false, message: "Conflicting clientRequestId" })
    expect(await receipts.run({ ...input, owner: "other" })).toMatchObject({ ok: true })
    expect(calls).toBe(2)
  } finally { store.close() }
})
test("a spent budget refuses new receipts until a person writes again, also one an older build counted", async () => {
  const values = new Map<string, string>()
  const meta = { get: (key: string) => values.get(key), set: (key: string, value: string) => { values.set(key, value) } }
  let wrote = 0
  const receipts = createOrchestrationReceipts(meta, () => wrote)
  const call = (n: number) => receipts.run({ project: "/temp", owner: "owner", operation: "thread_message", requestId: `r${n}`, args: {}, execute: async () => ({ ok: true as const, output: "sent" }) })
  await call(0)
  const count = [...values.keys()].find((key) => key.startsWith("orchestration.receipt-count:"))!
  values.set(count, "256")
  expect(await call(1)).toMatchObject({ ok: false, message: expect.stringContaining("Durable receipt limit reached") })
  expect(await call(0)).toMatchObject({ ok: true })
  wrote = 1_800_000_000_000
  expect(await call(1)).toMatchObject({ ok: true })
  expect(values.get(count)).toBe("1 1800000000000")
  values.set(count, "256 1800000000000")
  expect(await call(2)).toMatchObject({ ok: false })
})
test("concurrent pending and restart after uncertain dispatch never repeat an effect", async () => {
  const values = new Map<string, string>()
  const meta = { get: (key: string) => values.get(key), set: (key: string, value: string) => { values.set(key, value) } }
  let resolve!: () => void, calls = 0
  const input = { project: "/temp", owner: "owner", operation: "thread_message", requestId: "r1", args: { text: "hi" }, execute: async () => { calls++; await new Promise<void>((done) => { resolve = done }); throw new Error("lost after send") } }
  const pending = createOrchestrationReceipts(meta).run(input).catch(() => undefined)
  expect(await createOrchestrationReceipts(meta).run(input)).toMatchObject({ ok: false, message: expect.stringContaining("unknown") })
  resolve(); await pending
  expect(await createOrchestrationReceipts(meta).run(input)).toMatchObject({ ok: false })
  expect(calls).toBe(1)
  expect([...values.values()].join(" ")).not.toContain('"hi"')
})
test("an isolated child is counted before its worktree is made: nothing spent meanwhile is lost, and a refused one makes none", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mend-receipts-")); dirs.push(dir)
  const store = openStore({ dir })
  try {
    const ids = createIdFactory()
    const parent = ids("session") as SessionId
    store.createSession({ id: parent, directory: dir, title: "Parent" })
    const count = `orchestration.task-request-count:${parent}`
    let made = 0
    const tasks = createChildTasks({
      store, now: () => 1_000, id: () => ids("session") as SessionId, queueId: () => ids("queue"), changed() {}, wake() {}, background() {},
      isolation: { refused: () => undefined, worktrees: { async create(directory: string) { made++; expect(store.meta.get(count)).toBe("1 0"); await Bun.sleep(1); store.meta.set(count, "7 0"); return { directory, worktree: { path: directory, base: "base" } } } } as never },
      agent: () => true, model: () => undefined, permission: () => "full", bare() {}, async submit() {}, async cancel() {},
    } as Parameters<typeof createChildTasks>[0])
    const run = (id: string) => tasks.port.run(parent, { description: id, prompt: "go", background: true, isolation: "worktree", clientRequestId: id }, new AbortController().signal)
    await run("one")
    expect(store.meta.get(count)).toBe("7 0")
    store.meta.set(count, "256 0")
    await expect(run("two")).rejects.toThrow("Task receipt limit reached")
    store.meta.set(count, "7 0"); store.meta.set(`orchestration.spawns:${parent}`, "256 0")
    await expect(run("three")).rejects.toThrow("accumulated-spawn limit reached")
    expect([made, store.tasks.list(parent).length, store.meta.get(count)]).toEqual([1, 1, "7 0"])
  } finally { store.close() }
})

test("a retry during worktree creation cannot launch a second child", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mend-receipts-")); dirs.push(dir)
  const store = openStore({ dir })
  let release!: () => void
  const barrier = new Promise<void>((resolve) => { release = resolve })
  const running: Promise<unknown>[] = []
  try {
    const ids = createIdFactory(), parent = ids("session") as SessionId
    store.createSession({ id: parent, directory: dir, title: "Parent" })
    let made = 0, submitted = 0
    const tasks = createChildTasks({
      store, now: Date.now, id: () => ids("session"), queueId: () => ids("queue"), changed() {}, wake() {}, background() {},
      agent: () => true, model: () => undefined, permission: () => "full", bare() {}, async submit() { submitted++ }, async cancel() {},
      isolation: { refused: () => undefined, worktrees: { async create(directory: string) { made++; await barrier; return { directory, worktree: { path: directory, base: "base" } } } } as never },
    })
    const input = { description: "Work", prompt: "go", background: true, isolation: "worktree" as const, clientRequestId: "retry" }
    const first = tasks.port.run(parent, input, new AbortController().signal)
    const retry = tasks.port.run(parent, input, new AbortController().signal)
    const conflicting = tasks.port.run(parent, { ...input, prompt: "different" }, new AbortController().signal)
    running.push(first, retry.catch(() => undefined), conflicting.catch(() => undefined))
    release()
    await expect(retry).rejects.toThrow("Task request is still being created")
    await expect(conflicting).rejects.toThrow("Conflicting clientRequestId")
    const child = await first
    expect((await tasks.port.run(parent, input, new AbortController().signal)).taskId).toBe(child.taskId)
    expect([made, submitted, store.tasks.list(parent).length]).toEqual([1, 1, 1])
    expect(store.meta.get(`orchestration.task-request-count:${parent}`)).toBe("1 0")
  } finally { release(); await Promise.all(running); store.close() }
})
