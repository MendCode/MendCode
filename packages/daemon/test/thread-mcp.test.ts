import { afterEach, expect, test } from "bun:test"
import { existsSync, readFileSync, rmSync, statSync } from "node:fs"
import { dirname } from "node:path"
import { createIdFactory, type PermissionMode, type Settings } from "@mendcode/protocol"
import { createVirtualClock, processMcpTurn, type EngineEvent, type TurnInput } from "@mendcode/kernel"
import type { ThreadPort } from "@mendcode/tools"
import { createThreadMcp, threadInstructions, threadMcpEnabled } from "../src/thread-mcp"
import { bridgeAuthorizer } from "../src/thread-mcp-approval"
import { remoteExecutionSettings } from "../src/remote-policy"

const cleanup: Array<() => void> = []
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close() })
const ids = createIdFactory()
function turn(): TurnInput {
  return { sessionId: ids("session"), turnId: ids("turn"), text: "check", attachments: [], signal: new AbortController().signal, emit: () => {}, newItemId: () => ids("item"), ask: async () => ({ kind: "deny" }), permissionMode: () => "ask", setPermissionMode: () => {} }
}
function fixture(engine: "claude" | "codex" | "acp:demo" = "codex") {
  const clock = createVirtualClock()
  let stops = 0
  const service = createThreadMcp({ clock, listen: () => ({ url: "http://127.0.0.1:12345/mcp", stop: () => { stops++ } }) })
  cleanup.push(service.stop)
  const calls: string[] = []
  const port: ThreadPort = {
    granted: () => false,
    list: () => ({ ok: true, output: "project threads" }),
    read: (args) => args.sessionId === "other_project" ? { ok: false, message: "no session in this project" } : { ok: true, output: "[user] marker ‹secret:1›" },
    search: () => ({ ok: true, output: "match" }),
    message: async () => (calls.push("message"), { ok: true, output: "queued" }),
    wait: async () => ({ ok: true, output: "last answer" }),
    interrupt: async () => ({ ok: true, output: "interrupted" }),
    mergeBack: () => ({ ok: false, message: "not exposed" }),
    stats: () => ({ ok: false, message: "not exposed" }),
  }
  let allow = true
  let enabled = true
  let authorize = async () => allow
  const lease = service.open({ engine, turn: turn(), allowed: () => enabled, threads: port, authorize: () => authorize(), create: async () => (calls.push("create"), { ok: true, output: "created" }), delegate: async (args) => (calls.push(`delegate:${args.engine}:${args.background}${args.task_id ? `:${args.task_id}:${args.model}` : ""}`), { ok: true, output: "child queued" }), progress: async (taskId) => (calls.push(`progress:${taskId}`), `progress of ${taskId ?? "the only one"}`) })
  const config = engine === "claude" ? JSON.parse(readFileSync(lease.args[1]!, "utf8")).mcpServers.mendcode_threads : undefined
  const authorization = lease.servers[0]!.headers[0]!.value
  const request = (method: string, params: unknown = {}, patch: { authorization?: string; origin?: string; url?: string; body?: string } = {}) => service.handle(new Request(patch.url ?? "http://127.0.0.1:12345/mcp", {
    method: "POST", headers: { "content-type": "application/json", authorization: patch.authorization ?? authorization, ...(patch.origin ? { origin: patch.origin } : {}) }, body: patch.body ?? JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }))
  const call = async (name: string, args: unknown = {}) => (await (await request("tools/call", { name, arguments: args })).json()) as any
  return { clock, lease, service, request, call, calls, authorization, authorize: (fn: typeof authorize) => { authorize = fn }, allow: (value: boolean) => { allow = value }, enable: (value: boolean) => { enabled = value }, stops: () => stops }
}

