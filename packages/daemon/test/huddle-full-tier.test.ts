import { expect, spyOn, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createClient } from "@mendcode/client"
import { createFauxEngine } from "@mendcode/engine-faux"
import { createNativeEngine, type ModelMessage, type ModelRequest } from "@mendcode/engine-native"
import type { TurnInput } from "@mendcode/kernel"
import { createIdFactory, HuddleId, type SessionId } from "@mendcode/protocol"
import { featureState } from "../../protocol/src/tier-data"
import { openStore } from "../../store/src"
import { startDaemon } from "../src"
import { createHuddleHost } from "../src/huddle-host"
import { continuationTurnOptions, remoteTurnOptions } from "../src/remote-policy"
import { defineTool } from "@mendcode/tools"
import { z } from "zod"

const ids = createIdFactory()
const disabled = "Huddle is part of the full tier. Enable it with /tier huddle on."
const tiers = [undefined, "minimalist", "balanced", "full"] as const

test("disabled commands refuse before opening rooms; live tier and overrides govern all five commands", async () => {
  const dir = mkdtempSync(join(tmpdir(), "huddle-tier-"))
  let port: Parameters<typeof createNativeEngine>[0]["huddle"]
  const daemon = await startDaemon({ dir, socketPath: join(dir, "daemon.sock"), engine: ({ clock, huddle }) => {
    port = huddle
    return createFauxEngine({ clock })
  } })
  const events: string[] = []
  const client = createClient({ socketPath: daemon.socketPath, name: "user", onGlobal: (event) => events.push(event.type) })
  const sessionId = ids("session"), member = ids("session")
  const load = spyOn(daemon.store, "openHuddleStore")
  try {
    await client.connect()
    daemon.store.settings.set({ tier: "balanced" })
    for (const id of [sessionId, member]) daemon.store.createSession({ id, directory: dir, title: "session" })
    await client.subscribe(sessionId)
    const denied = { ok: false, error: { code: "forbidden", message: disabled } }
    expect(await client.send({ type: "huddle.create", sessionId, members: [] })).toMatchObject(denied)
    expect(load).not.toHaveBeenCalled()
    daemon.store.settings.set({ tier: "full" })
    const created = await client.send({ type: "huddle.create", sessionId, members: [] })
    if (!created.ok) throw new Error(created.error.message)
    const room = HuddleId.parse(created.result?.room)
    let posts = 0
    for (const tier of tiers) for (const override of [undefined, true, false]) {
      const on = override ?? tier === "full"
      daemon.store.settings.set({ tier: tier ?? null, features: override === undefined ? null : { huddle: override } })
      expect(featureState(daemon.store.settings.get(), "huddle").on).toBe(on)
      expect(Boolean(await port?.(sessionId))).toBe(on)
      const expected = on ? { ok: true } : denied
      expect(await client.send({ type: "huddle.create", sessionId, members: [] })).toMatchObject(expected)
      expect(await client.send({ type: "huddle.add", sessionId, room, member })).toMatchObject(expected)
      expect(await client.send({ type: "huddle.list", sessionId })).toMatchObject(expected)
      expect(await client.send({ type: "huddle.post", sessionId, room, post: { detail: "note", kind: "note", mentions: [] } })).toMatchObject(expected)
      expect(await client.send({ type: "huddle.read", sessionId, room })).toMatchObject(expected)
      if (on) posts++
      expect(events.filter((type) => type === "huddle.message")).toHaveLength(posts)
    }
    daemon.store.settings.set({ features: { huddle: true } })
    const read = await client.send({ type: "huddle.read", sessionId, room })
    expect(read.ok && read.result?.messages).toHaveLength(posts)
  } finally { load.mockRestore(); client.close(); await daemon.stop(); rmSync(dir, { recursive: true, force: true }) }
})

