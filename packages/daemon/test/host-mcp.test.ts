import { describe, expect, test } from "bun:test"
import { readFileSync, statSync } from "node:fs"
import type { TurnInput } from "@mendcode/kernel"
import type { SessionId } from "@mendcode/protocol"
import { HOST_LOADER } from "../../engine-pi/src/host-bridge"
import { ALWAYS_LOAD_META, createHostMcp, hostInstructions, HOST_LINGER_MS, HOST_MCP_SERVER, mcpInputSchema } from "../src/host-mcp"

const SESSION = "ses_host1" as SessionId
const TOOLS = [
  { name: "graph_find", description: "Find code", parameters: { type: "object", properties: { query: { type: "string" } } } },
  { name: "computer_observe", description: "Read the screen", parameters: { type: "object", properties: {} } },
]

function bridge(input: { enabled?: () => boolean; asks?: unknown[] } = {}) {
  const calls: Array<{ name: string; args: unknown; turn: string }> = []
  let handler: ((request: Request) => Promise<Response>) | undefined
  const host = createHostMcp({
    enabled: input.enabled ?? (() => true),
    directory: () => "/project",
    tools: async () => TOOLS,
    call: async ({ turn, name, args }) => {
      calls.push({ name, args, turn: turn.turnId })
      if (input.asks && name === "computer_observe") { const answer = await turn.ask({ kind: "approval", title: "observe", detail: "" } as never); input.asks.push(answer); return { output: answer.kind, isError: answer.kind !== "approve" } }
      return name === "computer_observe" ? { output: "window", isError: false, images: [{ mime: "image/png" as const, bytes: new Uint8Array([1, 2, 3]) }] } : { output: `found ${JSON.stringify(args)}`, isError: false }
    },
    listen: (handle) => { handler = handle; return { url: "http://127.0.0.1:1/mcp", stop() { handler = undefined } } },
  })
  const config = () => {
    const args = host.args(SESSION)
    const file = args[1]!
    return { args, file, server: JSON.parse(readFileSync(file, "utf8")).mcpServers[HOST_MCP_SERVER] as { url: string; headers: { Authorization: string } } }
  }
  const post = async (authorization: string, body: unknown, headers: Record<string, string> = {}) => handler!(new Request("http://127.0.0.1:1/mcp", { method: "POST", headers: { "content-type": "application/json", authorization, ...headers }, body: JSON.stringify(body) }))
  const rpc = async (authorization: string, method: string, params?: unknown) => (await (await post(authorization, { jsonrpc: "2.0", id: 1, method, params })).json()) as any
  const turn = (turnId: string, signal = new AbortController().signal) => ({ sessionId: SESSION, turnId, signal }) as unknown as TurnInput
  return { host, calls, config, post, rpc, turn }
}