test("the instructions name delegate_task and the models of every engine it takes but the harness's own, ten per engine", () => {
  const native = Array.from({ length: 12 }, (_, index) => ({ id: `gpt-${index}`, engine: "native" }))
  const models = [...native, { id: "claude-opus", engine: "claude" }, { id: "codex:gpt-6-sol", engine: "codex" }, { id: "opencode:big", engine: "opencode" }]
  const claude = threadInstructions({ engine: "claude", models })
  expect(claude).toContain("mcp__mendcode_threads__delegate_task")
  expect(claude).toContain(`ToolSearch "select:mcp__mendcode_threads__delegate_task"`)
  expect(claude).toContain("native: gpt-0, gpt-1, gpt-2, gpt-3, gpt-4, gpt-5, gpt-6, gpt-7, gpt-8, gpt-9 (+2 more); codex: codex:gpt-6-sol.")
  expect(claude).not.toContain("claude-opus")
  // OpenCode runs whole sessions; delegate_task does not take it.
  expect(claude).not.toContain("opencode")
  const codex = threadInstructions({ engine: "codex", models })
  expect(codex).toContain("tools.mcp__mendcode_threads__delegate_task (a nested tool of exec)")
  expect(codex).not.toContain("ToolSearch")
  expect(codex).toContain("claude: claude-opus")
  expect(codex).not.toContain("codex:gpt-6-sol")
})

test("full tier and a separate engine opt-in are required, and remote settings cannot enable it", () => {
  const on: Settings = { tier: "full", threadMcp: { claude: true } }
  expect(threadMcpEnabled({}, "claude")).toBe(false)
  expect(threadMcpEnabled(on, "claude")).toBe(true)
  expect(threadMcpEnabled(on, "codex")).toBe(false)
  expect(threadMcpEnabled(on, "claude", true)).toBe(false)
  for (const tier of ["balanced", "minimalist"] as const) expect(threadMcpEnabled({ ...on, tier, features: { thread_mcp: true, mcp: true } }, "claude")).toBe(false)
  for (const features of [{ mcp: false }, { thread_mcp: false }]) expect(threadMcpEnabled({ ...on, features }, "claude")).toBe(false)
  expect(remoteExecutionSettings({ threadMcp: { codex: true } })).toBe(true)
})

test("ACP leases use a session server list, per-agent opt-in and the existing revocation policy", async () => {
  const on: Settings = { tier: "full", threadMcp: { acp: { demo: true } } }
  expect(threadMcpEnabled(on, "acp:demo")).toBe(true)
  expect(threadMcpEnabled(on, "acp:other")).toBe(false)
  expect(threadMcpEnabled(on, "acp:demo", true)).toBe(false)
  for (const tier of ["balanced", "minimalist"] as const) expect(threadMcpEnabled({ ...on, tier }, "acp:demo")).toBe(false)
  for (const features of [{ mcp: false }, { thread_mcp: false }]) expect(threadMcpEnabled({ ...on, features }, "acp:demo")).toBe(false)
  const h = fixture("acp:demo")
  expect(h.lease.args).toEqual([])
  expect(h.lease.servers[0]).toMatchObject({ type: "http", name: "mendcode_threads", url: "http://127.0.0.1:12345/mcp" })
  expect((await h.call("thread_list")).result.isError).toBe(false)
  expect((await h.call("thread_list", { limit: 500, query: "a", state: "idle" })).result.isError).toBe(false)
  h.enable(false)
  expect((await h.request("tools/list")).status).toBe(401)
  const idle = fixture("acp:demo")
  idle.clock.advance(10 * 60_000 + 1)
  expect((await idle.request("tools/list")).status).toBe(401)
  const released = fixture("acp:demo")
  released.lease.release()
  expect((await released.request("tools/list")).status).toBe(403)
})

test("task_progress asks for a sub-agent's progress, is read-only and takes only a task id", async () => {
  const h = fixture("claude")
  const listed = (await (await h.request("tools/list")).json()).result.tools.find((tool: any) => tool.name === "task_progress")
  expect(listed.annotations.readOnlyHint).toBe(true)
  expect(listed.description).toContain("how far along")
  expect((await h.call("task_progress", { task_id: "ses_child" })).result.content[0].text).toBe("progress of ses_child")
  expect((await h.call("task_progress", {})).result.content[0].text).toBe("progress of the only one")
  expect(h.calls).toEqual(["progress:ses_child", "progress:undefined"])
  expect((await h.call("task_progress", { sessionId: "x" })).error.code).toBe(-32602)
  expect(threadInstructions({ engine: "claude", models: [] })).toContain("mcp__mendcode_threads__task_progress")
})