function fixture(beforeModel?: () => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "huddle-tools-"))
  const a = ids("session"), b = ids("session"), other = ids("session")
  let store = openStore({ dir }), host = createHuddleHost(store)
  for (const id of [a, b, other]) store.createSession({ id, directory: dir, title: "session" })
  const requests: ModelRequest[] = [], writes: string[] = [], loads: SessionId[] = []
  const actions: { name: string; args: unknown; before?: () => void }[] = []
  const limits = new Map<SessionId, string[]>(), forks = new Map<SessionId, SessionId>()
  const policy: { tier?: typeof tiers[number]; features?: { huddle: boolean }; tools: { huddle: boolean } } = { tier: "full", tools: { huddle: true } }
  function start() {
    return createNativeEngine({
      ...(beforeModel ? { beforeModel } : {}),
      permissionPolicy: () => policy,
      runLimits: (id) => ({ excludeTools: limits.get(id) ?? [] }),
      tasks: { isChild: (id) => forks.has(id), forkOf: (id) => forks.get(id), async run() { throw new Error("unexpected task") }, async status() { return "" } },
      provider: { id: "fake", model: "fake", async *stream(request) {
        requests.push({ ...request, messages: structuredClone(request.messages) })
        const action = actions.shift()
        if (action) {
          action.before?.()
          yield { type: "tool_call", call: { name: action.name, args: action.args, callId: ids("item") } }
          yield { type: "finish", reason: "tool_calls" }
        } else {
          yield { type: "text", delta: "ok" }
          yield { type: "finish", reason: "stop" }
        }
      } },
      history: {
        load: async (id) => store.engineMessages.load(id, "native") as ModelMessage[],
        save: async (id, messages) => store.engineMessages.save(id, "native", messages),
        replace: async (id, messages) => store.engineMessages.replace(id, "native", messages),
      },
      cwdFor: (id) => store.sessionDirectoryHuddle(id)!.directory,
      huddle: (id) => {
        if (!store.huddleMember(id) && !store.huddleToolSeen?.(id)) return undefined
        loads.push(id)
        return Promise.resolve(host.engine(id))
      },
      tools: [defineTool({ name: "write", permission: "write", description: "write", args: z.object({ path: z.string() }), async execute(args) {
        writes.push(args.path)
        return { output: "saved", title: "write", isError: false, truncated: false }
      } })], system: () => "system", compactionPrompt: "summarize",
    })
  }
  let engine = start()
  return {
    a, b, other, dir, requests, writes, loads, actions, policy, limits, forks,
    get host() { return host },
    create() {
      const created = host.create(a, [b])
      if (!created.ok) throw new Error(created.message)
      return created.room
    },
    restart() { store.close(); store = openStore({ dir }); host = createHuddleHost(store); engine = start() },
    async run(sessionId = b, turnOptions?: TurnInput["turnOptions"], approve = false) {
      const outcome = await engine.runTurn({ sessionId, turnId: ids("turn"), text: "go", attachments: [], signal: new AbortController().signal,
        newItemId: () => ids("item"), emit() {}, ask: async () => approve ? { kind: "approve", scope: "once" } : { kind: "deny" },permissionMode: () => "full", setPermissionMode() {}, turnOptions })
      expect(outcome.status).toBe("ok")
      return requests.at(-1)!.tools
    },
    close() { store.close(); rmSync(dir, { recursive: true, force: true }) },
  }
}

test("a member's actual request honors every tier and override even with tools.huddle enabled", async () => {
  const f = fixture()
  try {
    f.create()
    for (const tier of tiers) for (const override of [undefined, true, false]) {
      f.policy.tier = tier
      if (override === undefined) delete f.policy.features
      else f.policy.features = { huddle: override }
      expect((await f.run()).some((tool) => tool.name === "huddle")).toBe(override ?? tier === "full")
    }
  } finally { f.close() }
})