describe("native tools bridge for another harness", () => {
  test("a session's process gets one private config file and the same flags every time", () => {
    const { config } = bridge()
    const first = config()
    expect(first.args[0]).toBe("--mcp-config")
    expect(statSync(first.file).mode & 0o777).toBe(0o600)
    expect(first.server.headers.Authorization).toMatch(/^Bearer [0-9a-f]{64}$/)
    expect(config().args).toEqual(first.args)
    expect(config().server.headers.Authorization).toBe(first.server.headers.Authorization)
  })

  test("the feature off gives no flags and refuses a bearer that was good", async () => {
    let on = true
    const { config, post, host } = bridge({ enabled: () => on })
    const { server } = config()
    on = false
    expect(host.args(SESSION)).toEqual([])
    expect((await post(server.headers.Authorization, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401)
  })

  test("a wrong bearer and a browser origin are refused", async () => {
    const { config, post } = bridge()
    const { server } = config()
    expect((await post("Bearer nope", { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401)
    expect((await post(server.headers.Authorization, { jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "http://evil.test" })).status).toBe(403)
  })

  test("the tools listed are the session's, and the instructions name only what it has", async () => {
    const { config, rpc } = bridge()
    const auth = config().server.headers.Authorization
    const listed = await rpc(auth, "tools/list")
    expect(listed.result.tools.map((tool: any) => tool.name)).toEqual(["graph_find", "computer_observe"])
    expect(listed.result.tools[0].inputSchema.properties.query.type).toBe("string")
    const hello = await rpc(auth, "initialize", { protocolVersion: "2025-06-18" })
    expect(hello.result.serverInfo.name).toBe("mendcode")
    expect(hello.result.instructions).toContain("graph_find")
    expect(hello.result.instructions).toContain("computer_observe")
    expect(hostInstructions([TOOLS[0]!])).not.toContain("computer_")
    expect(hostInstructions([])).not.toContain("graph_")
  })

  test("a session with MendCode's web tools is told to use them when its own fetch or search refuses a site", () => {
    const fetch = { name: "webfetch", description: "Fetch a page", parameters: { type: "object", properties: {} } }
    expect(hostInstructions([fetch])).toContain("mcp__mendcode__webfetch")
    expect(hostInstructions(TOOLS)).not.toContain("mcp__mendcode__webfetch")
  })

  test("a session with MendCode's workflow tools is told to run workflows there, where /workflows shows them, and not through Claude Code's hidden Workflow tool", () => {
    const workflow = { name: "workflow_start", description: "Start a workflow", parameters: { type: "object", properties: {} } }
    const claude = hostInstructions([...TOOLS, workflow])
    expect(claude).toContain("mcp__mendcode__workflow_start or mcp__mendcode__workflow_script")
    expect(claude).toContain("show live in /workflows")
    expect(claude).toContain("never send the user to /workflows for it")
    expect(claude).toContain('ToolSearch "select:mcp__mendcode__workflow_start,mcp__mendcode__workflow_script"')
    const codex = hostInstructions([...TOOLS, workflow], "codex")
    expect(codex).toContain("show live in /workflows")
    expect(codex).not.toContain("Claude Code's own Workflow")
    expect(hostInstructions(TOOLS)).not.toContain("/workflows")
  })

  test("a session with MendCode's threads tool reaches the user's other sessions through it, by their titles, not through Claude Code's ListAgents", () => {
    const threads = { name: "threads", description: "Work with this project's other local sessions", parameters: { type: "object", properties: {} } }
    const claude = hostInstructions([...TOOLS, threads])
    expect(claude).toContain("reached with mcp__mendcode__threads")
    expect(claude).toContain("action=list finds them by title")
    expect(claude).toContain("Claude Code's ListAgents and SendMessage name only Claude Code processes")
    expect(claude).toContain("Never tell the user you cannot reach another session before trying threads list")
    const codex = hostInstructions([...TOOLS, threads], "codex")
    expect(codex).toContain("reached with mcp__mendcode__threads")
    expect(codex).not.toContain("ListAgents")
    expect(hostInstructions(TOOLS)).not.toContain("mcp__mendcode__threads")
  })

  test("Codex is told its tools sit under exec and is never sent to ToolSearch, which it lacks; Claude's text keeps ToolSearch", () => {
    const image = { name: "image_gen", description: "Generate an image", parameters: { type: "object", properties: {} } }
    const codex = hostInstructions([...TOOLS, image], "codex")
    expect(codex).not.toContain("ToolSearch")
    expect(codex).toContain("tools.mcp__mendcode__graph_find")
    expect(codex).toContain("ALL_TOOLS")
    expect(codex).toContain("mcp__mendcode__image_gen")
    expect(hostInstructions([...TOOLS, image])).toContain("ToolSearch")
    expect(hostInstructions([...TOOLS, image])).not.toContain("ALL_TOOLS")
  })

  test("pi is told its other MendCode tools load with the bridge's loader, never with ToolSearch or exec", () => {
    const image = { name: "image_gen", description: "Generate an image", parameters: { type: "object", properties: {} } }
    const pi = hostInstructions([...TOOLS, image], "pi")
    expect(pi).not.toContain("ToolSearch")
    expect(pi).not.toContain("ALL_TOOLS")
    // The loader's name is the one pi's bridge extension registers.
    expect(pi).toContain(`mcp__mendcode__image_gen (load it with ${HOST_LOADER} if not listed)`)
    expect(pi).toContain("BEFORE rg, grep, find")
    // The `[code graph]` block comes from Claude Code's search hook, which pi does not have.
    expect(pi).not.toContain("[code graph]")
  })

  test("a tool listed with its schema from the start is not sent through ToolSearch, and tools/list marks it for Claude Code", async () => {
    const loaded = [{ ...TOOLS[0]!, alwaysLoad: true }, { name: "remember", description: "Save a fact", parameters: { type: "object", properties: {} }, alwaysLoad: true }]
    const told = hostInstructions(loaded)
    expect(told).toContain("call mcp__mendcode__graph_find")
    expect(told).not.toContain("ToolSearch")
    expect(told).toContain("call mcp__mendcode__remember, not a notes or instructions file")
    expect(hostInstructions(TOOLS)).toContain('ToolSearch "select:mcp__mendcode__graph_find')
    const host = createHostMcp({ enabled: () => true, directory: () => "/project", tools: async () => [...loaded, TOOLS[1]!], call: async () => ({ output: "", isError: false }), listen: () => ({ url: "http://127.0.0.1:1/mcp", stop() {} }) })
    const server = JSON.parse(readFileSync(host.args(SESSION)[1]!, "utf8")).mcpServers[HOST_MCP_SERVER]
    const response = await host.handle(new Request(server.url, { method: "POST", headers: { authorization: server.headers.Authorization, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }))
    const tools = ((await response.json()) as { result: { tools: Array<{ name: string; _meta?: Record<string, unknown> }> } }).result.tools
    expect(tools.map((tool) => [tool.name, tool._meta?.[ALWAYS_LOAD_META]])).toEqual([["graph_find", true], ["remember", true], ["computer_observe", undefined]])
    host.stop()
  })

  test("a session with no thread bridge is told its sub-agents on MendCode's other models are off and how they are turned on, not that they do not exist", () => {
    const told = hostInstructions(TOOLS, "codex", "codex")
    expect(told).toContain("full tier and /tier thread_mcp on codex")
    expect(told).toContain("never that the model does not exist")
    expect(hostInstructions(TOOLS, "claude", "acp:gemini")).toContain("/tier thread_mcp on acp:gemini")
    expect(hostInstructions(TOOLS)).not.toContain("thread_mcp")
  })

  test("a session with image_gen is told it can make images, one without it is not", () => {
    const image = { name: "image_gen", description: "Generate an image", parameters: { type: "object", properties: {} } }
    expect(hostInstructions([image])).toContain("mcp__mendcode__image_gen")
    expect(hostInstructions(TOOLS)).not.toContain("image_gen")
  })

  test("a session with review_config is told to always pass scope and to ask when the user did not say which reviewer", () => {
    const config = { name: "review_config", description: "Configure the PR reviewer", parameters: { type: "object", properties: {} } }
    const told = hostInstructions([config])
    expect(told).toContain("mcp__mendcode__review_config")
    expect(told).toContain("Always pass scope")
    expect(told).toContain("global is the repository's reviewer (.mendcode/review.yaml")
    expect(told).toContain("personal is the user's own reviewer profile")
    expect(told).toContain("ask them")
    expect(hostInstructions(TOOLS)).not.toContain("review_config")
  })

  test("a session with pr_watch is pointed at MendCode's own PR reviewer instead of a cron job, a cloud routine or a GitHub Action", () => {
    const watch = { name: "pr_watch", description: "Watch a pull request", parameters: { type: "object", properties: {} } }
    const told = hostInstructions([watch])
    expect(told).toContain("/pr watch-repo")
    expect(told).toContain("docs --search pr review")
    expect(told).toContain("before a cron job, a cloud routine or a GitHub Action")
    expect(hostInstructions(TOOLS)).not.toContain("/pr watch-repo")
  })

  test("a call runs as a call of the session's running turn, and only while one runs", async () => {
    const { config, rpc, host, calls, turn } = bridge()
    const auth = config().server.headers.Authorization
    const idle = await rpc(auth, "tools/call", { name: "graph_find", arguments: { query: "x" } })
    expect(idle.result).toEqual({ content: [{ type: "text", text: "No turn is running in this session" }], isError: true })
    expect(calls).toEqual([])
    const leave = host.enter(turn("turn_1"))
    const found = await rpc(auth, "tools/call", { name: "graph_find", arguments: { query: "x" } })
    expect(found.result).toEqual({ content: [{ type: "text", text: 'found {"query":"x"}' }], isError: false })
    expect(calls).toEqual([{ name: "graph_find", args: { query: "x" }, turn: "turn_1" }])
    const seen = await rpc(auth, "tools/call", { name: "computer_observe", arguments: {} })
    expect(seen.result.content[1]).toEqual({ type: "image", mimeType: "image/png", data: "AQID" })
    leave()
  })

  test("calls made at the same time during one turn are all served as calls of that turn", async () => {
    const { config, rpc, host, calls, turn } = bridge()
    const auth = config().server.headers.Authorization
    host.enter(turn("turn_1"))
    const answers = await Promise.all([1, 2, 3, 4, 5].map((query) => rpc(auth, "tools/call", { name: "graph_find", arguments: { query } })))
    expect(answers.map((answer) => answer.result.isError)).toEqual([false, false, false, false, false])
    expect(calls.map((call) => call.turn)).toEqual(Array(5).fill("turn_1"))
  })

  test("a background sub-agent keeps its calls after the turn that started it ended normally, for a bounded time", async () => {
    const { config, rpc, host, calls, turn } = bridge()
    const auth = config().server.headers.Authorization
    const leave = host.enter(turn("turn_1"))
    leave()
    const later = await Promise.all([1, 2, 3].map((query) => rpc(auth, "tools/call", { name: "graph_find", arguments: { query } })))
    expect(later.map((answer) => answer.result.isError)).toEqual([false, false, false])
    expect(calls.map((call) => call.turn)).toEqual(["turn_1", "turn_1", "turn_1"])
    const now = Date.now
    Date.now = () => now() + HOST_LINGER_MS + 1
    try { expect((await rpc(auth, "tools/call", { name: "graph_find", arguments: {} })).result.isError).toBe(true) } finally { Date.now = now }
  })

  test("a background sub-agent's call that needs approval after the turn ended is refused saying nobody can approve it", async () => {
    const asks: unknown[] = []
    const { config, rpc, host, turn } = bridge({ asks })
    const auth = config().server.headers.Authorization
    const asked: unknown[] = []
    const live = { ...turn("turn_1"), ask: async (request: unknown) => { asked.push(request); return { kind: "approve", scope: "once" } } } as unknown as TurnInput
    const leave = host.enter(live)
    leave()
    const answer = await rpc(auth, "tools/call", { name: "computer_observe", arguments: {} })
    expect(answer.result.isError).toBe(true)
    expect(asks).toEqual([{ kind: "deny", reason: expect.stringContaining("nobody can approve") }])
    expect(asked).toEqual([])
  })

  test("the next turn takes over from a lingering one, and a stopped turn leaves nothing to call into", async () => {
    const { config, rpc, host, calls, turn } = bridge()
    const auth = config().server.headers.Authorization
    host.enter(turn("turn_1"))()
    const next = host.enter(turn("turn_2"))
    await rpc(auth, "tools/call", { name: "graph_find", arguments: {} })
    next()
    const stop = new AbortController()
    const stopped = host.enter(turn("turn_3", stop.signal))
    stop.abort()
    stopped()
    expect((await rpc(auth, "tools/call", { name: "graph_find", arguments: {} })).result.isError).toBe(true)
    expect(calls.map((call) => call.turn)).toEqual(["turn_2"])
  })

  test("a cancelled turn takes no more calls; an older turn's end does not close a newer one", async () => {
    const { config, rpc, host, calls, turn } = bridge()
    const auth = config().server.headers.Authorization
    const cancel = new AbortController()
    const leaveOld = host.enter(turn("turn_1", cancel.signal))
    cancel.abort()
    expect((await rpc(auth, "tools/call", { name: "graph_find", arguments: {} })).result.isError).toBe(true)
    host.enter(turn("turn_2"))
    leaveOld()
    expect((await rpc(auth, "tools/call", { name: "graph_find", arguments: {} })).result.isError).toBe(false)
    expect(calls.map((call) => call.turn)).toEqual(["turn_2"])
  })
})

describe("tool schemas Claude Code accepts", () => {
  test("a root oneOf of actions becomes one object schema: the actions as an enum, required only what every action needs", () => {
    const settings = { oneOf: [
      { type: "object", properties: { action: { type: "string", const: "get" }, keys: { type: "array", items: { type: "string" } } }, required: ["action"] },
      { type: "object", properties: { action: { type: "string", const: "propose" }, patch: { type: "object" }, reason: { type: "string" } }, required: ["action", "patch"] },
    ] }
    expect(mcpInputSchema(settings)).toEqual({ type: "object", properties: {
      action: { type: "string", enum: ["get", "propose"] },
      keys: { type: "array", items: { type: "string" } },
      patch: { type: "object" },
      reason: { type: "string" },
    }, required: ["action"] })
  })

  test("a property that differs beyond its const keeps each shape under anyOf; an object schema passes unchanged", () => {
    const union = { anyOf: [
      { type: "object", properties: { scope: { type: "string", enum: ["user"] } } },
      { type: "object", properties: { scope: { type: "number" } } },
    ] }
    expect(mcpInputSchema(union)).toEqual({ type: "object", properties: { scope: { anyOf: [{ type: "string", enum: ["user"] }, { type: "number" }] } } })
    expect(mcpInputSchema(TOOLS[0]!.parameters)).toBe(TOOLS[0]!.parameters)
    expect(mcpInputSchema(undefined)).toEqual({ type: "object" })
  })

  test("tools/list serves every tool with an object inputSchema, so one union tool does not hide the others", async () => {
    const bridge = createHostMcp({
      enabled: () => true,
      directory: () => "/project",
      tools: async () => [...TOOLS, { name: "mendcode_settings", description: "Settings", parameters: { oneOf: [{ type: "object", properties: { action: { type: "string", const: "get" } }, required: ["action"] }] } }],
      call: async () => ({ output: "", isError: false }),
      listen: () => ({ url: "http://127.0.0.1:1/mcp", stop() {} }),
    })
    const server = JSON.parse(readFileSync(bridge.args(SESSION)[1]!, "utf8")).mcpServers[HOST_MCP_SERVER]
    const response = await bridge.handle(new Request(server.url, { method: "POST", headers: { authorization: server.headers.Authorization, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }))
    const tools = ((await response.json()) as { result: { tools: Array<{ name: string; inputSchema: { type?: string; oneOf?: unknown } }> } }).result.tools
    expect(tools.map((tool) => [tool.name, tool.inputSchema.type, tool.inputSchema.oneOf])).toEqual([["graph_find", "object", undefined], ["computer_observe", "object", undefined], ["mendcode_settings", "object", undefined]])
    bridge.stop()
  })
})

describe("a call that waits on the user's answer", () => {
  function waitingBridge(pendingMs: number) {
    let handler: ((request: Request) => Promise<Response>) | undefined
    const answers: Array<(text: string) => void> = []
    let finished: string | undefined
    const host = createHostMcp({
      enabled: () => true,
      directory: () => "/project",
      tools: async () => TOOLS,
      pendingMs,
      call: async ({ turn, name }) => {
        if (name === "graph_find") return { output: "found", isError: false }
        const answer = await (turn as { ask: (request: unknown) => Promise<{ text: string }> }).ask({ kind: "question", title: "Change settings?", detail: "x" })
        finished = answer.text
        return { output: `Applied ${answer.text}`, isError: false }
      },
      listen: (handle) => { handler = handle; return { url: "http://127.0.0.1:1/mcp", stop() { handler = undefined } } },
    })
    const auth = JSON.parse(readFileSync(host.args(SESSION)[1]!, "utf8")).mcpServers[HOST_MCP_SERVER].headers.Authorization as string
    const turn = { sessionId: SESSION, turnId: "turn_1", signal: new AbortController().signal, ask: () => new Promise((resolve) => answers.push((text) => resolve({ kind: "answer", text }))) } as unknown as TurnInput
    host.enter(turn)
    const call = (name: string) => handler!(new Request("http://127.0.0.1:1/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: auth }, body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: {} } }) })).then((response) => response.json() as Promise<any>)
    return { call, answers, finished: () => finished, host }
  }

  test("past the limit the harness is told it is pending, not left to time out, and the card still works when answered", async () => {
    const { call, answers, finished, host } = waitingBridge(40)
    const reply = await call("computer_observe")
    expect(reply.result.isError).toBe(false)
    expect(reply.result.content[0].text).toStartWith("Pending:")
    expect(reply.result.content[0].text).toContain("Do not call this tool again")
    // The call is still waiting for the user: the other harness is not idle.
    expect(host.waiting()).toBe(true)
    answers[0]!("Apply")
    await Bun.sleep(20)
    expect(finished()).toBe("Apply")
    expect(host.waiting()).toBe(false)
  })

  test("a call that is not waiting on the user is never cut short, however long it takes", async () => {
    const { call } = waitingBridge(10)
    expect((await call("graph_find")).result.content[0].text).toBe("found")
  })

  test("an answer inside the limit is the tool's own result", async () => {
    const { call, answers } = waitingBridge(5_000)
    const running = call("computer_observe")
    await Bun.sleep(10)
    answers[0]!("Don't apply")
    expect((await running).result.content[0].text).toBe("Applied Don't apply")
  })
})