test("stateless MCP discovery and bounded thread verbs reuse ports, with no arbitrary command surface", async () => {
  const h = fixture()
  expect((await (await h.request("initialize", { protocolVersion: "2025-06-18" })).json()).result.protocolVersion).toBe("2025-06-18")
  const result = await (await h.request("tools/list")).json()
  expect(result.result.tools.map((tool: any) => tool.name)).toEqual(["thread_list", "thread_create", "thread_message", "thread_wait", "thread_read", "thread_search", "thread_interrupt", "delegate_task", "task_progress", "orchestrator_capabilities"])
  expect((await h.call("thread_read", { sessionId: "local_thread" })).result.content[0].text).toContain("‹secret:1›")
  expect((await h.call("thread_read", { sessionId: "other_project" })).result.isError).toBe(true)
  for (const [name, args] of [["thread_create", { title: "check" }], ["thread_message", { sessionId: "local_thread", text: "hello" }], ["thread_wait", { sessionId: "local_thread", timeoutSeconds: 1 }], ["thread_search", { sessionId: "local_thread", query: "word" }], ["thread_interrupt", { sessionId: "local_thread" }], ["delegate_task", { description: "review", prompt: "review", engine: "claude", model: "claude-sonnet" }]] as const) expect((await h.call(name, args)).result.isError).toBe(false)
  expect(h.calls).toEqual(["create", "message", "delegate:claude:true"])
  // A child it started goes on with its history, here on another model.
  expect((await h.call("delegate_task", { description: "review", prompt: "go on", task_id: "ses_child", model: "gpt-6-luna" })).result.isError).toBe(false)
  expect(h.calls.at(-1)).toBe("delegate:undefined:true:ses_child:gpt-6-luna")
  expect((await h.call("bash", { command: "pwd" })).error.code).toBe(-32602)
  expect((await h.call(["thread_create"] as any, { title: "invalid name" })).error.code).toBe(-32602)
  expect((await h.call("thread_read", { sessionId: "local_thread", limit: 100 })).error.code).toBe(-32602)
  expect((await h.call("thread_create", { title: "escape", directory: "/other" })).error.code).toBe(-32602)
  h.allow(false)
  expect((await h.call("thread_message", { sessionId: "local_thread", text: "denied" })).result.isError).toBe(true)
  expect(h.calls.filter((call) => call === "message")).toHaveLength(1)
})

test("authentication, origin/host, payload, expiry, live feature switch and revocation fail closed", async () => {
  const h = fixture()
  expect((await h.request("tools/list", {}, { authorization: "Bearer invalid" })).status).toBe(401)
  expect((await h.request("tools/list", {}, { authorization: `Bearer ${"é".repeat(64)}` })).status).toBe(401)
  expect((await h.request("tools/list", {}, { origin: "https://attacker.test" })).status).toBe(403)
  expect((await h.request("tools/list", {}, { url: "http://attacker.test/mcp" })).status).toBe(403)
  expect((await h.request("tools/list", {}, { body: "x".repeat(65537) })).status).toBe(413)
  expect((await (await h.request("tools/list", {}, { body: "null" })).json()).error.code).toBe(-32600)
  h.enable(false)
  expect((await h.request("tools/list")).status).toBe(401)
  h.enable(true)
  h.clock.advance(10 * 60_000)
  expect((await h.request("tools/list")).status).toBe(401)
  h.lease.release()
  expect(h.stops()).toBe(1)
  expect((await h.request("tools/list")).status).toBe(403)
  // A live turn has no fixed cap: in use, its token lasts as long as the turn.
  const long = fixture()
  for (let i = 0; i < 24; i++) { long.clock.advance(5 * 60_000); expect((await long.request("ping")).status).toBe(200) }
})

function bridgedTurn(service: ReturnType<typeof createThreadMcp>, sessionId = ids("session")) {
  const controller = new AbortController()
  const threads = { granted: () => false, list: () => ({ ok: true, output: "project threads" }) } as unknown as ThreadPort
  const lease = service.open({ engine: "claude", turn: { ...turn(), sessionId, signal: controller.signal } as TurnInput, allowed: () => true, threads, authorize: async () => true, create: async () => ({ ok: true, output: "" }), delegate: async () => ({ ok: true, output: "" }) })
  const list = (authorization = lease.servers[0]!.headers[0]!.value) => service.handle(new Request("http://127.0.0.1:12345/mcp", { method: "POST", headers: { "content-type": "application/json", authorization }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }))
  return { lease, cancel: () => controller.abort(), list }
}
function longTurnService() {
  const clock = createVirtualClock()
  const service = createThreadMcp({ clock, listen: () => ({ url: "http://127.0.0.1:12345/mcp", stop: () => {} }) })
  cleanup.push(service.stop)
  return { clock, service }
}