test("leaving keeps the entire catalog across restart, not access or reservations", async () => {
  const f = fixture()
  try {
    const before = await f.run()
    expect(await f.run(f.other)).toEqual(before)
    const first = f.create(), last = f.create(), view = f.host.forSession(f.b)
    const joined = await f.run()
    expect(joined.filter((tool) => tool.name !== "huddle")).toEqual(before)
    expect(joined.filter((tool) => tool.name === "huddle")).toHaveLength(1)
    expect(view.leave(first).ok).toBe(true)
    expect(f.host.member(f.b)).toBe(true)
    expect(await f.run()).toEqual(joined)
    expect(view.reserve(last, { kind: "path", key: "file" }).ok).toBe(true)
    const db = new Database(join(f.dir, "mendd.db"))
    try {
      db.run("CREATE TRIGGER fail_leave BEFORE UPDATE OF huddle_member ON sessions BEGIN SELECT RAISE(ABORT, 'rollback'); END")
      expect(() => view.leave(last)).toThrow("rollback")
      expect(f.host.member(f.b)).toBe(true)
      expect(f.host.forSession(f.a).checkWrite(f.dir, ["file"])).toContain("Reserved")
      db.run("DROP TRIGGER fail_leave")
    } finally { db.close() }
    expect(view.leave(last).ok).toBe(true)
    expect(view.leave(last).ok).toBe(false)
    expect(f.host.member(f.b)).toBe(false)
    expect(f.host.forSession(f.a).checkWrite(f.dir, ["file"])).toBeUndefined()
    expect(await f.run()).toEqual(joined)
    f.restart()
    expect(await f.run(f.other)).toEqual(before)
    f.actions.push({ name: "huddle", args: { action: "post", room: last, detail: "late" } })
    expect(await f.run()).toEqual(joined)
    expect(f.requests.at(-1)!.messages.at(-1)).toMatchObject({ isError: true, output: "This session is no longer in a Huddle room." })
    expect(f.host.members(last)).toEqual([f.a])
    expect(f.host.add(f.a, last, f.b).ok).toBe(true)
    expect(f.host.add(f.a, last, f.b).ok).toBe(true)
    expect(await f.run()).toEqual(joined)
  } finally { f.close() }
})

test("disabled checks leave corrections pending; remote and inherited exclusions keep them local", async () => {
  const f = fixture()
  try {
    const room = f.create(), sender = f.host.forSession(f.a)
    expect(sender.reserve(room, { kind: "path", key: "file" }).ok).toBe(true)
    expect(sender.post(room, { kind: "correction", detail: "local-only" }).ok).toBe(true)
    f.policy.features = { huddle: false }
    const write = { name: "write", args: { path: "file" } }
    f.actions.push(write)
    await f.run()
    expect(f.writes).toEqual(["file"])
    f.policy.features.huddle = true
    for (const options of [remoteTurnOptions(), continuationTurnOptions(undefined, true)]) expect((await f.run(f.b, options)).some((t) => t.name === "huddle")).toBe(false)
    f.forks.set(f.b, f.a)
    f.limits.set(f.b, ["huddle"])
    expect((await f.run()).some((t) => t.name === "huddle")).toBe(false)
    expect(f.loads).toEqual([])
    expect(JSON.stringify(f.requests)).not.toContain("local-only")
    f.forks.clear(); f.limits.clear()
    f.actions.push(write)
    await f.run()
    expect(JSON.stringify(f.requests)).toContain("local-only")
    expect(f.writes).toEqual(["file"])
    expect(JSON.stringify(f.requests.at(-1))).toContain("Reserved by")
  } finally { f.close() }
})

test("switching Huddle off in beforeModel removes it from the provider request", async () => {
  const f = fixture(async () => { f.policy.features = { huddle: false } })
  try {
    f.create()
    await f.run()
    expect(f.requests[0]!.tools.some((t) => t.name === "huddle")).toBe(false)
  } finally { f.close() }
})

test("switching off between steps rejects a captured tool and drops the next spec", async () => {
  const f = fixture()
  try {
    const room = f.create()
    f.actions.push({ name: "huddle", args: { action: "leave", room }, before: () => { f.policy.features = { huddle: false } } })
    const after = await f.run()
    expect(f.requests[0]!.tools.some((t) => t.name === "huddle")).toBe(true)
    expect(after.some((t) => t.name === "huddle")).toBe(false)
    expect(f.host.member(f.b)).toBe(true)
    expect(JSON.stringify(f.requests.at(-1)!.messages)).toContain(disabled)
  } finally { f.close() }
})

test("approving a plan keeps the Huddle tool for the implementation", async () => {
  const f = fixture()
  try {
    f.create()
    f.actions.push({ name: "plan_review", args: { markdown: "# Plan\n\n1. Change it" } })
    const tools = await f.run(f.b, undefined, true)
    expect(f.requests).toHaveLength(2)
    expect(tools.some((tool) => tool.name === "huddle")).toBe(true)
  } finally { f.close() }
})