test("a turn longer than an hour that starts Claude Code again still has a config on disk and a token that answers", async () => {
  const { clock, service } = longTurnService()
  const h = bridgedTurn(service)
  const first = h.lease.args[1]!
  // In use for 90 minutes, then a tool runs 34 minutes with no bridge call and the stalled process is started again.
  for (let minutes = 0; minutes < 90; minutes += 5) { clock.advance(5 * 60_000); expect((await h.list()).status).toBe(200) }
  clock.advance(34 * 60_000)
  const restart = h.lease.args
  expect(restart[0]).toBe("--mcp-config")
  expect(existsSync(restart[1]!)).toBe(true)
  expect(restart[1]).toBe(first)
  const config = JSON.parse(readFileSync(restart[1]!, "utf8")).mcpServers.mendcode_threads
  expect(config.headers.Authorization).toBe(h.lease.servers[0]!.headers[0]!.value)
  expect((await h.list()).status).toBe(200)
  h.lease.release()
  expect(existsSync(first)).toBe(false)
})

test("a config file that disappeared during the turn is written again, private, at the next start", async () => {
  const { service } = longTurnService()
  const h = bridgedTurn(service)
  const file = h.lease.args[1]!
  const token = h.lease.servers[0]!.headers[0]!.value
  rmSync(dirname(file), { recursive: true, force: true })
  const again = h.lease.args[1]!
  expect(existsSync(again)).toBe(true)
  expect(statSync(again).mode & 0o777).toBe(0o600)
  expect(JSON.parse(readFileSync(again, "utf8")).mcpServers.mendcode_threads).toEqual({ type: "http", url: "http://127.0.0.1:12345/mcp", headers: { Authorization: token } })
  expect((await h.list()).status).toBe(200)
  h.lease.release()
  expect(existsSync(again)).toBe(false)
})

test("a cancelled turn still revokes its token, deletes its config and never writes it again", async () => {
  const { clock, service } = longTurnService()
  const session = ids("session")
  const h = bridgedTurn(service, session)
  const file = h.lease.args[1]!
  const token = h.lease.servers[0]!.headers[0]!.value
  clock.advance(61 * 60_000)
  h.cancel()
  expect(existsSync(file)).toBe(false)
  expect(h.lease.args[1]).toBe(file)
  expect(existsSync(file)).toBe(false)
  expect((await h.list()).status).not.toBe(200)
  // The session's next turn does not take the cancelled turn's token either.
  const next = bridgedTurn(service, session)
  expect((await next.list()).status).toBe(200)
  expect((await next.list(token)).status).toBe(401)
  next.lease.release()
})

test("a process kept for its background agents keeps its earlier turn's token: it answers for the same session's next turn only, within the hour", async () => {
  const clock = createVirtualClock()
  const service = createThreadMcp({ clock, listen: () => ({ url: "http://127.0.0.1:12345/mcp", stop: () => {} }) })
  cleanup.push(service.stop)
  const threads = { granted: () => false, list: () => ({ ok: true, output: "project threads" }) } as unknown as ThreadPort
  const open = (sessionId: string) => service.open({ engine: "claude", turn: { ...turn(), sessionId } as TurnInput, allowed: () => true, threads, authorize: async () => true, create: async () => ({ ok: true, output: "" }), delegate: async () => ({ ok: true, output: "" }) })
  const list = (authorization: string) => service.handle(new Request("http://127.0.0.1:12345/mcp", { method: "POST", headers: { "content-type": "application/json", authorization }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }))
  const session = ids("session")
  const first = open(session)
  const earlier = first.servers[0]!.headers[0]!.value
  first.release()
  // Between turns no lease is live: the old token opens nothing.
  expect((await list(earlier)).status).not.toBe(200)
  const next = open(session)
  const other = open(ids("session"))
  expect((await list(earlier)).status).toBe(200)
  // Another session's turn never answers to it.
  next.release()
  expect((await list(earlier)).status).toBe(401)
  other.release()
  const later = open(session)
  // In use every few minutes, it lasts to the hour from when it was issued, and no longer.
  for (let minutes = 5; minutes < 60; minutes += 5) {
    clock.advance(5 * 60_000)
    expect((await list(earlier)).status).toBe(200)
  }
  clock.advance(5 * 60_000)
  expect((await list(earlier)).status).not.toBe(200)
  later.release()
  // A turn that starts after the hour does not take the old token either.
  const fresh = open(session)
  expect((await list(earlier)).status).toBe(401)
  fresh.release()
})

test("a kept process's first token keeps working while its session has a turn at least once an hour, however long the process lives", async () => {
  const clock = createVirtualClock()
  const service = createThreadMcp({ clock, listen: () => ({ url: "http://127.0.0.1:12345/mcp", stop: () => {} }) })
  cleanup.push(service.stop)
  const threads = { granted: () => false, list: () => ({ ok: true, output: "project threads" }) } as unknown as ThreadPort
  const session = ids("session")
  const open = () => service.open({ engine: "claude", turn: { ...turn(), sessionId: session } as TurnInput, allowed: () => true, threads, authorize: async () => true, create: async () => ({ ok: true, output: "" }), delegate: async () => ({ ok: true, output: "" }) })
  const list = (authorization: string) => service.handle(new Request("http://127.0.0.1:12345/mcp", { method: "POST", headers: { "content-type": "application/json", authorization }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }))
  const first = open()
  const earlier = first.servers[0]!.headers[0]!.value
  first.release()
  for (let turns = 0; turns < 4; turns++) {
    clock.advance(40 * 60_000)
    const current = open()
    expect((await list(earlier)).status).toBe(200)
    current.release()
  }
  // Two hours and forty minutes after it was issued, a turn after an idle hour does not take it.
  clock.advance(61 * 60_000)
  const idle = open()
  expect((await list(earlier)).status).toBe(401)
  idle.release()
})

test("the server opens again on the port it had, so a kept process's config still reaches it", () => {
  const service = createThreadMcp({ clock: createVirtualClock() })
  cleanup.push(service.stop)
  const threads = { granted: () => false } as unknown as ThreadPort
  const open = () => service.open({ engine: "claude", turn: turn(), allowed: () => true, threads, authorize: async () => true, create: async () => ({ ok: true, output: "" }), delegate: async () => ({ ok: true, output: "" }) })
  const first = open()
  const url = first.servers[0]!.url
  first.release()
  const second = open()
  expect(second.servers[0]!.url).toBe(url)
  second.release()
})

test("Claude config is private and disposable; Codex injection is process flags; the bearer never reaches results", async () => {
  const h = fixture("claude")
  const file = h.lease.args[1]!
  expect(h.lease.args[0]).toBe("--mcp-config")
  expect(statSync(file).mode & 0o777).toBe(0o600)
  const token = h.authorization.slice("Bearer ".length)
  expect(h.lease.scrub(`contains ${token}`)).toBe("contains [redacted]")
  for (let chunk = 1; chunk <= 64; chunk++) {
    const stream = h.lease.stream()
    const raw = `prefix ${token} tail ${token} end`
    let text = ""
    for (let i = 0; i < raw.length; i += chunk) text += stream.push(raw.slice(i, i + chunk))
    text += stream.flush()
    expect(text).toBe("prefix [redacted] tail [redacted] end")
  }
  expect(JSON.stringify(await h.call("orchestrator_capabilities"))).not.toContain(token)
  h.lease.release()
  expect(existsSync(file)).toBe(false)
  const codex = fixture()
  expect(codex.lease.args[0]).toBe("-c")
  expect(codex.lease.args[1]).toStartWith("mcp_servers.mendcode_threads.url=")
})

test("approval policy honors denies, explicit asks, read grants, plan ceilings and policy changes while asking", async () => {
  const input = turn()
  let settings: Settings = { tier: "full" }
  let mode: PermissionMode = "ask"
  let asked = 0
  let change: (() => void) | undefined
  input.permissionMode = () => mode
  input.ask = async () => { asked++; change?.(); return { kind: "approve", scope: "once" } }
  const approve = bridgeAuthorizer({ turn: input, directory: "/project", settings: () => settings, profile: () => undefined, sessionRules: () => [], allowed: () => true, mask: (text) => text })
  expect(await approve("thread_list", {}, true)).toBe(true)
  expect(asked).toBe(0)
  expect(await approve("thread_read", { sessionId: "other" }, false)).toBe(true)
  expect(asked).toBe(1)
  settings = { tier: "full", permission: { threads: "deny" } }
  mode = "full"
  expect(await approve("thread_read", { sessionId: "other" }, true)).toBe(false)
  settings = { tier: "full", permission: { threads: "ask" } }
  expect(await approve("thread_read", { sessionId: "other" }, true)).toBe(true)
  expect(asked).toBe(2)
  mode = "plan"
  expect(await approve("thread_create", { title: "check" }, false)).toBe(false)
  expect(await approve("delegate_task", { prompt: "change" }, false)).toBe(false)
  mode = "ask"
  settings = { tier: "full" }
  change = () => { settings = { tier: "full", tools: { task: false } } }
  expect(await approve("delegate_task", { prompt: "change" }, false)).toBe(false)
})

test("bridge history reads run without asking in full access", async () => {
  const input = turn()
  input.permissionMode = () => "full"
  let asked = 0
  input.ask = async () => { asked++; return { kind: "approve", scope: "once" } }
  const authorize = bridgeAuthorizer({ turn: input, directory: "/project", settings: () => ({ tier: "full" }), profile: () => undefined, sessionRules: () => [], allowed: () => true, mask: (text) => text })
  for (const name of ["thread_read", "thread_search", "thread_wait", "thread_message", "thread_create", "delegate_task"]) expect(await authorize(name, { sessionId: "target" }, false)).toBe(true)
  expect(asked).toBe(0)
})

test("bridge history reads need an individual approval in edits and plan, even with allow rules or session-scoped answers", async () => {
  for (const mode of ["edits", "plan"] as const) {
    const input = turn()
    input.permissionMode = () => mode
    let asked = 0
    input.ask = async () => { asked++; return { kind: "approve", scope: "session" } }
    const authorize = bridgeAuthorizer({ turn: input, directory: "/project", settings: () => ({ permission: { threads: "allow" } }), profile: () => undefined, sessionRules: () => [], allowed: () => true, mask: (text) => text })
    for (const name of ["thread_read", "thread_search", "thread_wait"]) {
      expect(await authorize(name, { sessionId: "target" }, false)).toBe(true)
      expect(await authorize(name, { sessionId: "target" }, false)).toBe(true)
    }
    expect(asked).toBe(6)
    expect(await authorize("thread_read", { sessionId: "mentioned" }, true)).toBe(true)
    expect(asked).toBe(6)
    input.ask = async () => ({ kind: "deny" })
    expect(await authorize("thread_wait", { sessionId: "target" }, false)).toBe(false)
  }
})

test("mutating retries reuse one result and changed keys conflict; release while awaiting approval prevents mutation", async () => {
  const h = fixture()
  const args = { title: "child", clientRequestId: "stable" }
  const first = await h.call("thread_create", args)
  expect(await h.call("thread_create", args)).toEqual(first)
  expect((await h.call("thread_create", { ...args, title: "changed" })).error.code).toBe(-32602)
  expect(h.calls).toEqual(["create"])
  let resolve!: (approved: boolean) => void
  h.authorize(() => new Promise<boolean>((done) => { resolve = done }))
  const pending = h.call("thread_message", { sessionId: "local_thread", text: "not sent" })
  while (!resolve) await Promise.resolve()
  expect(h.lease.waiting()).toBe(true)
  h.lease.release()
  resolve(true)
  expect((await pending).result.isError).toBe(true)
  expect(h.calls).toEqual(["create"])
})

test("calls sent together wait their turn instead of failing, and only the 200th call reaches the limit", async () => {
  const h = fixture("claude")
  let open!: (approved: boolean) => void
  h.authorize(() => new Promise<boolean>((done) => { open = done }))
  const first = h.call("delegate_task", { description: "one", prompt: "a" })
  while (!open) await Promise.resolve()
  const second = h.call("delegate_task", { description: "two", prompt: "b" })
  await Bun.sleep(5)
  expect(h.calls).toEqual([])
  expect(h.lease.waiting()).toBe(true)
  h.authorize(async () => true)
  open(true)
  const results = await Promise.all([first, second])
  expect(results.map((r) => r.result.isError ?? false)).toEqual([false, false])
  expect(h.calls).toEqual(["delegate:undefined:true", "delegate:undefined:true"])
  expect(h.lease.waiting()).toBe(false)
  for (let i = 2; i < 200; i++) await h.call("thread_list")
  expect((await h.call("thread_list")).result.content[0].text).toBe("Bridge call limit reached: 200 calls in this turn")
})

test("split token deltas are redacted before the process wrapper emits persisted events", () => {
  const h = fixture()
  const token = h.authorization.slice("Bearer ".length)
  const events: EngineEvent[] = []
  const input = processMcpTurn({ ...turn(), emit: (event) => { events.push(event) }, externalMcp: { args: h.lease.args, cwd: "/temp", scrub: h.lease.scrub, stream: h.lease.stream } })
  const itemId = ids("item")
  input.emit({ type: "item.started", itemId, kind: "agent_message" })
  for (const text of `prefix ${token} tail`) input.emit({ type: "item.delta", itemId, text })
  input.emit({ type: "item.completed", itemId, status: "ok", text: `prefix ${token} tail` })
  expect(events.filter((event) => event.type === "item.delta").map((event) => event.text).join("")).toBe("prefix [redacted] tail")
  expect(JSON.stringify(events)).not.toContain(token)
  const interrupted = ids("item")
  input.emit({ type: "item.delta", itemId: interrupted, text: "last partial answer" })
  input.flushProcessMcp()
  expect(events.flatMap((event) => event.type === "item.delta" && event.itemId === interrupted ? [event.text] : []).join("")).toBe("last partial answer")
})

test("a cancelled turn's token is revoked for the next turn, while a turn that ended on its own leaves it for the session", async () => {
  const service = createThreadMcp({ clock: createVirtualClock(), listen: () => ({ url: "http://127.0.0.1:12345/mcp", stop: () => {} }) })
  cleanup.push(service.stop)
  const threads = { granted: () => false, list: () => ({ ok: true, output: "project threads" }) } as unknown as ThreadPort
  const open = (sessionId: string, signal: AbortSignal) => service.open({ engine: "claude", turn: { ...turn(), sessionId, signal } as TurnInput, allowed: () => true, threads, authorize: async () => true, create: async () => ({ ok: true, output: "" }), delegate: async () => ({ ok: true, output: "" }) })
  const list = (authorization: string) => service.handle(new Request("http://127.0.0.1:12345/mcp", { method: "POST", headers: { "content-type": "application/json", authorization }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }))
  const session = ids("session")
  const cancelled = new AbortController()
  const first = open(session, cancelled.signal)
  const revoked = first.servers[0]!.headers[0]!.value
  cancelled.abort()
  const ended = open(session, new AbortController().signal)
  const endedToken = ended.servers[0]!.headers[0]!.value
  ended.release()
  const next = open(session, new AbortController().signal)
  expect((await list(revoked)).status).toBe(401)
  expect((await list(endedToken)).status).toBe(200)
  next.release()
})

test("a kept process's earlier token is scrubbed from what the next turn's lease returns", async () => {
  const service = createThreadMcp({ clock: createVirtualClock(), listen: () => ({ url: "http://127.0.0.1:12345/mcp", stop: () => {} }) })
  cleanup.push(service.stop)
  const threads = { granted: () => false, list: () => ({ ok: true, output: "project threads" }), read: () => ({ ok: true, output: "echo" }) } as unknown as ThreadPort
  let echoed = ""
  const open = (sessionId: string) => service.open({ engine: "claude", turn: { ...turn(), sessionId } as TurnInput, allowed: () => true, threads: { ...threads, list: () => ({ ok: true, output: `seen ${echoed}` }) } as unknown as ThreadPort, authorize: async () => true, create: async () => ({ ok: true, output: "" }), delegate: async () => ({ ok: true, output: "" }) })
  const session = ids("session")
  const first = open(session)
  const earlier = first.servers[0]!.headers[0]!.value
  echoed = earlier.replace("Bearer ", "")
  first.release()
  const next = open(session)
  expect(next.scrub(`leak ${echoed}`)).toBe("leak [redacted]")
  const reply = await (await service.handle(new Request("http://127.0.0.1:12345/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: earlier }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "thread_list", arguments: {} } }) }))).json() as any
  expect(reply.result.content[0].text).toBe("seen [redacted]")
  next.release()
})

test("the token a kept process holds answers its session's later turns past the hour, until the process ends", async () => {
  const { clock, service } = longTurnService()
  const session = ids("session")
  const first = bridgedTurn(service, session)
  const token = first.lease.servers[0]!.headers[0]!.value
  const drop = first.lease.keep()
  first.lease.release()
  clock.advance(3 * 60 * 60_000)
  // Without a live turn of the session it answers nothing.
  const other = bridgedTurn(service)
  expect((await other.list(token)).status).toBe(401)
  const next = bridgedTurn(service, session)
  expect((await next.list(token)).status).toBe(200)
  drop()
  expect((await next.list(token)).status).toBe(401)
})
