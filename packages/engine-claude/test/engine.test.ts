import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createIdFactory, partialToolArgs, type PermissionMode, type SessionId } from "@mendcode/protocol"
import { createVirtualClock, SPARE_AGENTS, type EngineEvent, type EngineRequest, type EngineResolution, type GlobalEventDraft, type TurnInput } from "@mendcode/kernel"
import { CANCEL_GRACE_MS, OFFLINE_CEILING_MS, STALL_CHECK_MS, STALL_LIMIT_MS, plainTextContent, type ClaudeModelChoice, changesMcpServers, messageUuid, claudeArgs, claudeEditPatch, claudeCacheEnv, claudeBackgroundEnv, claudeProcessEnv, claudeContextArgs, claudeRunLimits, claudeQuota, claudeToolTitle, createClaudeEngine, createTurnMapper, mergeSettingsArgs, retainAgentTurns, resultOutcome, signInHint, transientFailure, spawnClaude, type ClaudeTransport } from "../src"
import { subagentToolAnswer } from "../src/engine"

// A run started from a Claude Code chat inherits that chat's own compaction window, which the engine honours over its policy.
delete process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW

const ids = createIdFactory()

test("thread bridge flags are process-only, scrub traces/events, close each process and resume bindings", async () => {
  const secret = "test-process-bearer"
  const fakes = [0, 1].map(() => fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); streamText(api, 0, secret); api.push(result()) } }))
  const traces: string[] = []
  const h = engineWith(fakes, { trace: (_direction, line) => traces.push(line) })
  const first = turnInput()
  const mcp = { args: ["--mcp-config", "/tmp/test-mcp.json"], cwd: "/temporary-project", scrub: (text: string) => text.replaceAll(secret, "[redacted]") }
  expect(await h.engine.runTurn({ ...first.input, externalMcp: mcp })).toEqual({ status: "ok" })
  expect(await fakes[0]!.transport.exited).toBe(1)
  expect(h.spawned[0]!.cwd).toBe("/temporary-project")
  expect(h.spawned[0]!.args).toEqual(expect.arrayContaining(mcp.args))
  const second = turnInput({ sessionId: first.input.sessionId })
  expect(await h.engine.runTurn({ ...second.input, externalMcp: mcp })).toEqual({ status: "ok" })
  expect(h.spawned[1]!.args).toContain("--resume=cc-session-1")
  expect(JSON.stringify([...first.events, ...second.events])).not.toContain(secret)
  // Stream deltas can split a secret; the completed text and raw complete trace are scrubbed.
  expect(first.events.filter((event) => event.type === "item.completed")).toContainEqual(expect.objectContaining({ text: "[redacted]" }))
  expect(traces.some((line) => line.includes(secret))).toBe(false)
  h.engine.stop()
})

test("a bridged turn that leaves a background agent running keeps its process: the next turn runs there and the agent lives; it stops once the agent ends", async () => {
  let turns = 0
  const started = fakeClaude({
    onUser(api) {
      api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
      if (++turns === 1) api.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "a1", task_type: "local_agent", description: "Fix torn_tail tests" }] })
      streamText(api, 0, "ok")
      api.push(result())
    },
  })
  const closes: Array<[string, number]> = []
  const h = engineWith([started], { onClose: (_sessionId, reason, background) => void closes.push([reason, background]) })
  let held = 0
  const mcp = { keep: () => { held++; return () => { held-- } }, args: ["--mcp-config", "/tmp/test-mcp.json"], cwd: "/temporary-project", scrub: (text: string) => text }
  const first = turnInput()
  expect(await h.engine.runTurn({ ...first.input, externalMcp: mcp })).toEqual({ status: "ok" })
  expect(closes).toEqual([])
  expect(h.engine.busy()).toBe(true)
  expect(held).toBe(1)
  // The next turn, bridged too, joins the agent's process instead of starting one that would end it.
  expect(await h.engine.runTurn({ ...turnInput({ sessionId: first.input.sessionId }).input, externalMcp: mcp })).toEqual({ status: "ok" })
  expect(h.spawned).toHaveLength(1)
  expect(closes).toEqual([])
  started.api.push({ type: "system", subtype: "background_tasks_changed", tasks: [] })
  await Bun.sleep(5)
  expect(closes).toEqual([["its bridged turn ended", 0]])
  expect(h.engine.busy()).toBe(false)
  expect(held).toBe(0)
  h.engine.stop()
})

test("a kept process that exits with a notice unread, or is stopped with the service, lets go of its bridge token", async () => {
  for (const end of ["exit", "stop"] as const) {
    const started = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        api.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "a1", task_type: "local_agent", description: "Run tests" }] })
        api.push(result())
      },
    })
    const h = engineWith([started], { notify: () => {} })
    let held = 0
    const mcp = { keep: () => { held++; return () => { held-- } }, args: ["--mcp-config", "/tmp/test-mcp.json"], cwd: "/temporary-project", scrub: (text: string) => text }
    expect(await h.engine.runTurn({ ...turnInput().input, externalMcp: mcp })).toEqual({ status: "ok" })
    started.api.push({ type: "system", subtype: "task_notification", task_id: "a1", status: "completed", output_file: "", summary: "Run tests completed" })
    started.api.push({ type: "system", subtype: "background_tasks_changed", tasks: [] })
    await Bun.sleep(5)
    expect(held).toBe(1)
    if (end === "exit") started.api.exit()
    else h.engine.stop()
    await Bun.sleep(5)
    expect(held).toBe(0)
    h.engine.stop()
    expect(held).toBe(0)
  }
})

test("a bridged turn on another model or effort never ends the background agents of the kept process: the model switches live, the effort waits until they end", async () => {
  let turns = 0
  const started = fakeClaude({
    onUser(api) {
      api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
      if (++turns === 1) api.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "a1", task_type: "local_agent", description: "Fix torn_tail tests" }] })
      api.push(result())
    },
  })
  const restarted = fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); api.push(result()) } })
  const closes: Array<[string, number]> = []
  const h = engineWith([started, restarted], { onClose: (_sessionId, reason, background) => void closes.push([reason, background]) })
  const bridge = (name: string) => ({ args: ["--mcp-config", `/tmp/${name}/mcp.json`], cwd: "/temporary-project", scrub: (text: string) => text })
  const first = turnInput()
  const next = (name: string) => h.engine.runTurn({ ...turnInput({ sessionId: first.input.sessionId }).input, externalMcp: bridge(name) })
  // A bot's messages name its model in full and the notices of the same chat use the chat's alias of it.
  h.setModel({ model: "claude-opus-5-6", effort: "medium" })
  expect(await h.engine.runTurn({ ...first.input, externalMcp: bridge("released-turn") })).toEqual({ status: "ok" })
  h.setModel({ model: "opus", effort: "medium" })
  expect(await next("notice-turn")).toEqual({ status: "ok" })
  h.setModel({ model: "opus", effort: "high" })
  expect(await next("effort-turn")).toEqual({ status: "ok" })
  expect(h.spawned).toHaveLength(1)
  expect(closes).toEqual([])
  expect(started.written.filter((message) => message.type === "control_request").map((message) => message.request)).toContainEqual({ subtype: "set_model", model: "opus" })
  // The agent ended: the next turn starts a process with its own bridge, not the released one of the turn that started the first.
  started.api.push({ type: "system", subtype: "background_tasks_changed", tasks: [] })
  await Bun.sleep(5)
  expect(closes.map(([, background]) => background)).toEqual([0])
  expect(await next("current-turn")).toEqual({ status: "ok" })
  expect(h.spawned).toHaveLength(2)
  expect(h.spawned[1]!.args).toEqual(expect.arrayContaining([...bridge("current-turn").args, "--effort", "high"]))
  expect(h.spawned[1]!.args).not.toContain("/tmp/released-turn/mcp.json")
  h.engine.stop()
})

test("a kept process that has to start again inside a joining turn uses that turn's bridge, not the released one", async () => {
  // The last agent ends while the joining turn switches the model live, so the new effort can no longer wait: the process starts again there and then.
  const started = fakeClaude({
    onUser(api) {
      api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
      api.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "a1", task_type: "local_agent", description: "Fix torn_tail tests" }] })
      api.push(result())
    },
    onControl(api, request) {
      if (request.subtype === "set_model") api.push({ type: "system", subtype: "background_tasks_changed", tasks: [] })
      return {}
    },
  })
  const restarted = fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); api.push(result()) } })
  const h = engineWith([started, restarted])
  const bridge = (name: string) => ({ args: ["--mcp-config", `/tmp/${name}/mcp.json`], cwd: "/temporary-project", scrub: (text: string) => text })
  const first = turnInput()
  h.setModel({ model: "opus", effort: "medium" })
  expect(await h.engine.runTurn({ ...first.input, externalMcp: bridge("released-turn") })).toEqual({ status: "ok" })
  h.setModel({ model: "haiku", effort: "high" })
  expect(await h.engine.runTurn({ ...turnInput({ sessionId: first.input.sessionId }).input, externalMcp: bridge("current-turn") })).toEqual({ status: "ok" })
  expect(started.written.filter((message) => message.type === "control_request").map((message) => message.request)).toContainEqual({ subtype: "set_model", model: "haiku" })
  expect(h.spawned).toHaveLength(2)
  expect(h.spawned[1]!.args).toEqual(expect.arrayContaining([...bridge("current-turn").args, "--effort", "high"]))
  expect(h.spawned[1]!.args).not.toContain("/tmp/released-turn/mcp.json")
  h.engine.stop()
})

test("a cancel while the attachments are read sends nothing: the turn ends as cancelled and Claude Code never hears the prompt", async () => {
  const fake = fakeClaude({ onUser(api) { api.push(result()) } })
  const abort = new AbortController()
  const h = engineWith([fake], { readBlob: async () => (abort.abort(), new Uint8Array([1, 2, 3])) })
  const first = turnInput({ text: "look", signal: abort.signal })
  first.input.attachments = [{ sha256: "a".repeat(64), mime: "image/png", bytes: 3, name: "shot.png" } as any]
  expect(await h.engine.runTurn(first.input)).toEqual({ status: "ok" })
  expect(fake.written.filter((message) => message.type === "user")).toEqual([])
  h.engine.stop()
})

test("an image with a token in the text goes right after the token: text, image, text (without tokens, images first and the text last)", async () => {
  const placed = { sha256: "a".repeat(64), mime: "image/png", bytes: 3, name: "shot.png", label: "[Image #1]", at: "mira [Image #1]".length } as any
  const fake = fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); api.push(result()) } })
  const h = engineWith([fake], { readBlob: async () => new Uint8Array([1, 2, 3]) })
  const first = turnInput({ text: "mira [Image #1] y luego" })
  first.input.attachments = [placed]
  expect(await h.engine.runTurn(first.input)).toEqual({ status: "ok" })
  expect(fake.written.find((message) => message.type === "user").message.content).toEqual([
    { type: "text", text: "mira [Image #1]" },
    { type: "image", source: { type: "base64", media_type: "image/png", data: Buffer.from([1, 2, 3]).toString("base64") } },
    { type: "text", text: " y luego" },
  ])
  const loose = fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-2" }); api.push(result()) } })
  const other = engineWith([loose], { readBlob: async () => new Uint8Array([1, 2, 3]) })
  const second = turnInput({ text: "mira" })
  second.input.attachments = [{ ...placed, label: undefined, at: undefined }]
  await other.engine.runTurn(second.input)
  expect(loose.written.find((message) => message.type === "user").message.content.map((block: any) => block.type)).toEqual(["image", "text"])
  h.engine.stop()
  other.engine.stop()
})

test("a message that starts with a slash reaches Claude Code as text: its last character is a block of its own so no command runs, and the words stay whole", async () => {
  const fake = fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); api.push(result()) } })
  const h = engineWith([fake])
  const first = turnInput({ text: "/some-command no existe, abre los PRs ahora." })
  await h.engine.runTurn(first.input)
  const blocks = fake.written.find((message) => message.type === "user").message.content
  expect(blocks.map((block: any) => block.text).join("")).toBe("/some-command no existe, abre los PRs ahora.")
  expect(blocks.at(-1).text.startsWith("/")).toBe(false)
  expect(blocks.length).toBeGreaterThan(1)
  h.engine.stop()
})

test("a turn Claude Code answers with its own synthetic message shows that text, and a turn with no output says it ended without an answer", async () => {
  const own = fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); api.push({ type: "assistant", message: { id: "m1", model: "<synthetic>", content: [{ type: "text", text: "Reloaded: 2 plugins" }] } }); api.push(result()) } })
  const a = engineWith([own])
  const first = turnInput({ text: "hello" })
  await a.engine.runTurn(first.input)
  expect(first.events.filter((event) => event.type === "item.completed")).toContainEqual(expect.objectContaining({ text: "Reloaded: 2 plugins" }))
  const empty = fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-2" }); api.push({ ...result(), result: "Unknown command: /zz" }) } })
  const b = engineWith([empty])
  const second = turnInput({ text: "hello" })
  await b.engine.runTurn(second.input)
  expect(second.events.filter((event) => event.type === "item.completed")).toContainEqual(expect.objectContaining({ text: "Claude Code ended the turn without an answer: Unknown command: /zz" }))
  a.engine.stop()
  b.engine.stop()
})

test("Claude Code's own sub-agents are told about MendCode's tools through a SubagentStart hook; any other callback gets an empty answer", async () => {
  const fake = fakeClaude({ onUser(api) {
    api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
    api.push({ type: "control_request", request_id: "hook-1", request: { subtype: "hook_callback", callback_id: "mendcode-subagent-start", input: { hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "Explore" } } })
    api.push({ type: "control_request", request_id: "hook-2", request: { subtype: "hook_callback", callback_id: "someone-else", input: {} } })
    setTimeout(() => api.push(result()), 5)
  } })
  const h = engineWith([fake], { subagentContext: async () => "Use mcp__mendcode__graph_find first." })
  expect(await h.engine.runTurn(turnInput().input)).toEqual({ status: "ok" })
  expect(fake.written[0]).toMatchObject({ type: "control_request", request: { subtype: "initialize", hooks: { SubagentStart: [{ hookCallbackIds: ["mendcode-subagent-start"] }] } } })
  const answers = fake.written.filter((message) => message.type === "control_response")
  expect(answers).toContainEqual({ type: "control_response", response: { subtype: "success", request_id: "hook-1", response: { hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext: "Use mcp__mendcode__graph_find first." } } } })
  expect(answers).toContainEqual({ type: "control_response", response: { subtype: "success", request_id: "hook-2", response: {} } })
  h.engine.stop()
})

test("the reply language reaches Claude Code once per message through a UserPromptSubmit hook, never in the message itself", async () => {
  const fake = fakeClaude({ onUser(api) {
    api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
    api.push({ type: "control_request", request_id: "hook-1", request: { subtype: "hook_callback", callback_id: "mendcode-reply-language", input: { hook_event_name: "UserPromptSubmit", prompt: "arregla el test que falla, por favor" } } })
    setTimeout(() => api.push(result()), 5)
  } })
  const asked: Array<[string, string]> = []
  const h = engineWith([fake], { replyLanguage: async (sessionId: string, text: string) => (asked.push([sessionId, text]), "Reply in Spanish, the language of the user's latest message.") })
  const turn = turnInput({ text: "arregla el test que falla, por favor" })
  expect(await h.engine.runTurn(turn.input)).toEqual({ status: "ok" })
  expect(fake.written[0]).toMatchObject({ type: "control_request", request: { subtype: "initialize", hooks: { UserPromptSubmit: [{ hookCallbackIds: ["mendcode-reply-language"] }] } } })
  expect(asked).toEqual([[turn.input.sessionId, "arregla el test que falla, por favor"]])
  const answers = fake.written.filter((message) => message.type === "control_response" && message.response.request_id === "hook-1")
  expect(answers).toEqual([{ type: "control_response", response: { subtype: "success", request_id: "hook-1", response: { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "Reply in Spanish, the language of the user's latest message." } } } }])
  expect(JSON.stringify(fake.written.filter((message) => message.type === "user"))).not.toContain("Reply in")
  // Without the option no hook is registered: Claude Code is not asked a question per message for nothing.
  const plain = fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-2" }); api.push(result()) } })
  const other = engineWith([plain])
  await other.engine.runTurn(turnInput().input)
  expect(JSON.stringify(plain.written[0])).not.toContain("UserPromptSubmit")
  h.engine.stop()
  other.engine.stop()
})

test("the reply language holds beyond the user's own messages: a standing rule in the system text, a MendCode notice judged as no language, a /compact summary in the user's language", async () => {
  const notice = "The pull request has new commits. Check the review again."
  const fake = fakeClaude({ onUser(api, content) {
    const text = content.map((part: any) => part.text ?? "").join("")
    api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
    api.push({ type: "control_request", request_id: `hook-${text.length}`, request: { subtype: "hook_callback", callback_id: "mendcode-reply-language", input: { hook_event_name: "UserPromptSubmit", prompt: text } } })
    setTimeout(() => api.push(result()), 5)
  } })
  const asked: string[] = []
  const h = engineWith([fake], { replyLanguage: async (_sessionId: string, text: string) => (asked.push(text), "Reply in Spanish.") })
  const first = turnInput({ text: "arregla el test que falla" })
  expect(await h.engine.runTurn(first.input)).toEqual({ status: "ok" })
  expect(h.spawned[0]!.args.join("\n")).toContain("always reply in the language of the user's own messages")
  const wake = turnInput({ sessionId: first.input.sessionId, text: notice })
  expect(await h.engine.runTurn({ ...wake.input, authority: { sourceId: "item-notice", text: notice, synthetic: true } })).toEqual({ status: "ok" })
  await h.engine.compact({ sessionId: first.input.sessionId, turnId: ids("turn"), signal: new AbortController().signal, newItemId: () => ids("item"), emit: () => {} })
  const compactText = fake.written.filter((message) => message.type === "user").map((message) => JSON.stringify(message.message.content)).at(-1)
  expect(compactText).toContain("/compact Write the summary in the user's language. Reply in Spanish.")
  // The user's words are judged; the notice and the /compact line are not taken for the user's language.
  expect(asked).toEqual(["arregla el test que falla", "", "", ""])
  // An agent's English instructions in front of the message are not the user's words either.
  const agent = turnInput({ sessionId: first.input.sessionId, text: "You review the code and report what is wrong with it.\n\nrevisa el pago" })
  await h.engine.runTurn({ ...agent.input, authority: { sourceId: "item-agent", text: "revisa el pago" } })
  expect(asked.at(-1)).toBe("revisa el pago")
  // A message that is only a paste is judged by the paste, not by its label.
  const pasted = turnInput({ sessionId: first.input.sessionId, text: "[Pasted Content 9000 chars]\n<pasted>\nrevisa el disco\n</pasted>\n" })
  await h.engine.runTurn({ ...pasted.input, authority: { sourceId: "item-paste", text: "[Pasted Content 9000 chars]", pasted: "revisa el disco" } })
  expect(asked.at(-1)).toBe("revisa el disco")
  h.engine.stop()
})

test("a notice written into a running turn is no language of the user's, and a message of theirs written there is", async () => {
  const notice = "Internal notification. A session you started is blocked waiting for the user's approval."
  const queued = [{ text: notice, attachments: [], authority: { sourceId: "n", text: notice, synthetic: true } }, { text: "Background command ended and the output is there", attachments: [] }, { text: "You review the code.\n\nahora el pago", attachments: [], authority: { sourceId: "u", text: "[Pasted Content 9000 chars]", pasted: "ahora el pago" } }]
  let hooks = 0
  let written = 0
  const fake = fakeClaude({
    onUser(api, content) {
      const text = content.map((part: any) => part.text ?? "").join("")
      const uuid = fake.written.at(-1).uuid
      api.push({ type: "control_request", request_id: `hook-${++hooks}`, request: { subtype: "hook_callback", callback_id: "mendcode-reply-language", input: { hook_event_name: "UserPromptSubmit", prompt: text } } })
      api.push({ type: "command_lifecycle", command_uuid: uuid, state: "started" })
      if (++written === 1) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        streamTool(api, 0, "toolu_1", "Bash", { command: "ls" })
        api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "" }] } })
      }
      if (written === 4) setTimeout(() => { streamText(api, 0, "listo"); api.push(result()) }, 5)
    },
  })
  const asked: string[] = []
  const h = engineWith([fake], { replyLanguage: async (_sessionId: string, text: string) => (asked.push(text), "Reply in Spanish.") })
  const turn = turnInput({ text: "revisa el disco" })
  turn.input.takeQueued = async () => queued.shift()
  expect(await h.engine.runTurn(turn.input)).toEqual({ status: "ok" })
  expect(asked).toEqual(["revisa el disco", "", "", "ahora el pago"])
  h.engine.stop()
})

test("a message written into a running turn that Claude Code drops leaves nothing to judge the next one by", async () => {
  const said = (text: string) => ({ text, attachments: [], authority: { sourceId: "u", text } })
  const queued = [said("thanks"), said("dile thanks y sube el cambio")]
  let written = 0
  const fake = fakeClaude({
    onUser(api, content) {
      const uuid = fake.written.at(-1).uuid
      // The second message is dropped: done without a start, and no hook asks about it.
      if (++written === 2) return void api.push({ type: "command_lifecycle", command_uuid: uuid, state: "completed" })
      api.push({ type: "control_request", request_id: `hook-${written}`, request: { subtype: "hook_callback", callback_id: "mendcode-reply-language", input: { hook_event_name: "UserPromptSubmit", prompt: content.map((part: any) => part.text ?? "").join("") } } })
      api.push({ type: "command_lifecycle", command_uuid: uuid, state: "started" })
      if (written === 1) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        streamTool(api, 0, "toolu_1", "Bash", { command: "ls" })
        api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "" }] } })
      } else setTimeout(() => { streamText(api, 0, "listo"); api.push(result()) }, 5)
    },
  })
  const asked: string[] = []
  const h = engineWith([fake], { replyLanguage: async (_sessionId: string, text: string) => (asked.push(text), "Reply in Spanish.") })
  const turn = turnInput({ text: "revisa el disco" })
  turn.input.takeQueued = async () => queued.shift()
  expect(await h.engine.runTurn(turn.input)).toEqual({ status: "ok" })
  expect(asked).toEqual(["revisa el disco", "dile thanks y sube el cambio"])
  h.engine.stop()
})

test("One tree hears Bash output and file writes through a PostToolUse hook, and its line goes back as that call's context", async () => {
  const fake = fakeClaude({ onUser(api) {
    api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
    api.push({ type: "control_request", request_id: "hook-1", request: { subtype: "hook_callback", callback_id: "mendcode-one-tree", input: { hook_event_name: "PostToolUse", cwd: "/repo", tool_name: "Bash", tool_input: { command: "git status --short" }, tool_response: { stdout: " M apps/art.ts", stderr: "" } } } })
    api.push({ type: "control_request", request_id: "hook-2", request: { subtype: "hook_callback", callback_id: "mendcode-one-tree", input: { hook_event_name: "PostToolUse", cwd: "/repo", tool_name: "Edit", tool_input: { file_path: "/repo/docs/a.md" }, tool_response: { filePath: "/repo/docs/a.md" } } } })
    // One of Claude Code's own sub-agents: a writer of its own, so the main thread is told about its files.
    api.push({ type: "control_request", request_id: "hook-3", request: { subtype: "hook_callback", callback_id: "mendcode-one-tree", input: { hook_event_name: "PostToolUse", cwd: "/repo", agent_id: "astra-4", tool_name: "Write", tool_input: { file_path: "/repo/b.ts" }, tool_response: {} } } })
    setTimeout(() => api.push(result()), 5)
  } })
  const heard: Array<{ written: string[]; output: string; cwd: string }> = []
  const writers: string[] = []
  const h = engineWith([fake], { oneTree: ({ sessionId, written, output, cwd }: { sessionId: string; written: string[]; output: string; cwd: string }) => (writers.push(sessionId), heard.push({ written, output, cwd }), output.includes("apps/art.ts") ? "[one tree] apps/art.ts is «Pets»'s" : undefined) })
  expect(await h.engine.runTurn(turnInput().input)).toEqual({ status: "ok" })
  expect(fake.written[0]).toMatchObject({ type: "control_request", request: { subtype: "initialize", hooks: { PostToolUse: [{ matcher: "Bash|Edit|Write|MultiEdit|NotebookEdit", hookCallbackIds: ["mendcode-one-tree"] }] } } })
  expect(heard).toEqual([{ written: [], output: " M apps/art.ts\n", cwd: "/repo" }, { written: ["/repo/docs/a.md"], output: "", cwd: "/repo" }, { written: ["/repo/b.ts"], output: "", cwd: "/repo" }])
  expect(writers[2]).toBe(`${writers[0]}#astra-4`)
  const answers = fake.written.filter((message) => message.type === "control_response")
  expect(answers).toContainEqual({ type: "control_response", response: { subtype: "success", request_id: "hook-1", response: { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "[one tree] apps/art.ts is «Pets»'s" } } } })
  expect(answers).toContainEqual({ type: "control_response", response: { subtype: "success", request_id: "hook-2", response: {} } })
  h.engine.stop()
})

test("overlap notes: a Bash or edit call starts on PreToolUse and ends on PostToolUse, whose line goes back as context; a refused edit is denied", async () => {
  const hook = (id: string, callback: string, input: Record<string, unknown>) => ({ type: "control_request", request_id: id, request: { subtype: "hook_callback", callback_id: callback, input: { cwd: "/repo", ...input } } })
  const fake = fakeClaude({ onUser(api) {
    api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
    api.push(hook("pre-1", "mendcode-overlap", { hook_event_name: "PreToolUse", tool_use_id: "tu-1", tool_name: "Bash", tool_input: { command: "git diff" } }))
    api.push(hook("pre-2", "mendcode-overlap", { hook_event_name: "PreToolUse", tool_use_id: "tu-2", agent_id: "astra-4", tool_name: "Edit", tool_input: { file_path: "/repo/a.ts" } }))
    setTimeout(() => api.push(hook("post-1", "mendcode-one-tree", { hook_event_name: "PostToolUse", tool_use_id: "tu-1", tool_name: "Bash", tool_input: { command: "git diff" }, tool_response: { stdout: "diff --git a/a.ts b/a.ts", stderr: "" } })), 2)
    setTimeout(() => api.push(result()), 8)
  } })
  const begun: unknown[] = []
  const ended: string[] = []
  const h = engineWith([fake], { overlap: { begin: async (call: { tool: string; agent?: string }) => (begun.push(call), call.agent ? { refuse: "[overlap] Not applied: a.ts is being edited", end: async () => undefined } : { end: async (output?: string) => (ended.push(output ?? ""), { line: "[overlap] a.ts changed meanwhile", detail: [] }) }) } })
  expect(await h.engine.runTurn(turnInput().input)).toEqual({ status: "ok" })
  expect(fake.written[0].request.hooks.PreToolUse).toContainEqual({ matcher: "Bash|Edit|Write|MultiEdit|NotebookEdit", hookCallbackIds: ["mendcode-overlap"] })
  expect(begun).toMatchObject([{ cwd: "/repo", tool: "shell", command: "git diff" }, { cwd: "/repo", tool: "edit", agent: "astra-4", files: ["/repo/a.ts"] }])
  expect(ended).toEqual(["diff --git a/a.ts b/a.ts\n"])
  const answers = fake.written.filter((message) => message.type === "control_response")
  expect(answers).toContainEqual({ type: "control_response", response: { subtype: "success", request_id: "pre-2", response: { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "[overlap] Not applied: a.ts is being edited" } } } })
  expect(answers).toContainEqual({ type: "control_response", response: { subtype: "success", request_id: "post-1", response: { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "[overlap] a.ts changed meanwhile" } } } })
  h.engine.stop()
})

test("a chat that only thinks an idea through: every call is checked, also one an allow rule lets through unasked, and it starts and ends with a process of its own", async () => {
  const hook = (id: string, callback: string, tool_name: string) => ({ type: "control_request", request_id: id, request: { subtype: "hook_callback", callback_id: callback, input: { hook_event_name: "PreToolUse", cwd: "/repo", tool_use_id: id, tool_name, tool_input: { command: "touch a", file_path: "/repo/a.ts" } } } })
  const thinking = fakeClaude({ onUser(api) {
    for (const name of ["Read", "Bash", "Edit", "mcp__github__create_issue", "Agent", "ToolSearch", "AskUserQuestion", "mcp__mendcode__blueprint"]) api.push(hook(name, "mendcode-strict-read", name))
    api.push(hook("overlap", "mendcode-overlap", "Edit"))
    setTimeout(() => api.push(result()), 8)
  } })
  const before = fakeClaude({ onUser(api) { api.push(result()) } }), after = fakeClaude({ onUser(api) { api.push(result()) } })
  const h = engineWith([before, thinking, after], { ownTools: "mcp__mendcode__", overlap: { begin: async () => undefined } } as never)
  const sessionId = ids("session")
  await h.engine.runTurn(turnInput({ sessionId }).input)
  await h.engine.runTurn({ ...turnInput({ sessionId, mode: () => "plan" }).input, readOnlyRun: true, strictReadOnly: true })
  await h.engine.runTurn(turnInput({ sessionId }).input)
  expect(h.spawned).toHaveLength(3)
  expect(thinking.written[0].request.hooks.PreToolUse).toContainEqual({ matcher: ".*", hookCallbackIds: ["mendcode-strict-read"] })
  // Any other process hears only of the calls no other hook covers, so an ordinary turn does not wait for it on each read, shell or edit.
  for (const fake of [before, after]) {
    const matcher = new RegExp(fake.written[0].request.hooks.PreToolUse.find((entry: { hookCallbackIds: string[] }) => entry.hookCallbackIds.includes("mendcode-strict-read")).matcher)
    expect(["Read", "Grep", "Bash", "Edit", "TodoWrite", "ToolSearch", "mcp__mendcode__blueprint", "Agent", "Skill", "mcp__github__create_issue", "ReadMcpResource"].filter((name) => matcher.test(name))).toEqual(["Agent", "Skill", "mcp__github__create_issue", "ReadMcpResource"])
  }
  const denied = thinking.written.filter((message) => message.type === "control_response" && message.response.response?.hookSpecificOutput?.permissionDecision === "deny").map((message) => message.response.request_id)
  expect(denied).toEqual(["Bash", "Edit", "mcp__github__create_issue", "Agent", "overlap"])
  h.engine.stop()
})

test("a process kept alive by background work still refuses every tool that changes something once its chat only thinks", async () => {
  const names = ["Read", "Bash", "Agent", "mcp__github__create_issue"]
  let turns = 0
  const kept = fakeClaude({ onUser(api) {
    if (++turns === 1) api.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "b1", task_type: "local_bash", description: "Run dashboard dev server" }] })
    // Claude Code asks only the hooks whose matcher fits, as registered when the process started.
    for (const tool_name of names) for (const { matcher, hookCallbackIds } of kept.written[0].request.hooks.PreToolUse) if (new RegExp(`^(?:${matcher})$`).test(tool_name)) api.push({ type: "control_request", request_id: `${turns}-${tool_name}`, request: { subtype: "hook_callback", callback_id: hookCallbackIds[0], input: { hook_event_name: "PreToolUse", cwd: "/repo", tool_use_id: `${turns}-${tool_name}`, tool_name, tool_input: {} } } })
    setTimeout(() => api.push(result()), 8)
  } })
  const h = engineWith([kept], { ownTools: "mcp__mendcode__" } as never)
  const sessionId = ids("session")
  await h.engine.runTurn(turnInput({ sessionId }).input)
  await h.engine.runTurn({ ...turnInput({ sessionId, mode: () => "plan" }).input, readOnlyRun: true, strictReadOnly: true })
  expect(h.spawned).toHaveLength(1)
  const denied = kept.written.filter((message) => message.type === "control_response" && message.response.response?.hookSpecificOutput?.permissionDecision === "deny").map((message) => message.response.request_id)
  expect(denied).toEqual(["2-Bash", "2-Agent", "2-mcp__github__create_issue"])
  h.engine.stop()
})

test("overlap notes: a failed edit, a sub-agent's too, ends with its error result, so the next try does not race it", async () => {
  const hook = (id: string, toolUseId: string) => ({ type: "control_request", request_id: id, request: { subtype: "hook_callback", callback_id: "mendcode-overlap", input: { cwd: "/repo", hook_event_name: "PreToolUse", tool_use_id: toolUseId, tool_name: "Edit", tool_input: { file_path: "/repo/a.ts" } } } })
  const failed = (toolUseId: string, parent?: string) => ({ type: "user", ...(parent ? { parent_tool_use_id: parent } : {}), message: { content: [{ type: "tool_result", tool_use_id: toolUseId, is_error: true, content: "old text not found" }] } })
  const ended: string[] = []
  let before: string[] = []
  const fake = fakeClaude({ onUser(api) {
    api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
    api.push(hook("pre-1", "tu-1"))
    api.push(hook("pre-2", "tu-2"))
    setTimeout(() => { api.push(failed("tu-1")); api.push(failed("tu-2", "toolu-agent")) }, 4)
    setTimeout(() => { before = [...ended]; api.push(result()) }, 12)
  } })
  let calls = 0
  const h = engineWith([fake], { overlap: { begin: async () => { const name = `call ${++calls}`; return { end: async (_output?: string, ok?: boolean) => { ended.push(`${name} ${ok}`); return undefined } } } } })
  expect(await h.engine.runTurn(turnInput().input)).toEqual({ status: "ok" })
  expect(before).toEqual(["call 1 false", "call 2 false"])
  h.engine.stop()
})

test("a Grep or a Bash grep gets the code graph's answer through a PostToolUse hook, a sub-agent's too, and the search's own result is not touched", async () => {
  const search = (id: string, tool: string, input: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ type: "control_request", request_id: id, request: { subtype: "hook_callback", callback_id: "mendcode-graph-search", input: { hook_event_name: "PostToolUse", cwd: "/repo", tool_name: tool, tool_input: input, tool_response: { stdout: "src/b.ts:1:export function helper() {", stderr: "" }, ...extra } } })
  const fake = fakeClaude({ onUser(api) {
    api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
    streamTool(api, 0, "toolu_1", "Bash", { command: "grep -rn helper src" })
    api.push(search("hook-1", "Bash", { command: "grep -rn helper src" }, { tool_use_id: "toolu_1" }))
    api.push(search("hook-2", "Grep", { pattern: "helper", path: "packages/core" }))
    // One of Claude Code's own sub-agents: its searches reach the same hook, in the directory it works in.
    api.push(search("hook-3", "Bash", { command: "rg -n helper" }, { agent_id: "explore-1", cwd: "/repo/packages" }))
    api.push(search("hook-4", "Bash", { command: "ls -la" }))
    api.push(search("hook-5", "Bash", { command: "grep -rn helper src", run_in_background: true }))
    setTimeout(() => {
      api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "src/b.ts:1:export function helper() {", is_error: false }] }, parent_tool_use_id: null })
      api.push(result())
    }, 20)
  } })
  const asked: Array<{ cwd: string; command?: string; pattern?: string }> = []
  const block = "[code graph] Where the searched names are declared and who calls them (graph_find and graph_callers give more):\nhelper  function  src/b.ts:1  export  1 caller"
  const h = engineWith([fake], { searchHint: async (input: { cwd: string; command?: string; pattern?: string }) => (asked.push(input), input.command === "ls -la" ? undefined : { text: block, identifiers: 1 }) })
  const { input, events } = turnInput()
  expect(await h.engine.runTurn(input)).toEqual({ status: "ok" })
  expect(fake.written[0].request.hooks.PostToolUse).toEqual([{ matcher: "Grep|Bash", hookCallbackIds: ["mendcode-graph-search"] }])
  expect(asked).toEqual([{ cwd: "/repo", command: "grep -rn helper src" }, { cwd: "/repo/packages/core", pattern: "helper" }, { cwd: "/repo/packages", command: "rg -n helper" }, { cwd: "/repo", command: "ls -la" }])
  const answers = fake.written.filter((message) => message.type === "control_response")
  for (const id of ["hook-1", "hook-2", "hook-3"]) expect(answers).toContainEqual({ type: "control_response", response: { subtype: "success", request_id: id, response: { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: block } } } })
  // No answer, and a background command, add nothing: the hook is still answered so Claude Code never waits.
  for (const id of ["hook-4", "hook-5"]) expect(answers).toContainEqual({ type: "control_response", response: { subtype: "success", request_id: id, response: {} } })
  // The card shows what the search printed, and its meta counts the block (docs/code-graph.md, "Measure it").
  const done = events.find((event) => event.type === "item.completed" && event.meta?.graphHint !== undefined)
  expect(done).toMatchObject({ status: "ok", text: "src/b.ts:1:export function helper() {", meta: { graphHint: 1 } })
  h.engine.stop()
})

test("One tree and the graph's search answer each register their own PostToolUse matcher", async () => {
  const fake = fakeClaude({ onUser(api) {
    api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
    setTimeout(() => api.push(result()), 5)
  } })
  const h = engineWith([fake], { oneTree: () => undefined, searchHint: async () => undefined })
  expect(await h.engine.runTurn(turnInput().input)).toEqual({ status: "ok" })
  expect(fake.written[0].request.hooks.PostToolUse).toEqual([{ matcher: "Bash|Edit|Write|MultiEdit|NotebookEdit", hookCallbackIds: ["mendcode-one-tree"] }, { matcher: "Grep|Bash", hookCallbackIds: ["mendcode-graph-search"] }])
  h.engine.stop()
})

test("Claude Code's own sub-agents are refused the advisor, workflows and MendCode's sub-agent tools; the main agent is not", async () => {
  const call = (id: string, tool: string, agent?: string) => ({ type: "control_request", request_id: id, request: { subtype: "hook_callback", callback_id: "mendcode-subagent-tools", input: { hook_event_name: "PreToolUse", tool_name: tool, tool_input: {}, ...(agent ? { agent_id: agent } : {}) } } })
  const fake = fakeClaude({ onUser(api) {
    api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
    api.push(call("hook-1", "mcp__mendcode__advisor", "a1"))
    api.push(call("hook-2", "mcp__mendcode_threads__delegate_task", "a1"))
    api.push(call("hook-3", "mcp__mendcode__advisor"))
    setTimeout(() => api.push(result()), 5)
  } })
  const h = engineWith([fake])
  expect(await h.engine.runTurn(turnInput().input)).toEqual({ status: "ok" })
  const matcher = new RegExp(`^(${fake.written[0].request.hooks.PreToolUse[0].matcher})$`)
  for (const name of ["mcp__mendcode__advisor", "mcp__mendcode__workflow_start", "mcp__mendcode_threads__delegate_task", "mcp__mendcode__loop"]) expect(matcher.test(name)).toBe(true)
  for (const name of ["mcp__mendcode__graph_find", "mcp__mendcode__webfetch", "Bash"]) expect(matcher.test(name)).toBe(false)
  const answers = fake.written.filter((message) => message.type === "control_response")
  for (const id of ["hook-1", "hook-2"]) expect(answers).toContainEqual({ type: "control_response", response: { subtype: "success", request_id: id, response: { hookSpecificOutput: expect.objectContaining({ hookEventName: "PreToolUse", permissionDecision: "deny" }) } } })
  expect(answers).toContainEqual({ type: "control_response", response: { subtype: "success", request_id: "hook-3", response: {} } })
  h.engine.stop()
})

test("Claude Code's own sub-agents read other chats, and never write to, start, stop or wait for one", () => {
  const answer = (action?: string) => subagentToolAnswer({ agent_id: "a1", tool_name: "mcp__mendcode__threads", ...(action ? { tool_input: { action } } : {}) })
  for (const action of ["list", "stats", "read", "search"]) expect(answer(action)).toEqual({})
  for (const action of ["message", "start", "interrupt", "merge_back", "wait", "notes", undefined]) expect(answer(action).hookSpecificOutput).toMatchObject({ permissionDecision: "deny" })
  expect(subagentToolAnswer({ agent_id: "a1", tool_name: "mcp__mendcode_threads__thread_message", tool_input: { action: "read" } }).hookSpecificOutput).toMatchObject({ permissionDecision: "deny" })
})

/** A scripted stand-in for one `claude` process: `onUser` / `onControl` answer what MendCode writes. */
function fakeClaude(script: { pid?: number; onUser?(api: FakeApi, content: any[]): void; onControl?(api: FakeApi, request: any): unknown } = {}) {
  const queue: string[] = []
  let wake: (() => void) | undefined
  let exitResolve!: (code: number) => void
  const exited = new Promise<number>((resolve) => (exitResolve = resolve))
  let done = false
  const written: any[] = []
  const permissionAnswers = new Map<string, (value: any) => void>()
  let stderr = ""
  const api = {
    push(message: unknown) {
      queue.push(JSON.stringify(message))
      wake?.()
    },
    ask(request: Record<string, unknown>): Promise<any> {
      const requestId = `perm-${permissionAnswers.size + 1}-${Math.random()}`
      return new Promise((resolve) => {
        permissionAnswers.set(requestId, resolve)
        api.push({ type: "control_request", request_id: requestId, request: { subtype: "can_use_tool", tool_use_id: "toolu_x", ...request } })
      })
    },
    exit(tail = "") {
      stderr = tail
      done = true
      wake?.()
      exitResolve(1)
    },
  }
  const transport: ClaudeTransport = {
    write(line) {
      const message = JSON.parse(line)
      written.push(message)
      if (message.type === "control_request") {
        const answer = script.onControl ? script.onControl(api, message.request) : {}
        if (answer !== null) api.push({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: answer ?? {} } })
      } else if (message.type === "control_response") permissionAnswers.get(message.response.request_id)?.(message.response.response)
      else if (message.type === "user") queueMicrotask(() => script.onUser?.(api, message.message.content))
    },
    lines: (async function* () {
      while (!done || queue.length) {
        if (queue.length) yield queue.shift()!
        else await new Promise<void>((resolve) => (wake = resolve))
      }
    })(),
    close: () => api.exit(),
    exited,
    pid: script.pid,
    stderrTail: () => stderr,
  }
  return { transport, written, api }
}
type FakeApi = ReturnType<typeof fakeClaude>["api"]

const streamText = (api: FakeApi, index: number, text: string) => {
  api.push({ type: "stream_event", event: { type: "content_block_start", index, content_block: { type: "text", text: "" } }, parent_tool_use_id: null })
  for (const piece of text.match(/.{1,4}/g) ?? []) api.push({ type: "stream_event", event: { type: "content_block_delta", index, delta: { type: "text_delta", text: piece } }, parent_tool_use_id: null })
  api.push({ type: "stream_event", event: { type: "content_block_stop", index }, parent_tool_use_id: null })
}
const streamTool = (api: FakeApi, index: number, id: string, name: string, input: Record<string, unknown>) => {
  api.push({ type: "stream_event", event: { type: "content_block_start", index, content_block: { type: "tool_use", id, name, input: {} } }, parent_tool_use_id: null })
  const json = JSON.stringify(input)
  for (let i = 0; i < json.length; i += 7) api.push({ type: "stream_event", event: { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: json.slice(i, i + 7) } }, parent_tool_use_id: null })
  api.push({ type: "stream_event", event: { type: "content_block_stop", index }, parent_tool_use_id: null })
}
const result = (patch: Record<string, unknown> = {}) => ({
  type: "result",
  subtype: "success",
  is_error: false,
  terminal_reason: "completed",
  session_id: "cc-session-1",
  usage: { input_tokens: 18, cache_creation_input_tokens: 100, cache_read_input_tokens: 3000, output_tokens: 169, output_tokens_details: { thinking_tokens: 78 } },
  modelUsage: { "claude-haiku-4-5-20251001": {} },
  ...patch,
})

function turnInput(patch: { sessionId?: SessionId; mode?: () => PermissionMode; answer?: (request: EngineRequest) => EngineResolution | Promise<EngineResolution>; signal?: AbortSignal; text?: string } = {}) {
  const events: EngineEvent[] = []
  const asked: EngineRequest[] = []
  const modes: PermissionMode[] = []
  const input: TurnInput = {
    sessionId: patch.sessionId ?? ids("session"),
    turnId: ids("turn"),
    text: patch.text ?? "hello",
    attachments: [],
    signal: patch.signal ?? new AbortController().signal,
    newItemId: () => ids("item"),
    emit: (event) => void events.push(event),
    ask: async (request) => {
      asked.push(request)
      return (await patch.answer?.(request)) ?? { kind: "abandoned" }
    },
    permissionMode: patch.mode ?? (() => "ask"),
    setPermissionMode: (mode) => void modes.push(mode),
  }
  return { input, events, asked, modes }
}

function engineWith(fakes: Array<ReturnType<typeof fakeClaude>>, extra: Partial<Parameters<typeof createClaudeEngine>[0]> = {}) {
  const spawned: Array<{ args: string[]; cwd: string }> = []
  const quotas: GlobalEventDraft[] = []
  const bound = new Map<SessionId, string>()
  let model: { model?: string; effort?: "low" | "medium" | "high" } = { model: "haiku", effort: "low" }
  const engine = createClaudeEngine({
    cwdFor: () => "/work/app",
    modelFor: () => model,
    bindings: { get: (sessionId) => bound.get(sessionId), set: (sessionId, id) => void bound.set(sessionId, id) },
    onQuota: (quota) => void quotas.push(quota),
    transportFactory: (input) => {
      spawned.push(input)
      const fake = fakes[spawned.length - 1]
      if (!fake) throw new Error("spawn ENOENT claude")
      return fake.transport
    },
    ...extra,
  })
  return { engine, spawned, quotas, bound, setModel: (next: typeof model) => void (model = next) }
}

describe("claude engine turns", () => {
  test("a tool call and an answer stream as items; usage, quota and the Claude session id are recorded", async () => {
    const fake = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1", model: "claude-haiku-4-5-20251001", permissionMode: "default" })
        api.push({ type: "stream_event", event: { type: "message_start", message: { model: "claude-haiku-4-5-20251001" } }, parent_tool_use_id: null })
        api.push({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }, parent_tool_use_id: null })
        api.push({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "abc" } }, parent_tool_use_id: null })
        api.push({ type: "stream_event", event: { type: "content_block_stop", index: 0 }, parent_tool_use_id: null })
        streamTool(api, 1, "toolu_1", "Bash", { command: "cat note.txt", description: "Read it" })
        api.push({ type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "five_hour", unifiedWindows: { five_hour: { utilization: 0.07, resetsAt: 1790755200 }, seven_day: { utilization: 0.51, resetsAt: 1791046800 } } } })
        api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "hello from the capture", is_error: false }] }, parent_tool_use_id: null })
        streamText(api, 0, "hello from the capture")
        api.push(result())
      },
    })
    const { engine, spawned, quotas, bound } = engineWith([fake])
    const { input, events } = turnInput()
    expect(await engine.runTurn(input)).toEqual({ status: "ok" })

    expect(spawned[0]!.cwd).toBe("/work/app")
    expect(spawned[0]!.args).toEqual(expect.arrayContaining(["--input-format", "stream-json", "--permission-prompt-tool", "stdio", "--permission-mode", "default", "--model", "haiku", "--effort", "low", "--thinking-display", "summarized"]))
    expect(fake.written[0]).toMatchObject({ type: "control_request", request: { subtype: "initialize" } })
    expect(fake.written[1]).toMatchObject({ type: "user", message: { role: "user", content: [{ type: "text", text: "hello" }] } })

    const tool = events.find((event) => event.type === "item.started" && event.kind === "tool_call")
    expect(tool).toMatchObject({ meta: { tool: "shell: cat note.txt" } })
    expect(events).toContainEqual({ type: "item.completed", itemId: (tool as any).itemId, status: "ok", text: "hello from the capture" })
    // A thinking block without text is still an item (the working row says "Thinking..."); it ends with no text, so the transcript draws no card.
    const thought = events.find((event) => event.type === "item.started" && event.kind === "reasoning") as any
    expect(events.indexOf(thought)).toBeLessThan(events.indexOf(tool!))
    expect(events).toContainEqual({ type: "item.completed", itemId: thought.itemId, status: "ok", text: "" })
    expect(events.some((event) => event.type === "item.delta" && event.itemId === thought.itemId)).toBe(false)
    const text =events.find((event) => event.type === "item.started" && event.kind === "agent_message") as any
    expect(events.filter((event) => event.type === "item.delta" && event.itemId === text.itemId).map((event: any) => event.text).join("")).toBe("hello from the capture")
    expect(events).toContainEqual({ type: "item.completed", itemId: text.itemId, status: "ok", text: "hello from the capture" })
    expect(events).toContainEqual({ type: "usage", provider: "claude", model: "claude-haiku-4-5-20251001", input: 18, output: 169, reasoning: 78, cacheRead: 3000, cacheWrite: 100 })

    expect(quotas).toEqual([
      {
        type: "quota.snapshot",
        provider: "claude",
        windows: [
          { id: "five_hour", label: "5h", usedPercent: 7, resetsAt: 1790755200000, windowMinutes: 300 },
          { id: "seven_day", label: "7d", usedPercent: 51, resetsAt: 1791046800000, windowMinutes: 10080 },
        ],
        status: "allowed",
        fetchedAt: expect.any(Number),
        source: "claude code rate_limit_event",
      },
    ])
    expect([...bound.values()]).toEqual(["cc-session-1"])
    engine.stop()
  })

  /** One main-thread model call as Claude Code streams it: message_start carries the prompt, message_delta the cumulative output, and a whole `assistant` message repeats both. */
  const modelCall = (api: FakeApi, call: { id: string; input: number; cacheRead: number; cacheWrite: number; output: number; parent?: string; tool?: boolean }) => {
    const parent = call.parent ?? null
    api.push({ type: "stream_event", event: { type: "message_start", message: { id: call.id, model: "claude-opus-4-8", usage: { input_tokens: call.input, cache_read_input_tokens: call.cacheRead, cache_creation_input_tokens: call.cacheWrite, output_tokens: 1 } } }, parent_tool_use_id: parent })
    if (call.tool) streamTool(api, 0, `toolu_${call.id}`, "Bash", { command: "ls" })
    else streamText(api, 0, "done")
    api.push({ type: "stream_event", event: { type: "message_delta", delta: { stop_reason: call.tool ? "tool_use" : "end_turn" }, usage: { output_tokens: call.output } }, parent_tool_use_id: parent })
    api.push({ type: "stream_event", event: { type: "message_stop" }, parent_tool_use_id: parent })
    api.push({ type: "assistant", message: { id: call.id, role: "assistant", usage: { input_tokens: call.input, cache_read_input_tokens: call.cacheRead, cache_creation_input_tokens: call.cacheWrite, output_tokens: call.output }, content: [] }, parent_tool_use_id: parent })
    if (call.tool) api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_${call.id}`, content: "ok", is_error: false }] }, parent_tool_use_id: parent })
  }
  for (const scenario of ["normal", "bridge", "below", "background", "failed", "off", "already packed"] as const) test(`turn-end compaction: ${scenario}`, async () => {
    const sent: string[] = []
    let window = 483_000
    const transport = () => fakeClaude({ onUser(api, content) {
      const text = content.map((part: { text?: string }) => part.text ?? "").join("")
      sent.push(text)
      api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
      if (text.startsWith("/compact")) {
        if (scenario === "failed") return api.push(result({ subtype: "error_during_execution", is_error: true, errors: ["cannot compact"] }))
        api.push({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual", post_tokens: 9000 } })
      } else {
        modelCall(api, { id: "main", input: 2, cacheRead: scenario === "below" ? 300_000 : 410_000, cacheWrite: 0, output: 5 })
        modelCall(api, { id: "child", input: 1, cacheRead: 600_000, cacheWrite: 0, output: 7, parent: "agent" })
        if (scenario === "background") api.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "a1", task_type: "local_agent", description: "working" }] })
        if (scenario === "already packed") api.push({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto", post_tokens: 9000 } })
      }
      api.push(result())
    } })
    const fake = transport()
    const h = engineWith([fake, transport()], { compactPolicy: () => scenario === "off" ? undefined : { point: 400_000, window, auto: true } })
    const { input, events } = turnInput()
    const externalMcp = { args: [], cwd: "/work/app", scrub: (text: string) => text }
    expect(await h.engine.runTurn(scenario === "bridge" ? { ...input, externalMcp } : input)).toEqual({ status: "ok" })
    expect(sent).toEqual(["hello"])
    if (scenario !== "off") expect(events.find((event) => event.type === "usage" && event.context !== undefined)).toMatchObject({ compactAt: 400_000 })
    const due = scenario === "normal" || scenario === "failed" || scenario === "bridge"
    expect(h.engine.needsCompaction(input.sessionId)).toBe(due)
    if (due) {
      window = 470_000
      const packed = await h.engine.compact(input)
      expect(packed.status).toBe("ok")
      if (scenario !== "failed") expect(packed).toMatchObject({ compacted: true })
      expect(sent).toEqual(["hello", "/compact"])
      expect(h.spawned).toHaveLength(scenario === "bridge" ? 2 : 1)
      if (scenario !== "bridge") {
        const messages = fake.written.filter((message) => message.type === "user")
        expect(messages[1]!.uuid).not.toBe(messages[0]!.uuid)
      }
      if (scenario === "failed") await h.engine.runTurn(turnInput({ sessionId: input.sessionId }).input)
      expect(h.engine.needsCompaction(input.sessionId)).toBe(false)
    }
    h.engine.stop()
  })

  test("turn-end compaction stays on the model the turn was given", async () => {
    const fake = fakeClaude({ onUser(api, content) {
      const text = content.map((part: { text?: string }) => part.text ?? "").join("")
      api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
      if (text.startsWith("/compact")) api.push({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual", post_tokens: 9000 } })
      else modelCall(api, { id: "main", input: 2, cacheRead: 410_000, cacheWrite: 0, output: 5 })
      api.push(result())
    } })
    const h = engineWith([fake], { modelFor: (_id: SessionId, override?: { model: string }) => ({ model: override ? "haiku" : "opus" }), compactPolicy: () => ({ point: 400_000, window: 483_000, auto: true }) })
    const { input } = turnInput()
    await h.engine.runTurn({ ...input, selection: { model: { model: "claude-haiku" } } })
    expect(h.engine.needsCompaction(input.sessionId)).toBe(true)
    expect(await h.engine.compact(input)).toMatchObject({ status: "ok", compacted: true })
    expect(h.spawned).toHaveLength(1)
    h.engine.stop()
  })

  /** A policy with 40k over the point, or over what the conversation holds when that is more, never past `hard`. */
  const roomy = (point: () => number, hard = 1_000_000) => (_id: SessionId, _model: unknown, _reported?: number, context?: number) => {
    const from = (tokens: number) => tokens + 40_000 <= hard - 35_000 ? tokens + 40_000 : undefined
    return { point: point(), window: (from(Math.max(point(), context ?? 0)) ?? from(point())!) + 33_000, auto: true }
  }
  const windowsOf = (h: ReturnType<typeof engineWith>) => h.spawned.map((start) => Number((start as { env?: Record<string, string> }).env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW))
  const chat = (sent: string[], tokens: () => number, compact?: "fails") => fakeClaude({ onUser(api, content) {
    const text = content.map((part: { text?: string }) => part.text ?? "").join("")
    sent.push(text)
    api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
    if (!text.startsWith("/compact")) modelCall(api, { id: `main-${sent.length}`, input: 2, cacheRead: tokens(), cacheWrite: 0, output: 5 })
    else if (compact === "fails") return api.push(result({ subtype: "error_during_execution", is_error: true, errors: ["cannot compact"] }))
    else api.push({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual", post_tokens: 9000 } })
    api.push(result())
  } })

  for (const bridge of [false, true]) test(`a message over the point after a model change is answered first and compacted after${bridge ? ", bridged" : ""}`, async () => {
    const sent: string[] = []
    let point = 400_000
    let model = "opus"
    const fakes = Array.from({ length: 5 }, () => chat(sent, () => 300_000))
    const h = engineWith(fakes, { modelFor: () => ({ model }), compactPolicy: roomy(() => point) })
    const { input } = turnInput()
    const turn = (id: SessionId) => {
      const next = turnInput({ sessionId: id }).input
      return bridge ? { ...next, externalMcp: { args: [], cwd: "/work/app", scrub: (text: string) => text } } : next
    }
    await h.engine.runTurn(turn(input.sessionId))
    expect(h.engine.needsCompaction(input.sessionId)).toBe(false)
    point = 160_000
    model = "sonnet"
    const second = turn(input.sessionId)
    expect(await h.engine.runTurn(second)).toEqual({ status: "ok" })
    // The process has room for the 300k already there; the turn ran with no compaction before it.
    expect(windowsOf(h)[1]).toBeGreaterThan(300_000 + 33_000)
    expect(sent).toEqual(["hello", "hello"])
    expect(h.engine.needsCompaction(input.sessionId)).toBe(true)
    expect(await h.engine.compact(second)).toMatchObject({ status: "ok", compacted: true })
    expect(h.engine.needsCompaction(input.sessionId)).toBe(false)
    h.engine.stop()
  })

  test("a live process about to compact starts again with room, and one with no safe room is left as it is", async () => {
    for (const hard of [1_000_000, 480_000]) {
      const sent: string[] = []
      const h = engineWith([chat(sent, () => 436_000), chat(sent, () => 436_000)], { compactPolicy: roomy(() => 400_000, hard) })
      const { input } = turnInput()
      await h.engine.runTurn(input)
      await h.engine.runTurn(turnInput({ sessionId: input.sessionId }).input)
      expect(windowsOf(h)).toEqual(hard === 1_000_000 ? [473_000, 509_007] : [473_000])
      expect(h.engine.needsCompaction(input.sessionId)).toBe(true)
      h.engine.stop()
    }
  })

  test("after a restart the recorded context gives the process its room; a session that could not compact gets none", async () => {
    const sent: string[] = []
    const h = engineWith([chat(sent, () => 300_000, "fails"), chat(sent, () => 300_000)], { modelFor: () => ({ model: "opus" }), compactPolicy: roomy(() => 160_000), lastContext: () => 300_000 })
    const { input } = turnInput()
    await h.engine.runTurn(input)
    expect(windowsOf(h)).toEqual([373_000])
    expect(h.engine.needsCompaction(input.sessionId)).toBe(true)
    await h.engine.compact(input)
    h.engine.stop()
    await h.engine.runTurn(turnInput({ sessionId: input.sessionId }).input)
    expect(windowsOf(h)).toEqual([373_000, 233_000])
    h.engine.stop()
  })

  test("a live process with extra room starts again with its own window once it could not compact, one time", async () => {
    const sent: string[] = []
    const h = engineWith([chat(sent, () => 300_000, "fails"), chat(sent, () => 300_000), chat(sent, () => 300_000)], { modelFor: () => ({ model: "opus" }), compactPolicy: roomy(() => 160_000), lastContext: () => 300_000 })
    const { input } = turnInput()
    await h.engine.runTurn(input)
    expect(h.engine.needsCompaction(input.sessionId)).toBe(true)
    await h.engine.compact(input)
    for (let i = 0; i < 2; i++) await h.engine.runTurn(turnInput({ sessionId: input.sessionId }).input)
    expect(windowsOf(h)).toEqual([373_000, 233_000])
    h.engine.stop()
  })

  test("a turn that compacted and filled up again is compacted when it ends", async () => {
    const fake = fakeClaude({ onUser(api) {
      api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
      modelCall(api, { id: "one", input: 2, cacheRead: 430_000, cacheWrite: 0, output: 5, tool: true })
      api.push({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto", post_tokens: 9000 } })
      modelCall(api, { id: "two", input: 2, cacheRead: 410_000, cacheWrite: 0, output: 5 })
      api.push(result())
    } })
    const h = engineWith([fake], { compactPolicy: roomy(() => 400_000) })
    const { input } = turnInput()
    await h.engine.runTurn(input)
    expect(h.engine.needsCompaction(input.sessionId)).toBe(true)
    h.engine.stop()
  })

  const longTurn = (windowTokens: number) => (api: FakeApi) => {
    api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
    modelCall(api, { id: "msg_1", input: 6, cacheRead: 40_000, cacheWrite: 2_000, output: 120, tool: true })
    // A sub-agent works for several calls with a big prompt of its own: none of it is the main thread's context.
    for (const n of [1, 2, 3]) modelCall(api, { id: `sub_${n}`, input: 4, cacheRead: 90_000, cacheWrite: 1_000, output: 200, parent: "toolu_msg_1" })
    modelCall(api, { id: "msg_2", input: 3, cacheRead: 43_000, cacheWrite: 500, output: 300, tool: true })
    modelCall(api, { id: "msg_3", input: 2, cacheRead: 43_500, cacheWrite: 300, output: 450 })
    // The result's usage and modelUsage are sums over every call of the turn, sub-agents included.
    api.push(result({ usage: { input_tokens: 15, cache_creation_input_tokens: 3_800, cache_read_input_tokens: 400_000, output_tokens: 1_470, output_tokens_details: { thinking_tokens: 0 } }, modelUsage: { "claude-opus-4-8": { contextWindow: windowTokens } } }))
  }

  test("each session's process is announced with its pid, and its end is reported once", async () => {
    const started: Array<[string, number]> = []
    let ended = 0
    const fake = fakeClaude({ pid: 4242, onUser(api) { api.push(result()) } })
    const { engine } = engineWith([fake], { onProcess: (sessionId, pid) => { started.push([sessionId, pid]); return () => void ended++ } })
    const { input } = turnInput()
    expect(await engine.runTurn(input)).toEqual({ status: "ok" })
    expect(started).toEqual([[input.sessionId, 4242]])
    expect(ended).toBe(0)
    fake.api.exit()
    await fake.transport.exited
    await Promise.resolve()
    expect(ended).toBe(1)
    engine.stop()
  })

  test("a transport without a pid announces nothing", async () => {
    let announced = 0
    const { engine } = engineWith([fakeClaude({ onUser(api) { api.push(result()) } })], { onProcess: () => void announced++ })
    expect(await engine.runTurn(turnInput().input)).toEqual({ status: "ok" })
    expect(announced).toBe(0)
    engine.stop()
  })

  test("context after a multi-call turn is the last main-thread call's prompt, never the turn's cumulative usage; the usage totals stay the true sums", async () => {
    const { engine } = engineWith([fakeClaude({ onUser: longTurn(200_000) })])
    const { input, events } = turnInput()
    expect(await engine.runTurn(input)).toEqual({ status: "ok" })
    const usage = events.filter((event) => event.type === "usage")
    expect(usage).toHaveLength(1)
    expect(usage[0]).toMatchObject({ provider: "claude", model: "claude-opus-4-8", input: 15, cacheWrite: 3_800, cacheRead: 400_000, output: 1_470 })
    // msg_3: 2 + 43_500 + 300 prompt, plus the 450 tokens it answered with.
    expect(usage[0]).toMatchObject({ context: 2 + 43_500 + 300 + 450, contextWindow: 200_000 })
    expect(usage[0]).not.toHaveProperty("contextApprox")
    engine.stop()
  })

  test("after Claude Code compacts inside a turn the context is the first call after it, the compaction card says what the history became, and the 1M window is the one stated", async () => {
    const { engine } = engineWith([fakeClaude({ onUser(api) {
      api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
      modelCall(api, { id: "msg_1", input: 6, cacheRead: 880_000, cacheWrite: 20_000, output: 900, tool: true })
      api.push({ type: "system", subtype: "status", status: "compacting" })
      api.push({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto", pre_tokens: 900_000, post_tokens: 60_000 } })
      api.push({ type: "system", subtype: "status", status: null, compact_result: "success" })
      modelCall(api, { id: "msg_2", input: 4, cacheRead: 1_000, cacheWrite: 60_500, output: 700 })
      api.push(result({ usage: { input_tokens: 10, cache_creation_input_tokens: 80_500, cache_read_input_tokens: 881_000, output_tokens: 1_600, output_tokens_details: { thinking_tokens: 0 } }, modelUsage: { "claude-opus-5-5": { contextWindow: 1_000_000 } } }))
    } })])
    const { input, events } = turnInput()
    expect(await engine.runTurn(input)).toEqual({ status: "ok" })
    const usage = events.filter((event) => event.type === "usage")
    expect(usage).toHaveLength(1)
    expect(usage[0]).toMatchObject({ context: 4 + 1_000 + 60_500 + 700, contextWindow: 1_000_000, cacheRead: 881_000 })
    const card = events.find((event) => event.type === "item.started" && event.kind === "compaction") as Extract<EngineEvent, { type: "item.started" }>
    expect(events.find((event) => event.type === "item.completed" && event.itemId === card.itemId)).toMatchObject({ status: "ok", meta: { postTokens: 60_000 } })
    engine.stop()
  })

  test("a /compact turn states no context: its last call read the history it replaced, and the card carries what remains", async () => {
    const fake = fakeClaude({
      onUser(api, content) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        if (content.map((part: any) => part.text ?? "").join("").startsWith("/compact")) {
          modelCall(api, { id: "msg_c", input: 3, cacheRead: 280_000, cacheWrite: 6_000, output: 4_000 })
          api.push({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual", pre_tokens: 286_097, post_tokens: 9_800 } })
          api.push({ type: "user", isSynthetic: true, message: { role: "user", content: "This session is being continued from a previous conversation. Summary: x." }, parent_tool_use_id: null })
          api.push(result({ result: "", usage: { input_tokens: 3, cache_creation_input_tokens: 6_000, cache_read_input_tokens: 280_000, output_tokens: 4_000, output_tokens_details: { thinking_tokens: 0 } }, modelUsage: { "claude-opus-5-5": { contextWindow: 1_000_000 } } }))
        } else {
          streamText(api, 0, "ok")
          api.push(result())
        }
      },
    })
    const h = engineWith([fake])
    const first = turnInput({ mode: () => "full" })
    expect(await h.engine.runTurn(first.input)).toEqual({ status: "ok" })
    const events: EngineEvent[] = []
    expect(await h.engine.compact({ sessionId: first.input.sessionId, turnId: ids("turn"), signal: new AbortController().signal, newItemId: () => ids("item"), emit: (event) => void events.push(event) })).toEqual({ status: "ok", compacted: true })
    const usage = events.find((event) => event.type === "usage")
    expect(usage).toBeDefined()
    expect(usage).not.toHaveProperty("context")
    const card = events.find((event) => event.type === "item.started" && event.kind === "compaction") as Extract<EngineEvent, { type: "item.started" }>
    expect(events.find((event) => event.type === "item.completed" && event.itemId === card.itemId)).toMatchObject({ meta: { postTokens: 9_800 } })
    h.engine.stop()
  })

  test("a context the engine's own window cannot hold is clamped to that window and marked approximate", async () => {
    const { engine } = engineWith([fakeClaude({ onUser: longTurn(30_000) })])
    const { input, events } = turnInput()
    await engine.runTurn(input)
    expect(events.find((event) => event.type === "usage")).toMatchObject({ context: 30_000, contextWindow: 30_000, contextApprox: true })
    engine.stop()
  })

  test("a turn that ends without a result still records what its calls reported, once each, marked partial", async () => {
    const { engine } = engineWith([fakeClaude({ onUser: (api) => {
      api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
      modelCall(api, { id: "msg_1", input: 6, cacheRead: 40_000, cacheWrite: 2_000, output: 120, tool: true })
      modelCall(api, { id: "msg_2", input: 3, cacheRead: 43_000, cacheWrite: 500, output: 300 })
      api.exit("killed")
    } })])
    const { input, events } = turnInput()
    expect(await engine.runTurn(input)).toMatchObject({ status: "error", code: "claude_exited" })
    const usage = events.filter((event) => event.type === "usage")
    expect(usage).toEqual([{ type: "usage", provider: "claude", model: "claude-opus-4-8", input: 9, output: 420, reasoning: 0, cacheRead: 83_000, cacheWrite: 2_500, partial: true }])
    engine.stop()
  })

  test("a turn whose result reports usage sends only the result's totals, never the partial sums too", async () => {
    const { engine } = engineWith([fakeClaude({ onUser: longTurn(200_000) })])
    const { input, events } = turnInput()
    await engine.runTurn(input)
    expect(events.filter((event) => event.type === "usage").map((event) => "partial" in event)).toEqual([false])
    engine.stop()
  })

  test("the turn's output tokens are sent live as each call reports them, before the result; they never become a usage record", async () => {
    const { engine } = engineWith([fakeClaude({ onUser: longTurn(200_000) })])
    const { input, events } = turnInput()
    await engine.runTurn(input)
    // The recorded stream of `longTurn`: main-thread calls of 120, 300 and 450 output tokens (the sub-agent's calls are not on the main stream): the figure climbs call by call.
    const live = events.filter((event) => event.type === "usage.live").map((event) => (event as { output: number }).output)
    expect(live).toEqual([120, 420, 870])
    // Every live figure comes before the one usage record of the result.
    const usageAt = events.findIndex((event) => event.type === "usage")
    expect(events.map((event, at) => (event.type === "usage.live" ? at : -1)).filter((at) => at >= 0).every((at) => at < usageAt)).toBe(true)
    expect(events.filter((event) => event.type === "usage")).toHaveLength(1)
    engine.stop()
  })

  test("a call's placeholder output at message_start and its whole assistant message show nothing; only the message_delta figure does", async () => {
    const { engine } = engineWith([fakeClaude({ onUser: (api) => {
      api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
      api.push({ type: "stream_event", event: { type: "message_start", message: { id: "msg_a", model: "claude-opus-4-8", usage: { input_tokens: 5, cache_read_input_tokens: 1000, output_tokens: 1 } } }, parent_tool_use_id: null })
      streamText(api, 0, "hello there")
      api.push({ type: "assistant", message: { id: "msg_a", role: "assistant", usage: { input_tokens: 5, cache_read_input_tokens: 1000, output_tokens: 7 }, content: [] }, parent_tool_use_id: null })
      api.push({ type: "stream_event", event: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 42 } }, parent_tool_use_id: null })
      api.push({ type: "stream_event", event: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 42 } }, parent_tool_use_id: null })
      api.push(result())
    } })])
    const { input, events } = turnInput()
    await engine.runTurn(input)
    expect(events.filter((event) => event.type === "usage.live")).toEqual([{ type: "usage.live", output: 42 }])
    engine.stop()
  })

  test("thinking that streams no words sends Claude Code's thinking_tokens estimate for the call in flight; the call's end sends its exact count", async () => {
    // The frames as Claude Code 2.1.319 sent them for a Haiku call at high effort: a running estimate per thinking block, its increment beside it.
    const frame = (estimated: number, delta: number) => ({ type: "system", subtype: "thinking_tokens", estimated_tokens: estimated, estimated_tokens_delta: delta, session_id: "cc-session-1" })
    const { engine } = engineWith([fakeClaude({ onUser: (api) => {
      api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
      api.push({ type: "stream_event", event: { type: "message_start", message: { id: "msg_a", model: "claude-haiku-4-5", usage: { input_tokens: 2, output_tokens: 2 } } }, parent_tool_use_id: null })
      api.push({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } }, parent_tool_use_id: null })
      api.push(frame(50, 50))
      api.push({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "", estimated_tokens: 50 } }, parent_tool_use_id: null })
      api.push(frame(325, 275))
      api.push({ type: "stream_event", event: { type: "content_block_stop", index: 0 }, parent_tool_use_id: null })
      api.push({ type: "stream_event", event: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 470 } }, parent_tool_use_id: null })
      api.push({ type: "stream_event", event: { type: "message_start", message: { id: "msg_b", model: "claude-haiku-4-5", usage: { input_tokens: 2, output_tokens: 1 } } }, parent_tool_use_id: null })
      api.push(frame(30, 30))
      api.push({ type: "stream_event", event: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 0 } }, parent_tool_use_id: null })
      api.push(result())
      api.push(frame(99, 99))
    } })])
    const { input, events } = turnInput()
    await engine.runTurn(input)
    const live = events.filter((event) => event.type === "usage.thinking" || event.type === "usage.live")
    // The second call's count is the same sum: it is still sent once, so the estimate of that call ends with it. Nothing after the result.
    expect(live).toEqual([
      { type: "usage.thinking", tokens: 50 },
      { type: "usage.thinking", tokens: 325 },
      { type: "usage.live", output: 470 },
      { type: "usage.thinking", tokens: 30 },
      { type: "usage.live", output: 470 },
    ])
    engine.stop()
  })

  test("a turn with no main-thread call on the stream reports no context rather than the cumulative totals", async () => {
    const { engine } = engineWith([fakeClaude({ onUser: (api) => { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); api.push(result()) } })])
    const { input, events } = turnInput()
    await engine.runTurn(input)
    expect(events.find((event) => event.type === "usage")).not.toHaveProperty("context")
    engine.stop()
  })

  test("the process is reused between turns; a new model restarts it resuming the Claude session", async () => {
    const answer = (api: FakeApi) => {
      api.push({ type: "system", subtype: "init", session_id: "cc-7" })
      streamText(api, 0, "ok")
      api.push(result({ session_id: "cc-7" }))
    }
    const first = fakeClaude({ onUser: answer })
    const second = fakeClaude({ onUser: answer })
    const { engine, spawned, setModel } = engineWith([first, second])
    const sessionId = ids("session")
    await engine.runTurn(turnInput({ sessionId }).input)
    await engine.runTurn(turnInput({ sessionId }).input)
    expect(spawned).toHaveLength(1)
    setModel({ model: "opus", effort: "high" })
    await engine.runTurn(turnInput({ sessionId }).input)
    expect(spawned).toHaveLength(2)
    expect(spawned[1]!.args).toEqual(expect.arrayContaining(["--model", "opus", "--effort", "high", "--resume=cc-7"]))
    engine.stop()
  })

  test("claudeCacheTtl: the process gets Claude Code's two cache TTL variables only while the setting is on and the lifetime is 1h", async () => {
    const answer = (api: FakeApi) => {
      api.push({ type: "system", subtype: "init", session_id: "cc-ttl" })
      streamText(api, 0, "ok")
      api.push(result({ session_id: "cc-ttl" }))
    }
    const settings: { claudeCacheTtl?: boolean; promptCacheTtl?: "5m" | "1h" } = {}
    const { engine, spawned } = engineWith([fakeClaude({ onUser: answer }), fakeClaude({ onUser: answer }), fakeClaude({ onUser: answer })], { env: () => claudeCacheEnv(settings) })
    // Off (the default in every tier): the child inherits the daemon's environment untouched.
    settings.promptCacheTtl = "1h"
    await engine.runTurn(turnInput().input)
    expect(spawned[0]).toEqual({ args: spawned[0]!.args, cwd: "/work/app" })
    expect("env" in spawned[0]!).toBe(false)
    // On: read when the next process starts.
    settings.claudeCacheTtl = true
    await engine.runTurn(turnInput().input)
    expect((spawned[1] as { env?: Record<string, string> }).env).toEqual({ CLAUDE_CODE_PROMPT_CACHE_TTL: "1h", CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: "1h" })
    // On at 5m: nothing is passed, Claude Code keeps its own defaults.
    settings.promptCacheTtl = "5m"
    await engine.runTurn(turnInput().input)
    expect("env" in spawned[2]!).toBe(false)
    engine.stop()
  })

  test("usage states the compaction window the process was started with; a changed window restarts it at the next turn", async () => {
    const answer = (api: FakeApi) => {
      api.push({ type: "system", subtype: "init", session_id: "cc-compact" })
      streamText(api, 0, "ok")
      api.push(result({ session_id: "cc-compact", modelUsage: { "claude-sonnet-5": { contextWindow: 1_000_000 } } }))
    }
    let window = "200000"
    const { engine, spawned } = engineWith([fakeClaude({ onUser: answer }), fakeClaude({ onUser: answer })], { env: () => ({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: window }) })
    const first = turnInput()
    await engine.runTurn(first.input)
    expect(first.events.find((event) => event.type === "usage")).toMatchObject({ compactAt: 200_000, contextWindow: 1_000_000 })
    // The settings changed, but the live process still compacts at what it was started with.
    window = "475000"
    const second = turnInput({ sessionId: first.input.sessionId })
    await engine.runTurn(second.input)
    expect(spawned).toHaveLength(2)
    expect(second.events.find((event) => event.type === "usage")).toMatchObject({ compactAt: 475_000 })
    engine.stop()
  })

  test("compaction ahead: a process with a known window gets the hooks module and its points; classic mode or no window gets neither", async () => {
    const answer = (api: FakeApi) => {
      api.push({ type: "system", subtype: "init", session_id: "cc-ahead" })
      streamText(api, 0, "ok")
      api.push(result({ session_id: "cc-ahead" }))
    }
    const dir = mkdtempSync(path.join(tmpdir(), "mendcode-claude-ahead-engine-"))
    try {
      let mode: "ahead" | "classic" = "ahead"
      let window: string | undefined = "272000"
      const { engine, spawned } = engineWith([fakeClaude({ onUser: answer }), fakeClaude({ onUser: answer }), fakeClaude({ onUser: answer })], {
        compactPolicy: () => window ? { point: 239_000, window: 301_875, auto: true } : undefined,
        ahead: { dir, config: () => ({ mode }), prompt: () => "## Goal" },
      })
      const sessions = [0, 1, 2].map(() => turnInput())
      await engine.runTurn(sessions[0]!.input)
      const first = spawned[0] as { args: string[]; env?: Record<string, string> }
      const plugin = first.args[first.args.indexOf("--plugin-dir") + 1]!
      expect(plugin.startsWith(dir)).toBe(true)
      expect(await Bun.file(path.join(plugin, "hooks", "register.js")).exists()).toBe(true)
      expect(first.env).toMatchObject({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: "301875", MENDCODE_AHEAD_AT: String(Math.floor((272_000 - 33_000) * 0.8)), MENDCODE_AHEAD_POINT: "239000" })
      expect(await Bun.file(first.env!.MENDCODE_AHEAD_PROMPT_FILE!).text()).toBe("## Goal")
      mode = "classic"
      await engine.runTurn(sessions[1]!.input)
      mode = "ahead"
      window = undefined
      await engine.runTurn(sessions[2]!.input)
      for (const later of spawned.slice(1) as Array<{ args: string[]; env?: Record<string, string> }>) {
        expect(later.args).not.toContain("--plugin-dir")
        expect(later.env?.MENDCODE_AHEAD_AT).toBeUndefined()
      }
      engine.stop()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("the process environment is asked for with the session and the model it starts on (the sub-agent model follows it)", async () => {
    const answer = (api: FakeApi) => {
      api.push({ type: "system", subtype: "init", session_id: "cc-sub" })
      streamText(api, 0, "ok")
      api.push(result({ session_id: "cc-sub" }))
    }
    const asked: Array<[string, string | undefined]> = []
    const { engine, spawned, setModel } = engineWith([fakeClaude({ onUser: answer })], { env: (sessionId, model) => (asked.push([sessionId, model.model]), model.model === "opus" ? { CLAUDE_CODE_SUBAGENT_MODEL: "sonnet" } : undefined) })
    setModel({ model: "opus" })
    const { input } = turnInput()
    await engine.runTurn(input)
    expect(asked).toEqual([[input.sessionId, "opus"]])
    expect((spawned[0] as { env?: Record<string, string> }).env).toEqual({ CLAUDE_CODE_SUBAGENT_MODEL: "sonnet" })
    engine.stop()
  })

  test("a claude that does not know --thinking-display exits at start; the engine starts it again without the flag and keeps it off", async () => {
    const answer = (api: FakeApi) => {
      api.push({ type: "system", subtype: "init", session_id: "cc-1" })
      streamText(api, 0, "ok")
      api.push(result())
    }
    const old = fakeClaude({ onControl(api) { api.exit("error: unknown option '--thinking-display'"); return null } })
    const { engine, spawned } = engineWith([old, fakeClaude({ onUser: answer }), fakeClaude({ onUser: answer })])
    expect(await engine.runTurn(turnInput().input)).toEqual({ status: "ok" })
    expect(spawned).toHaveLength(2)
    expect(spawned[0]!.args).toContain("--thinking-display")
    expect(spawned[1]!.args).not.toContain("--thinking-display")
    // Another session no longer asks for it.
    expect(await engine.runTurn(turnInput({ sessionId: ids("session") }).input)).toEqual({ status: "ok" })
    expect(spawned[2]!.args).not.toContain("--thinking-display")
    engine.stop()
  })

  test("a per-turn model selection reaches modelFor, restarts the process for that turn and the saved model returns on the next", async () => {
    const answer = (api: FakeApi) => {
      api.push({ type: "system", subtype: "init", session_id: "cc-8" })
      streamText(api, 0, "ok")
      api.push(result({ session_id: "cc-8" }))
    }
    const fakes = [fakeClaude({ onUser: answer }), fakeClaude({ onUser: answer }), fakeClaude({ onUser: answer })]
    const seen: Array<unknown> = []
    const { engine, spawned } = engineWith(fakes, { modelFor: (_sessionId, override) => (seen.push(override), override ? { model: "opus", effort: "high" } : { model: "haiku", effort: "low" }) })
    const sessionId = ids("session")
    await engine.runTurn(turnInput({ sessionId }).input)
    const override = turnInput({ sessionId })
    await engine.runTurn({ ...override.input, selection: { model: { model: "claude-opus", effort: "high" } } })
    await engine.runTurn(turnInput({ sessionId }).input)
    expect(seen).toEqual([undefined, { model: "claude-opus", effort: "high" }, undefined])
    expect(spawned.map((entry) => entry.args.filter((arg) => ["haiku", "opus"].includes(arg)))).toEqual([["haiku"], ["opus"], ["haiku"]])
    expect(spawned[1]!.args).toContain("--resume=cc-8")
    engine.stop()
  })

  test("a permission mode change between turns is sent before the next message", async () => {
    const fake = fakeClaude({ onUser: (api) => (streamText(api, 0, "ok"), api.push(result())) })
    const { engine } = engineWith([fake])
    const sessionId = ids("session")
    await engine.runTurn(turnInput({ sessionId }).input)
    await engine.runTurn(turnInput({ sessionId, mode: () => "edits" }).input)
    const controls = fake.written.filter((message) => message.type === "control_request").map((message) => message.request)
    expect(controls).toContainEqual({ subtype: "set_permission_mode", mode: "acceptEdits" })
    const setIndex = fake.written.findIndex((message) => message.request?.subtype === "set_permission_mode")
    expect(fake.written.slice(setIndex).some((message) => message.type === "user")).toBe(true)
    engine.stop()
  })

  test("stop interrupts: the interrupt control request goes out, open text ends interrupted, and the turn is ok", async () => {
    const controller = new AbortController()
    const fake = fakeClaude({
      onUser(api) {
        api.push({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, parent_tool_use_id: null })
        api.push({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "1 2 3" } }, parent_tool_use_id: null })
        queueMicrotask(() => controller.abort())
      },
      onControl(api, request) {
        if (request.subtype === "interrupt") queueMicrotask(() => api.push(result({ terminal_reason: "aborted_streaming" })))
        return {}
      },
    })
    const { engine } = engineWith([fake])
    const { input, events } = turnInput({ signal: controller.signal })
    expect(await engine.runTurn(input)).toEqual({ status: "ok" })
    expect(fake.written.some((message) => message.request?.subtype === "interrupt")).toBe(true)
    const text = events.find((event) => event.type === "item.started") as any
    expect(events).toContainEqual({ type: "item.completed", itemId: text.itemId, status: "interrupted", text: "1 2 3" })
    engine.stop()
  })

  test("esc ends the turn within the grace even when Claude Code is slow to stop; the rest of that turn never reaches the next", async () => {
    const clock = createVirtualClock(1_000)
    const controller = new AbortController()
    let pushLate: (() => void) | undefined
    let turns = 0
    const fake = fakeClaude({
      onUser(api) {
        turns++
        if (turns === 1) {
          api.push({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, parent_tool_use_id: null })
          queueMicrotask(() => controller.abort())
          // The interrupted turn's own end arrives only after the next prompt was sent.
          pushLate = () => api.push(result({ terminal_reason: "aborted_streaming" }))
          return
        }
        pushLate?.()
        streamText(api, 0, "second answer")
        api.push(result())
      },
      onControl() { return {} },
    })
    const { engine } = engineWith([fake], { clock })
    const sessionId = ids("session")
    const first = engine.runTurn(turnInput({ sessionId, signal: controller.signal }).input)
    await Bun.sleep(5)
    clock.advance(CANCEL_GRACE_MS)
    expect(await first).toEqual({ status: "ok" })
    const next = turnInput({ sessionId })
    expect(await engine.runTurn(next.input)).toEqual({ status: "ok" })
    expect(next.events.filter((event) => event.type === "item.delta").map((event) => (event as any).text).join("")).toBe("second answer")
    engine.stop()
  })

  test("a turn cancelled while Claude Code runs nothing does not swallow the next turn's answer", async () => {
    const clock = createVirtualClock(1_000)
    const controller = new AbortController()
    let turns = 0
    const fake: ReturnType<typeof fakeClaude> = fakeClaude({
      onUser(api) {
        const uuid = fake.written.filter((message) => message.type === "user").at(-1)!.uuid
        turns++
        // The first message is done at once, never started, with no `result` to come.
        if (turns === 1) return api.push({ type: "command_lifecycle", command_uuid: uuid, state: "completed" })
        api.push({ type: "command_lifecycle", command_uuid: uuid, state: "queued" })
        api.push({ type: "command_lifecycle", command_uuid: uuid, state: "started" })
        streamText(api, 0, "second answer")
        api.push(result())
        api.push({ type: "command_lifecycle", command_uuid: uuid, state: "completed" })
      },
      // Claude Code answers the interrupt; with nothing running, no `result` follows.
      onControl() { return {} },
    })
    const { engine } = engineWith([fake], { clock, stall: false })
    const sessionId = ids("session")
    // A slash command is never taken for a dropped message, so the turn stays open with nothing running in Claude Code.
    const first = engine.runTurn(turnInput({ sessionId, signal: controller.signal, text: "/context" }).input)
    await Bun.sleep(5)
    controller.abort()
    await Bun.sleep(5)
    clock.advance(CANCEL_GRACE_MS)
    expect(await first).toEqual({ status: "ok" })
    const next = turnInput({ sessionId })
    let outcome: unknown
    const running = engine.runTurn(next.input).then((value) => (outcome = value))
    await Promise.race([running, Bun.sleep(200)])
    expect(outcome).toEqual({ status: "ok" })
    expect(next.events.filter((event) => event.type === "item.delta").map((event) => (event as any).text).join("")).toBe("second answer")
    engine.stop()
  })

  test("the tail of a cancelled turn is dropped only until Claude Code starts the next turn's message", async () => {
    const clock = createVirtualClock(1_000)
    const controller = new AbortController()
    let turns = 0
    const fake: ReturnType<typeof fakeClaude> = fakeClaude({
      onUser(api) {
        const uuid = fake.written.filter((message) => message.type === "user").at(-1)!.uuid
        turns++
        api.push({ type: "command_lifecycle", command_uuid: uuid, state: "queued" })
        api.push({ type: "command_lifecycle", command_uuid: uuid, state: "started" })
        if (turns === 1) {
          api.push({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, parent_tool_use_id: null })
          return
        }
        // The cancelled turn's end never came; the next message starts and is answered.
        streamText(api, 0, "second answer")
        api.push(result())
        api.push({ type: "command_lifecycle", command_uuid: uuid, state: "completed" })
      },
      onControl() { return {} },
    })
    const { engine } = engineWith([fake], { clock, stall: false })
    const sessionId = ids("session")
    const first = engine.runTurn(turnInput({ sessionId, signal: controller.signal }).input)
    await Bun.sleep(5)
    controller.abort()
    await Bun.sleep(5)
    clock.advance(CANCEL_GRACE_MS)
    expect(await first).toEqual({ status: "ok" })
    const next = turnInput({ sessionId })
    let outcome: unknown
    const running = engine.runTurn(next.input).then((value) => (outcome = value))
    await Promise.race([running, Bun.sleep(200)])
    expect(outcome).toEqual({ status: "ok" })
    expect(next.events.filter((event) => event.type === "item.delta").map((event) => (event as any).text).join("")).toBe("second answer")
    engine.stop()
  })

  test("claude exiting mid-turn fails the turn with its stderr, and the next turn starts a new process", async () => {
    const dying = fakeClaude({ onUser: (api) => api.exit("Error: not logged in") })
    const fresh = fakeClaude({ onUser: (api) => (streamText(api, 0, "back"), api.push(result())) })
    const { engine, spawned } = engineWith([dying, fresh])
    const sessionId = ids("session")
    const outcome = await engine.runTurn(turnInput({ sessionId }).input)
    expect(outcome).toMatchObject({ status: "error", code: "claude_exited" })
    expect((outcome as any).message).toContain("not logged in")
    expect(await engine.runTurn(turnInput({ sessionId }).input)).toEqual({ status: "ok" })
    expect(spawned).toHaveLength(2)
    engine.stop()
  })

  test("without claude installed the turn fails with the install hint", async () => {
    const { engine } = engineWith([], { cwdFor: () => process.cwd() })
    expect(await engine.runTurn(turnInput().input)).toEqual({ status: "error", code: "claude_missing", message: "[CLAUDE]: `claude` was not found. Install Claude Code and run `claude auth login`." })
  })

  test("a chat whose folder is not on this machine names the folder, not a missing claude", async () => {
    const { engine } = engineWith([], { cwdFor: () => "/no/such/folder/on/this/machine" })
    expect(await engine.runTurn(turnInput().input)).toEqual({ status: "error", code: "cwd_missing", message: "[CLAUDE]: this chat's folder /no/such/folder/on/this/machine is not on this machine." })
  })

  test("a claude that starts and exits at once with a \"not found\" of its own is a start error with its words, not a missing claude", async () => {
    const refusing = () => fakeClaude({ onControl: (api, request) => request.subtype === "initialize" ? (api.exit("Error: Invalid MCP configuration:\nMCP config file not found: /tmp/gone/mcp.json"), null) : {} })
    const { engine } = engineWith([refusing(), refusing()])
    const outcome = await engine.runTurn(turnInput().input)
    expect(outcome).toMatchObject({ status: "error", code: "claude_start" })
    expect((outcome as { message: string }).message).toContain("MCP config file not found: /tmp/gone/mcp.json")
    engine.stop()
  })

  test("a failed result is an error with Claude's message", async () => {
    const fake = fakeClaude({ onUser: (api) => api.push(result({ subtype: "error_during_execution", is_error: true, terminal_reason: "error", errors: ["prompt is too long"] })) })
    const { engine } = engineWith([fake])
    expect(await engine.runTurn(turnInput().input)).toEqual({ status: "error", code: "claude_turn_failed", message: "[CLAUDE]: prompt is too long" })
    engine.stop()
  })

  test("silence past the idle limit interrupts the turn", async () => {
    const fake = fakeClaude({ onUser: () => {} })
    const { engine } = engineWith([fake], { idleMs: 20 })
    const outcome = await engine.runTurn(turnInput().input)
    expect(outcome).toMatchObject({ status: "error", code: "stream_idle" })
    expect(fake.written.some((message) => message.request?.subtype === "interrupt")).toBe(true)
    engine.stop()
  })
})

describe("claude engine permissions", () => {
  async function permissionTurn(request: Record<string, unknown>, options: { mode?: PermissionMode; answer?: (request: EngineRequest) => EngineResolution; safetyPrompts?: () => boolean | undefined; engine?: Partial<Parameters<typeof createClaudeEngine>[0]> } = {}) {
    let decision: any
    const fake = fakeClaude({
      async onUser(api) {
        decision = await api.ask(request)
        streamText(api, 0, "done")
        api.push(result())
      },
    })
    const { engine, spawned } = engineWith([fake], { safetyPrompts: options.safetyPrompts ?? (() => true), ...options.engine })
    const turn = turnInput({ mode: () => options.mode ?? "ask", ...(options.answer ? { answer: options.answer } : {}) })
    const outcome = await engine.runTurn(turn.input)
    engine.stop()
    return { outcome, decision, asked: turn.asked, modes: turn.modes, spawned }
  }

  test("in ask mode a tool waits for the user: approve allows, deny sends the reason back", async () => {
    const approved = await permissionTurn({ tool_name: "Bash", input: { command: "rm -rf build" }, decision_reason: "\x1b[1mdeletes files\x1b[0m" }, { answer: () => ({ kind: "approve", scope: "once" }) })
    expect(approved.asked[0]).toMatchObject({ kind: "approval", title: "shell: rm -rf build", tool: "Bash", permission: "execute" })
    expect(approved.asked[0]!.detail).toBe("deletes files\n\nrm -rf build")
    expect(approved.decision).toEqual({ behavior: "allow", updatedInput: { command: "rm -rf build" } })
    const denied = await permissionTurn({ tool_name: "Bash", input: { command: "rm -rf build" } }, { answer: () => ({ kind: "deny", reason: "not now" }) })
    expect(denied.decision).toEqual({ behavior: "deny", message: "not now" })
  })

  test("always for this session keeps Claude's suggested rules in memory only", async () => {
    const { decision } = await permissionTurn({ tool_name: "Bash", input: { command: "bun test" }, permission_suggestions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "bun test:*" }], behavior: "allow", destination: "localSettings" }] }, { answer: () => ({ kind: "approve", scope: "session" }) })
    expect(decision.updatedPermissions).toEqual([{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "bun test:*" }], behavior: "allow", destination: "session" }])
  })

  test("a mode suggestion is never applied, and Claude's short description is not shown as a reason", async () => {
    const { decision, asked } = await permissionTurn(
      { tool_name: "Write", display_name: "Write", description: "hello.txt", input: { file_path: "/p/hello.txt", content: "hi" }, permission_suggestions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }] },
      { answer: () => ({ kind: "approve", scope: "session" }) },
    )
    expect(decision).toEqual({ behavior: "allow", updatedInput: { file_path: "/p/hello.txt", content: "hi" } })
    expect(asked[0]!.detail).toBe("/p/hello.txt\n\nhi")
  })

  describe("smart mode asks the injected rules", () => {
    const smart: NonNullable<Parameters<typeof createClaudeEngine>[0]["smart"]> = ({ tool, args, cwd }) => {
      const record = args as Record<string, string>
      if (tool === "Bash") return record.command === "rm -rf ~" ? { decision: "deny", reason: "wipes the home directory" } : { decision: "ask", reason: "an unlisted command" }
      if (tool === "Edit") return String(record.file_path).startsWith(`${cwd}/`) ? { decision: "allow", reason: "edit inside the project" } : { decision: "ask", reason: "outside the project" }
      return undefined
    }
    const approve = () => ({ kind: "approve", scope: "once" }) as EngineResolution

    test("an edit inside the project runs without an approval", async () => {
      const turn = await permissionTurn({ tool_name: "Edit", input: { file_path: "/p/a.ts" } }, { mode: "smart", engine: { smart, cwdFor: () => "/p" } })
      expect(turn.decision.behavior).toBe("allow")
      expect(turn.asked).toHaveLength(0)
    })
    test("an edit outside the project asks, with the rule's reason", async () => {
      const turn = await permissionTurn({ tool_name: "Edit", input: { file_path: "/other/a.ts" } }, { mode: "smart", answer: approve, engine: { smart, cwdFor: () => "/p" } })
      expect(turn.asked).toHaveLength(1)
      expect(turn.asked[0]!.detail).toContain("outside the project")
    })
    test("a forbidden command is refused without asking", async () => {
      const turn = await permissionTurn({ tool_name: "Bash", input: { command: "rm -rf ~" } }, { mode: "smart", answer: approve, engine: { smart, cwdFor: () => "/p" } })
      expect(turn.decision).toEqual({ behavior: "deny", message: "smart mode never runs this: wipes the home directory" })
      expect(turn.asked).toHaveLength(0)
    })
    test("a tool the rules do not judge still asks, and ask mode never consults them", async () => {
      expect((await permissionTurn({ tool_name: "WebFetch", input: { url: "https://x.test" } }, { mode: "smart", answer: approve, engine: { smart, cwdFor: () => "/p" } })).asked).toHaveLength(1)
      let consulted = false
      const ask = await permissionTurn({ tool_name: "Edit", input: { file_path: "/p/a.ts" } }, { mode: "ask", answer: approve, engine: { smart: () => { consulted = true; return { decision: "allow", reason: "x" } }, cwdFor: () => "/p" } })
      expect(ask.asked).toHaveLength(1)
      expect(consulted).toBe(false)
    })
  })

  describe("a call Claude Code flags although the session is in full access (bypass mode)", () => {
    const dangerous = { tool_name: "Bash", input: { command: "mkdir -p /tmp/x && cd /tmp/x && rm -f * && curl example.test" }, decision_reason: "Dangerous rm operation", permission_suggestions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "rm:*" }], behavior: "allow", destination: "localSettings" }] }

    test("Claude Code runs in bypass mode, and the flagged call is shown with its own reason and without an always choice", async () => {
      const shown = await permissionTurn(dangerous, { mode: "full", answer: () => ({ kind: "approve", scope: "session" }) })
      expect(shown.spawned[0]!.args).toContain("bypassPermissions")
      expect(shown.asked).toHaveLength(1)
      expect(shown.asked[0]).toMatchObject({ kind: "approval", tool: "Bash", permission: "execute", engineFlagged: true })
      expect(shown.asked[0]!.detail).toBe(`Dangerous rm operation\n\n${dangerous.input.command}`)
      // Even a "for this session" answer allows this call only: Claude's suggested rule is not kept.
      expect(shown.decision).toEqual({ behavior: "allow", updatedInput: dangerous.input })
    })
    test("reject sends the user's reason back and the turn carries on", async () => {
      const denied = await permissionTurn(dangerous, { mode: "full", answer: () => ({ kind: "deny", reason: "not in /tmp" }) })
      expect(denied.decision).toEqual({ behavior: "deny", message: "not in /tmp" })
      expect(denied.outcome).toEqual({ status: "ok" })
      const unanswered = await permissionTurn(dangerous, { mode: "full" })
      expect(unanswered.decision).toEqual({ behavior: "deny", message: "The user denied this." })
    })
    test("a request without a reason still says why it is shown", async () => {
      const shown = await permissionTurn({ tool_name: "Bash", input: { command: "rm -rf build" } }, { mode: "full", answer: () => ({ kind: "approve", scope: "once" }) })
      expect(shown.asked[0]!.detail).toBe("Claude Code asks about this call even though the session is in full access.\n\nrm -rf build")
    })
    test("full access runs it unattended unless engineSafetyPrompts is on: unset and false both allow without asking", async () => {
      for (const safetyPrompts of [() => false, () => undefined]) {
        const quiet = await permissionTurn(dangerous, { mode: "full", safetyPrompts })
        expect(quiet.asked).toHaveLength(0)
        expect(quiet.decision).toEqual({ behavior: "allow", updatedInput: dangerous.input })
      }
    })
    test("a mode switch to full after Claude Code started in ask mode is not a flagged call", async () => {
      let mode: PermissionMode = "ask"
      let decision: any
      const fake = fakeClaude({
        async onUser(api) {
          mode = "full"
          decision = await api.ask({ tool_name: "Bash", input: { command: "make" } })
          streamText(api, 0, "done")
          api.push(result())
        },
      })
      const { engine } = engineWith([fake])
      const turn = turnInput({ mode: () => mode })
      await engine.runTurn(turn.input)
      engine.stop()
      expect(turn.asked).toHaveLength(0)
      expect(decision.behavior).toBe("allow")
    })
  })

  test("full allows everything, edits allows writes without asking, plan refuses changes", async () => {
    expect((await permissionTurn({ tool_name: "Bash", input: { command: "make" } }, { mode: "full", safetyPrompts: () => false })).decision.behavior).toBe("allow")
    const edits = await permissionTurn({ tool_name: "Write", input: { file_path: "a.ts", content: "x" } }, { mode: "edits" })
    expect(edits.decision.behavior).toBe("allow")
    expect(edits.asked).toHaveLength(0)
    const plan = await permissionTurn({ tool_name: "Edit", input: { file_path: "a.ts" } }, { mode: "plan" })
    expect(plan.decision).toEqual({ behavior: "deny", message: "Plan mode: only reading is allowed until the plan is approved." })
  })

  test("AskUserQuestion becomes a MendCode question and its answer goes back in the tool input", async () => {
    const question = { question: "Which database?", header: "DB", options: [{ label: "Postgres", description: "relational" }, { label: "Convex" }], multiSelect: false }
    const { decision, asked } = await permissionTurn({ tool_name: "AskUserQuestion", input: { questions: [question] } }, { answer: () => ({ kind: "answer", text: "Convex" }) })
    expect(asked[0]).toEqual({ kind: "question", title: "DB", detail: "Which database?", options: [{ label: "Postgres", description: "relational" }, { label: "Convex" }], multiple: false })
    expect(decision).toEqual({ behavior: "allow", updatedInput: { questions: [question], answers: { "Which database?": "Convex" } } })
  })

  test("several AskUserQuestion questions become one batch; each answer goes back under its question, a multiple choice joined", async () => {
    const images = { question: "How do we make the slides?", header: "Images", options: [{ label: "Codex", description: "image_gen there" }, { label: "Here" }], multiSelect: false }
    const formats = { question: "Which formats?", header: "Formats", options: [{ label: "PDF" }, { label: "PNG" }], multiSelect: true }
    const notes = { question: "Anything else?", header: "Notes", options: [{ label: "No" }] }
    const { decision, asked } = await permissionTurn({ tool_name: "AskUserQuestion", input: { questions: [images, formats, notes] } }, { answer: () => ({ kind: "answer", text: "Here\nPDF, PNG\n", answers: [["Here"], ["PDF", "PNG"], []] }) })
    expect(asked[0]).toEqual({ kind: "question", title: "Asked 3 questions", detail: "", questions: [
      { header: "Images", question: "How do we make the slides?", options: [{ label: "Codex", description: "image_gen there" }, { label: "Here" }] },
      { header: "Formats", question: "Which formats?", options: [{ label: "PDF" }, { label: "PNG" }], multiple: true },
      { header: "Notes", question: "Anything else?", options: [{ label: "No" }] },
    ] })
    expect(decision).toEqual({ behavior: "allow", updatedInput: { questions: [images, formats, notes], answers: { "How do we make the slides?": "Here", "Which formats?": "PDF, PNG" } } })
  })

  test("an approved plan leaves plan mode; a rejected one sends the user's changes", async () => {
    const approved = await permissionTurn({ tool_name: "ExitPlanMode", input: { plan: "1. do it" } }, { mode: "plan", answer: () => ({ kind: "approve", scope: "once" }) })
    expect(approved.asked[0]).toMatchObject({ kind: "approval", title: "Review plan", tool: "plan_review", planReview: { markdown: "1. do it", phase: "implementation", destination: "build" } })
    expect(approved.decision.behavior).toBe("allow")
    expect(approved.modes).toEqual(["full"])
    const rejected = await permissionTurn({ tool_name: "ExitPlanMode", input: { plan: "1. do it" } }, { mode: "plan", answer: () => ({ kind: "deny", reason: "add tests" }) })
    expect(rejected.decision).toEqual({ behavior: "deny", message: "The user wants changes to the plan: add tests" })
    expect(rejected.modes).toEqual([])
    const applied = await permissionTurn({ tool_name: "ExitPlanMode", input: { plan: "1. do it" } }, { mode: "plan", answer: () => ({ kind: "plan_review", action: "apply" }) })
    expect([applied.decision.behavior, applied.modes]).toEqual(["allow", ["full"]])
    // The reviewer can keep approving: the other accesses stay choices.
    for (const permission of ["edits", "ask"] as const) {
      const chosen = await permissionTurn({ tool_name: "ExitPlanMode", input: { plan: "1. do it" } }, { mode: "plan", answer: () => ({ kind: "plan_review", action: "apply", permission }) })
      expect(chosen.modes).toEqual([permission])
    }
    const edited = await permissionTurn({ tool_name: "ExitPlanMode", input: { plan: "1. do it" } }, { mode: "plan", answer: () => ({ kind: "plan_review", action: "edit", markdown: "1. do it twice" }) })
    expect(edited.decision.behavior).toBe("deny")
    expect((edited.decision as { message: string }).message).toContain("1. do it twice")
    expect(edited.modes).toEqual([])
  })

  test("applying a plan moves the session to the plan's destination agent; a rejected or interrupted one does not", async () => {
    const moves: Array<string | undefined> = []
    const engine = { planApplied: (_session: SessionId, destination: string | undefined) => void moves.push(destination) }
    await permissionTurn({ tool_name: "ExitPlanMode", input: { plan: "1. do it" } }, { mode: "plan", answer: () => ({ kind: "plan_review", action: "apply", destination: "review" }), engine })
    await permissionTurn({ tool_name: "ExitPlanMode", input: { plan: "1. do it" } }, { mode: "plan", answer: () => ({ kind: "approve", scope: "once" }), engine })
    await permissionTurn({ tool_name: "ExitPlanMode", input: { plan: "1. do it" } }, { mode: "plan", answer: () => ({ kind: "deny", reason: "no" }), engine })
    await permissionTurn({ tool_name: "ExitPlanMode", input: { plan: "1. do it" } }, { mode: "plan", answer: () => ({ kind: "abandoned" }), engine })
    expect(moves).toEqual(["review", undefined])
  })

  test("a plan approved on a read-only agent leaves the access as it was and is answered, not implemented", async () => {
    const turn = await permissionTurn({ tool_name: "ExitPlanMode", input: { plan: "1. do it" } }, { mode: "plan", answer: () => ({ kind: "approve", scope: "once" }), engine: { planApplied: () => false } })
    expect(turn.decision.behavior).toBe("deny")
    expect((turn.decision as { message: string }).message).toContain("read-only")
    expect(turn.modes).toEqual([])
  })

  test("a plan review that ends without a decision tells the model it was interrupted, not that the user rejected it", async () => {
    const abandoned = await permissionTurn({ tool_name: "ExitPlanMode", input: { plan: "1. do it" } }, { mode: "plan", answer: () => ({ kind: "abandoned" }) })
    expect(abandoned.decision.behavior).toBe("deny")
    const message = (abandoned.decision as { message: string }).message
    expect(message).toContain("interrupted")
    expect(message).not.toContain("did not approve")
    expect(abandoned.modes).toEqual([])
  })
})

describe("claude thinking blocks", () => {
  const stream = (event: Record<string, unknown>) => ({ type: "stream_event", event, parent_tool_use_id: null })
  const mapped = (messages: Array<Record<string, unknown>>) => {
    const events: EngineEvent[] = []
    const mapper = createTurnMapper({ newItemId: () => ids("item"), emit: (event) => void events.push(event), model: "claude-haiku-5-5" })
    for (const message of messages) mapper.accept(message)
    return { events, mapper }
  }

  // The shape Claude Code 2.1.296 streamed for `claude -p "think step by step: what is 17*23?" --model claude-haiku-5-5` (signature shortened).
  const TEXTLESS = [
    stream({ type: "message_start", message: { model: "claude-haiku-5-5", id: "msg_011CftrRHyuRbMxvDP7SYbBe", usage: { input_tokens: 2, cache_creation_input_tokens: 27468, cache_read_input_tokens: 10959, output_tokens: 1 } } }),
    stream({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } }),
    { type: "system", subtype: "thinking_tokens", estimated_tokens: 50, estimated_tokens_delta: 50 },
    stream({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "", estimated_tokens: 50 } }),
    stream({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "", estimated_tokens: null } }),
    stream({ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "CAQS2AYKEAgSGAI4AUII" } }),
  ]

  /** The item events alone: the thinking frame's live estimate (`usage.thinking`) is the activity line's, not the transcript's. */
  const itemsOf = (events: EngineEvent[]) => events.filter((event) => event.type !== "usage.thinking")

  test("a text-less thinking block is a reasoning item from its start, without deltas, and ends with no text", () => {
    const { events, mapper } = mapped(TEXTLESS)
    expect(itemsOf(events)).toEqual([{ type: "item.started", itemId: expect.any(String), kind: "reasoning" }])
    expect(events.filter((event) => event.type === "usage.thinking")).toEqual([{ type: "usage.thinking", tokens: 50 }])
    mapper.accept(stream({ type: "content_block_stop", index: 0 }))
    expect(itemsOf(events)[1]).toEqual({ type: "item.completed", itemId: (events[0] as any).itemId, status: "ok", text: "" })
    mapper.accept(stream({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }))
    mapper.accept(stream({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "**391" } }))
    expect(itemsOf(events).slice(2).map((event) => event.type === "item.started" ? event.kind : event.type)).toEqual(["agent_message", "item.delta"])
  })

  test("wordless thinking that goes on says the model is alive with an empty delta every 20 of its own", () => {
    const { events, mapper } = mapped([stream({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } })])
    for (let i = 0; i < 45; i++) mapper.accept(stream({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "", estimated_tokens: i } }))
    expect(events.filter((event) => event.type === "item.delta")).toEqual([
      { type: "item.delta", itemId: (events[0] as any).itemId, text: "" },
      { type: "item.delta", itemId: (events[0] as any).itemId, text: "" },
    ])
  })

  test("a tool whose input is long opens its card while the input is still being written, titled from what has arrived, and says how much is written", () => {
    const json = JSON.stringify({ file_path: "/p/app.js", content: "x\n".repeat(2000) })
    const { events, mapper } = mapped([
      stream({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_1", name: "Write", input: {} } }),
      stream({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: json.slice(0, 1000) } }),
    ])
    expect(events).toEqual([])
    mapper.accept(stream({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: json.slice(1000, 2000) } }))
    const itemId = (events[0] as any).itemId
    expect(events).toEqual([
      { type: "item.started", itemId: expect.any(String), kind: "tool_call", meta: { tool: "write: /p/app.js" } },
      { type: "item.delta", itemId, text: "", input: { chars: 2000, lines: json.slice(0, 2000).split("\\n").length } },
    ])
    // At most one progress per 2,000 characters, then the input is whole: `done`, with its full size.
    mapper.accept(stream({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: json.slice(2000, 3000) } }))
    expect(events).toHaveLength(2)
    mapper.accept(stream({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: json.slice(3000) } }))
    mapper.accept(stream({ type: "content_block_stop", index: 0 }))
    expect(events.at(-1)).toEqual({ type: "item.delta", itemId, text: "", input: { chars: json.length, lines: 2001, done: true } })
    mapper.accept({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "File created" }] }, parent_tool_use_id: null })
    expect(events.at(-1)).toMatchObject({ type: "item.completed", itemId, status: "ok" })
  })

  test("a Write's completion carries what it wrote, so its card shows the code", () => {
    const content = "line one\nline two\n"
    const { events, mapper } = mapped([
      stream({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_w", name: "Write", input: {} } }),
      stream({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify({ file_path: "/p/a.txt", content }) } }),
      stream({ type: "content_block_stop", index: 0 }),
    ])
    mapper.accept({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_w", content: "File created successfully at: /p/a.txt" }] }, parent_tool_use_id: null })
    const done = events.at(-1) as { type: string; toolInput?: string }
    expect(done.type).toBe("item.completed")
    expect(JSON.parse(done.toolInput!)).toEqual({ file_path: "/p/a.txt", content })
  })

  test("a ToolSearch that answers with tool references says which tools it loaded instead of an empty result", () => {
    const { events, mapper } = mapped([
      stream({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_s", name: "ToolSearch", input: {} } }),
      stream({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify({ query: "select:mcp__mendcode__pr_watch,mcp__mendcode__review" }) } }),
      stream({ type: "content_block_stop", index: 0 }),
    ])
    mapper.accept({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_s", content: [{ type: "tool_reference", tool_name: "mcp__mendcode__pr_watch" }, { type: "tool_reference", tool_name: "mcp__mendcode__review" }] }] }, parent_tool_use_id: null })
    expect(events.at(-1)).toMatchObject({ type: "item.completed", status: "ok", text: "Loaded mcp__mendcode__pr_watch, mcp__mendcode__review" })
  })

  test("an agent call writing a long prompt opens its card at once, and its completion carries the agent and background flag the input ended with", () => {
    const json = JSON.stringify({ description: "Audit fork", prompt: "p".repeat(4000), subagent_type: "general-purpose", run_in_background: true })
    const { events, mapper } = mapped([
      stream({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_a", name: "Agent", input: {} } }),
      stream({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: json.slice(0, 2000) } }),
    ])
    expect(events[0]).toEqual({ type: "item.started", itemId: expect.any(String), kind: "tool_call", meta: expect.objectContaining({ subagent: true, background: false }) })
    mapper.accept(stream({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: json.slice(2000) } }))
    mapper.accept(stream({ type: "content_block_stop", index: 0 }))
    expect(events.filter((event) => event.type !== "item.delta")).toHaveLength(1)
    mapper.accept({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_a", content: "Launched in the background" }] }, parent_tool_use_id: null })
    expect(events.at(-1)).toMatchObject({ type: "item.completed", itemId: (events[0] as any).itemId, status: "ok", meta: { subagent: true, agent: "general-purpose", background: true } })
  })

  test("an agent call carries the model it asked for from its first event, so its row never shows the parent's model while it starts", () => {
    const long = JSON.stringify({ description: "Read part 1", model: "haiku", subagent_type: "general-purpose", prompt: "p".repeat(4000) })
    const early = mapped([
      stream({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_h", name: "Agent", input: {} } }),
      stream({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: long.slice(0, 2000) } }),
    ])
    expect(early.events[0]).toMatchObject({ type: "item.started", kind: "tool_call", meta: { subagent: true, model: "claude-haiku" } })
    early.mapper.accept(stream({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: long.slice(2000) } }))
    early.mapper.accept(stream({ type: "content_block_stop", index: 0 }))
    early.mapper.accept({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_h", content: "Done." }] }, parent_tool_use_id: null })
    expect(early.events.at(-1)).toMatchObject({ type: "item.completed", meta: { subagent: true, model: "claude-haiku" } })
    // A short input starts the card at its end; a half-written name, `inherit` or none says no model.
    const short = (input: Record<string, unknown>) => mapped([
      stream({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_s", name: "Agent", input: {} } }),
      stream({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } }),
      stream({ type: "content_block_stop", index: 0 }),
    ]).events.find((event) => event.type === "item.started") as Extract<EngineEvent, { type: "item.started" }>
    expect(short({ description: "a", prompt: "b", model: "claude-sonnet-5-5" }).meta).toMatchObject({ model: "claude-sonnet-5-5" })
    expect(short({ description: "a", prompt: "b", model: "inherit" }).meta?.model).toBeUndefined()
    expect(short({ description: "a", prompt: "b" }).meta?.model).toBeUndefined()
    const halfWritten = mapped([
      stream({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_p", name: "Agent", input: {} } }),
      stream({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: `{"prompt":"${"p".repeat(2000)}","model":"hai` } }),
    ])
    expect((halfWritten.events[0] as Extract<EngineEvent, { type: "item.started" }>).meta?.model).toBeUndefined()
  })

  test("an edit's result carries the diff Claude Code made, so its card draws it like MendCode's own edit", () => {
    const { events, mapper } = mapped([
      stream({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_e", name: "Edit", input: {} } }),
      stream({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"file_path":"/p/README.md","old_string":"a","new_string":"b"}' } }),
      stream({ type: "content_block_stop", index: 0 }),
    ])
    const structuredPatch = [{ oldStart: 3, oldLines: 2, newStart: 3, newLines: 3, lines: [" keep", "-old line", "+new line", "+another"] }]
    mapper.accept({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_e", content: "The file /p/README.md has been updated successfully." }] }, tool_use_result: { filePath: "/p/README.md", structuredPatch }, parent_tool_use_id: null })
    expect(events[1]).toMatchObject({ type: "item.completed", status: "ok", text: "@@ -3,2 +3,3 @@\n keep\n-old line\n+new line\n+another" })
    expect(claudeEditPatch({ type: "create", structuredPatch })).toBeUndefined()
    expect(claudeEditPatch({ structuredPatch: [] })).toBeUndefined()
    expect(claudeEditPatch({ structuredPatch: [{ oldStart: "x", lines: [] }] })).toBeUndefined()
  })

  test("a streaming tool input gives its finished and unfinished string fields, and nothing it cannot read", () => {
    expect(partialToolArgs('{"command":"python3 - <<\'E\'\\nimport os\\n')).toEqual({ command: "python3 - <<'E'\nimport os\n" })
    expect(partialToolArgs('{"file_path":"/a b","limit":3,"content":"say \\"hi\\" \\u00')).toEqual({ file_path: "/a b", content: 'say "hi" ' })
    expect(partialToolArgs('{"file_pa')).toEqual({})
  })

  test("a thinking block that carries text streams it into the same item", () => {
    const { events } = mapped([
      stream({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } }),
      stream({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "17 × 20 " } }),
      stream({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "= 340" } }),
      stream({ type: "content_block_stop", index: 0 }),
    ])
    const itemId = (events[0] as any).itemId
    expect(events).toEqual([
      { type: "item.started", itemId, kind: "reasoning" },
      { type: "item.delta", itemId, text: "17 × 20 " },
      { type: "item.delta", itemId, text: "= 340" },
      { type: "item.completed", itemId, status: "ok", text: "17 × 20 = 340" },
    ])
  })

  test("the turn's usage carries the window Claude Code states for the model, and the context of its one call", () => {
    const { events, mapper } = mapped(TEXTLESS)
    mapper.accept(stream({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { input_tokens: 2, cache_creation_input_tokens: 27468, cache_read_input_tokens: 10959, output_tokens: 184, output_tokens_details: { thinking_tokens: 97 } } }))
    mapper.accept({
      type: "result", subtype: "success", terminal_reason: "completed",
      usage: { input_tokens: 2, cache_creation_input_tokens: 27468, cache_read_input_tokens: 10959, output_tokens: 184, output_tokens_details: { thinking_tokens: 97 } },
      modelUsage: { "claude-haiku-5-5": { inputTokens: 2, outputTokens: 184, cacheReadInputTokens: 10959, cacheCreationInputTokens: 27468, contextWindow: 1000000, maxOutputTokens: 128000, thinkingTokens: 97 } },
    })
    expect(events.at(-1)).toEqual({ type: "usage", provider: "claude", model: "claude-haiku-5-5", input: 2, output: 184, reasoning: 97, cacheRead: 10959, cacheWrite: 27468, context: 38613, contextWindow: 1_000_000 })
  })

  test("a turn cut off while thinking closes the open item as interrupted", () => {
    const { events, mapper } = mapped(TEXTLESS)
    mapper.finish("interrupted")
    expect(itemsOf(events)[1]).toEqual({ type: "item.completed", itemId: (events[0] as any).itemId, status: "interrupted", text: "" })
  })
})

describe("the daemon's own tools inside claude code", () => {
  test("its process gets the session's flags; an own tool is allowed without a question, even in plan mode, and draws no card here", async () => {
    let decision: any
    let other: any
    const fake = fakeClaude({
      async onUser(api) {
        streamTool(api, 0, "toolu_own", "mcp__mendcode__graph_find", { query: "router" })
        decision = await api.ask({ tool_name: "mcp__mendcode__graph_find", input: { query: "router" } })
        api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_own", content: "found" }] }, parent_tool_use_id: null })
        other = await api.ask({ tool_name: "mcp__linear__save_issue", input: {} })
        streamText(api, 1, "done")
        api.push(result())
      },
    })
    const { engine, spawned } = engineWith([fake], { ownTools: "mcp__mendcode__", sessionArgs: (sessionId) => ["--mcp-config", `/tmp/${sessionId}.json`] })
    const { input, events, asked } = turnInput({ mode: () => "plan" })
    expect(await engine.runTurn(input)).toEqual({ status: "ok" })
    expect(spawned[0]!.args).toEqual(expect.arrayContaining(["--mcp-config", `/tmp/${input.sessionId}.json`]))
    expect(decision.behavior).toBe("allow")
    expect(other.behavior).toBe("deny")
    expect(asked).toEqual([])
    expect(events.filter((event) => event.type === "item.started").map((event) => (event as any).kind)).toEqual(["agent_message"])
    engine.stop?.()
  })
})

describe("text appended to Claude Code's system prompt", () => {
  test("appendSystem is asked for the turn's own session, so the daemon can add that session's memory block", async () => {
    const fake = fakeClaude({ onUser(api) { streamText(api, 0, "ok"); api.push(result()) } })
    const { engine, spawned } = engineWith([fake], { appendSystem: (_cwd: string, sessionId: string) => `<mendcode_memory>for ${sessionId}</mendcode_memory>` })
    const { input } = turnInput({ mode: () => "full" })
    expect(await engine.runTurn(input)).toEqual({ status: "ok" })
    expect(spawned[0]!.args[spawned[0]!.args.indexOf("--append-system-prompt") + 1]).toContain(`for ${input.sessionId}`)
    engine.stop?.()
  })
})

describe("/reload refreshes a session's Claude Code process", () => {
  const answer = (text: string) => ({ onUser(api: FakeApi) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); streamText(api, 0, text); api.push(result()) } })

  test("an idle process ends at once and the next turn starts a new one that resumes the conversation", async () => {
    const closes: string[] = []
    const { engine, spawned } = engineWith([fakeClaude(answer("one")), fakeClaude(answer("two"))], { onClose: (_sessionId, reason) => void closes.push(reason) })
    const first = turnInput({ mode: () => "full" })
    expect(await engine.runTurn(first.input)).toEqual({ status: "ok" })
    expect(await engine.refresh?.(first.input.sessionId)).toBe("next")
    expect(closes).toEqual(["reloaded"])
    expect(await engine.runTurn(turnInput({ sessionId: first.input.sessionId, mode: () => "full" }).input)).toEqual({ status: "ok" })
    expect(spawned).toHaveLength(2)
    expect(spawned[1]!.args).toContain("--resume=cc-session-1")
    engine.stop?.()
  })

  test("a session with no process is left alone", async () => {
    const { engine, spawned } = engineWith([fakeClaude(answer("one"))])
    expect(await engine.refresh?.(turnInput().input.sessionId)).toBeUndefined()
    expect(spawned).toHaveLength(0)
    engine.stop?.()
  })

  test("a running turn is not killed: the process ends when the turn does", async () => {
    let hold: FakeApi | undefined
    const first = fakeClaude({ onUser(api) { hold = api; api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); streamText(api, 0, "working") } })
    const closes: string[] = []
    const { engine, spawned } = engineWith([first, fakeClaude(answer("two"))], { onClose: (_sessionId, reason) => void closes.push(reason) })
    const { input } = turnInput({ mode: () => "full" })
    const running = engine.runTurn(input)
    await Bun.sleep(10)
    expect(await engine.refresh?.(input.sessionId)).toBe("later")
    expect(closes).toEqual([])
    hold!.push(result())
    expect(await running).toEqual({ status: "ok" })
    expect(closes).toEqual(["MCP servers changed"])
    expect(await engine.runTurn(turnInput({ sessionId: input.sessionId, mode: () => "full" }).input)).toEqual({ status: "ok" })
    expect(spawned).toHaveLength(2)
    expect(spawned[1]!.args).toContain("--resume=cc-session-1")
    engine.stop?.()
  })

  test("a background agent keeps the process until it ends", async () => {
    const agent = fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); api.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "a1", task_type: "local_agent", description: "Long agent" }] }); streamText(api, 0, "ok"); api.push(result()) } })
    const closes: string[] = []
    const { engine } = engineWith([agent], { onClose: (_sessionId, reason) => void closes.push(reason) })
    const { input } = turnInput({ mode: () => "full" })
    expect(await engine.runTurn(input)).toEqual({ status: "ok" })
    expect(await engine.refresh?.(input.sessionId)).toBe("later")
    expect(closes).toEqual([])
    agent.api.push({ type: "system", subtype: "background_tasks_changed", tasks: [] })
    await Bun.sleep(5)
    expect(closes).toHaveLength(1)
    engine.stop?.()
  })
})

describe("MCP servers changed during a turn", () => {
  test("the process ends with that turn and the next turn starts a new one that resumes the conversation", async () => {
    const adds = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        streamTool(api, 0, "toolu_add", "Bash", { command: "claude mcp add plane -- npx plane-mcp" })
        api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_add", content: "Added" }] }, parent_tool_use_id: null })
        streamText(api, 1, "added")
        api.push(result())
      },
    })
    const next = fakeClaude({ onUser(api) { streamText(api, 0, "plane is here"); api.push(result()) } })
    const { engine, spawned } = engineWith([adds, next])
    const first = turnInput({ mode: () => "full" })
    expect(await engine.runTurn(first.input)).toEqual({ status: "ok" })
    expect(await engine.runTurn(turnInput({ sessionId: first.input.sessionId, mode: () => "full" }).input)).toEqual({ status: "ok" })
    expect(spawned).toHaveLength(2)
    expect(spawned[1]!.args).toContain("--resume=cc-session-1")
    expect(spawned[0]!.args[spawned[0]!.args.indexOf("--append-system-prompt") + 1]).toContain("restarts Claude Code when the turn ends")
    engine.stop?.()
  })

  test("with a background agent running the restart waits for it; the process ends once none runs, and says why", async () => {
    const adds = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        api.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "a1", task_type: "local_agent", description: "Opaque handles" }] })
        streamTool(api, 0, "toolu_add", "Bash", { command: "claude mcp add plane -- npx plane-mcp" })
        api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_add", content: "Added" }] }, parent_tool_use_id: null })
        streamText(api, 1, "added")
        api.push(result())
      },
    })
    const closes: Array<[string, number]> = []
    const reported: unknown[] = []
    const { engine, spawned } = engineWith([adds], { onClose: (_sessionId, reason, background) => void closes.push([reason, background]), onBackground: (_sessionId, tasks) => void reported.push(tasks) })
    expect(await engine.runTurn(turnInput({ mode: () => "full" }).input)).toEqual({ status: "ok" })
    expect(closes).toEqual([])
    adds.api.push({ type: "system", subtype: "background_tasks_changed", tasks: [] })
    await Bun.sleep(5)
    expect(closes).toEqual([["a change waited for the background tasks (MCP servers, effort or fast)", 0]])
    // The daemon hears that none runs, so it keeps no finished task registered for the ended process.
    expect(reported.at(-1)).toEqual([])
    expect(spawned).toHaveLength(1)
    engine.stop?.()
  })

  test("a new model or effort while a background agent runs keeps the process: the model switches live, the effort waits until the agent ends", async () => {
    let turns = 0
    const fake = fakeClaude({
      onUser(api) {
        turns++
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        if (turns === 1) api.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "a1", task_type: "local_agent", description: "Long agent" }] })
        streamText(api, 0, `turn ${turns}`)
        api.push(result())
      },
    })
    let choice: ClaudeModelChoice = { model: "sonnet", effort: "medium" }
    const closes: string[] = []
    const reported: unknown[] = []
    const { engine, spawned } = engineWith([fake], { modelFor: () => choice, onClose: (_sessionId, reason) => void closes.push(reason), onBackground: (_sessionId, tasks) => void reported.push(tasks) })
    const first = turnInput()
    expect(await engine.runTurn(first.input)).toEqual({ status: "ok" })
    choice = { model: "opus", effort: "high" }
    expect(await engine.runTurn(turnInput({ sessionId: first.input.sessionId }).input)).toEqual({ status: "ok" })
    expect(spawned).toHaveLength(1)
    expect(closes).toEqual([])
    expect(fake.written.filter((message) => message.type === "control_request").map((message) => message.request)).toContainEqual({ subtype: "set_model", model: "opus" })
    fake.api.push({ type: "system", subtype: "background_tasks_changed", tasks: [] })
    await Bun.sleep(5)
    expect(closes).toEqual(["a change waited for the background tasks (MCP servers, effort or fast)"])
    expect(reported.map((tasks) => (tasks as unknown[]).length)).toEqual([1, 0])
    engine.stop?.()
  })

  test("a process that ends with background tasks still listed empties their list, so no row outlives the agent", async () => {
    const one = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        api.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "a1", task_type: "local_agent", description: "Opaque handles" }] })
        streamText(api, 0, "started")
        api.push(result())
      },
    })
    const closes: Array<[string, number]> = []
    const reported: unknown[] = []
    const { engine } = engineWith([one], { onClose: (_sessionId, reason, background) => void closes.push([reason, background]), onBackground: (_sessionId, tasks) => void reported.push(tasks) })
    await engine.runTurn(turnInput({ mode: () => "full" }).input)
    engine.stop?.()
    expect(closes).toEqual([["engine stopped", 1]])
    expect(reported.at(-1)).toEqual([])
  })

  test("a process that lists its background tasks once more while it is being ended does not bring them back", async () => {
    const tasks = [{ task_id: "a1", task_type: "local_agent", description: "Opaque handles" }]
    const one = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        api.push({ type: "system", subtype: "background_tasks_changed", tasks })
        streamText(api, 0, "started")
        api.push(result())
      },
    })
    // Claude Code still writes records between the signal that ends it and its exit.
    one.transport.close = () => { one.api.push({ type: "system", subtype: "background_tasks_changed", tasks }); one.api.exit() }
    const reported: unknown[][] = []
    const { engine } = engineWith([one], { onBackground: (_sessionId, listed) => void reported.push(listed) })
    await engine.runTurn(turnInput({ mode: () => "full" }).input)
    engine.stop?.()
    await Bun.sleep(5)
    expect(reported.map((listed) => listed.length)).toEqual([1, 0])
  })

  test("stopping the engine ends every process even when reporting one's background tasks throws (a stopping daemon's closed database)", async () => {
    const withAgent = () => fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        api.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "a1", task_type: "local_agent", description: "Furnish offices" }] })
        streamText(api, 0, "started")
        api.push(result())
      },
    })
    const closes: string[] = []
    const { engine } = engineWith([withAgent(), withAgent()], {
      onClose: (sessionId) => void closes.push(sessionId),
      onBackground: (_sessionId, tasks) => { if (!tasks.length) throw new RangeError("Cannot use a closed database") },
    })
    const first = turnInput({ mode: () => "full" })
    const second = turnInput({ mode: () => "full" })
    await engine.runTurn(first.input)
    await engine.runTurn(second.input)
    engine.stop?.()
    expect(closes.sort()).toEqual([first.input.sessionId, second.input.sessionId].sort())
  })

  test("an ordinary turn keeps its process; only MCP commands and MCP config files count", async () => {
    const one = fakeClaude({
      onUser(api) {
        streamTool(api, 0, `toolu_${Math.random()}`, "Bash", { command: "claude mcp list && ls" })
        streamText(api, 1, "ok")
        api.push(result())
      },
    })
    const { engine, spawned } = engineWith([one])
    const first = turnInput({ mode: () => "full" })
    await engine.runTurn(first.input)
    await engine.runTurn(turnInput({ sessionId: first.input.sessionId, mode: () => "full" }).input)
    expect(spawned).toHaveLength(1)
    expect(changesMcpServers("Bash", { command: "claude mcp add-json x '{}'" })).toBe(true)
    expect(changesMcpServers("Bash", { command: "claude mcp remove x" })).toBe(true)
    expect(changesMcpServers("Write", { file_path: "/repo/.mcp.json" })).toBe(true)
    expect(changesMcpServers("Edit", { file_path: "/Users/x/.claude.json" })).toBe(true)
    expect(changesMcpServers("Write", { file_path: "/repo/src/mcp.json.ts" })).toBe(false)
    expect(changesMcpServers("Read", { file_path: "/repo/.mcp.json" })).toBe(false)
    engine.stop?.()
  })
})

describe("claude compaction spend", () => {
  // What Claude Code 2.1.321 reported for "Say hello in five words." then "/compact" in one process (haiku): the compact turn's
  // `result.usage` is all zero, while `modelUsage` keeps the process's running total.
  const hello = { type: "result", subtype: "success", usage: { input_tokens: 2, output_tokens: 23, cache_read_input_tokens: 0, cache_creation_input_tokens: 37_283 }, modelUsage: { "claude-haiku-5-5": { inputTokens: 2, outputTokens: 23, cacheReadInputTokens: 0, cacheCreationInputTokens: 37_283 } } }
  const compactResult = { type: "result", subtype: "success", usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, modelUsage: { "claude-haiku-5-5": { inputTokens: 2_000, outputTokens: 858, cacheReadInputTokens: 24_863, cacheCreationInputTokens: 49_725 } } }
  const turnUsage = (mark: { spend?: unknown }, messages: Array<Record<string, unknown>>) => {
    const events: EngineEvent[] = []
    const mapper = createTurnMapper({ newItemId: () => ids("item"), emit: (event) => void events.push(event), model: "claude-haiku-5-5", processMark: mark as never })
    for (const message of messages) mapper.accept(message)
    return events.find((event) => event.type === "usage") as Extract<EngineEvent, { type: "usage" }>
  }

  test("a turn that compacted counts the compaction's calls, which only the process's running total shows", () => {
    const mark = {}
    expect(turnUsage(mark, [hello])).toMatchObject({ input: 2, output: 23, cacheRead: 0, cacheWrite: 37_283 })
    const compacted = turnUsage(mark, [{ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual", pre_tokens: 37_308, post_tokens: 10_828 } }, compactResult])
    expect(compacted).toMatchObject({ input: 1_998, output: 835, cacheRead: 24_863, cacheWrite: 12_442 })
  })

  test("a compaction in a new conversation's first turn counts from zero", () => {
    const fresh = { spend: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }
    const first = turnUsage(fresh, [{ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual" } }, compactResult])
    expect(first).toMatchObject({ input: 2_000, output: 858, cacheRead: 24_863, cacheWrite: 49_725 })
  })

  test("a resumed process's first turn that compacts adds nothing for it: its running total holds what the session spent before", () => {
    // Claude Code's figures for such a turn of a long session: `modelUsage` carries the session's whole spend, not this process's.
    const resumed = { ...compactResult, usage: { input_tokens: 2_745, output_tokens: 16_543, cache_read_input_tokens: 2_228_317, cache_creation_input_tokens: 110_428 }, modelUsage: { "claude-opus-5-5": { inputTokens: 481_309, outputTokens: 3_141_144, cacheReadInputTokens: 751_689_027, cacheCreationInputTokens: 11_895_150 } } }
    const mark: { spend?: unknown } = {}
    expect(turnUsage(mark, [{ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto" } }, resumed])).toMatchObject({ input: 2_745, output: 16_543, cacheRead: 2_228_317, cacheWrite: 110_428 })
    // The mark is set from that result, so the process's next turn is counted from there.
    expect(mark.spend).toEqual({ "claude-opus-5-5": { input: 481_309, output: 3_141_144, reasoning: 0, cacheRead: 751_689_027, cacheWrite: 11_895_150 } })
  })

  test("a turn that compacts records the session's whole spend only for a new conversation's process, never a resumed one's", async () => {
    const spend = { inputTokens: 400_000, outputTokens: 3_000_000, cacheReadInputTokens: 700_000_000, cacheCreationInputTokens: 11_000_000 }
    const recorded: number[] = []
    for (const resumed of [false, true]) {
      const fake = fakeClaude({
        onUser(api) {
          api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
          api.push({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto", pre_tokens: 190_000, post_tokens: 100_000 } })
          streamText(api, 0, "done")
          api.push(result({ usage: { input_tokens: 10, output_tokens: 500, cache_read_input_tokens: 1_000, cache_creation_input_tokens: 100 }, modelUsage: { "claude-opus-5-5": spend } }))
        },
      })
      const h = engineWith([fake], { notify: () => {} })
      const turn = turnInput()
      if (resumed) h.bound.set(turn.input.sessionId, "cc-old")
      expect(await h.engine.runTurn(turn.input)).toEqual({ status: "ok" })
      expect(h.spawned[0]!.args.some((arg) => arg.startsWith("--resume="))).toBe(resumed)
      recorded.push((turn.events.find((event) => event.type === "usage") as Extract<EngineEvent, { type: "usage" }>).output)
      h.engine.stop()
    }
    // New: the whole gap is this process's own (the compaction's calls). Resumed: the running total held the session's past, so only the turn's own.
    expect(recorded).toEqual([3_000_000, 500])
  })

  test("Claude Code compacting on its own inside a turn shows as a compaction item, from its compacting status to its boundary", async () => {
    const fake = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        streamText(api, 0, "before")
        api.push({ type: "system", subtype: "status", status: "compacting" })
        api.push({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto", pre_tokens: 205_000, post_tokens: 70_000 } })
        api.push({ type: "system", subtype: "status", status: null, compact_result: "success" })
        streamText(api, 1, "after")
        api.push(result())
      },
    })
    const h = engineWith([fake], { notify: () => {} })
    const turn = turnInput()
    expect(await h.engine.runTurn(turn.input)).toEqual({ status: "ok" })
    const compactions = turn.events.filter((event) => (event.type === "item.started" && event.kind === "compaction") || (event.type === "item.completed" && turn.events.some((started) => started.type === "item.started" && started.kind === "compaction" && started.itemId === event.itemId)))
    expect(compactions).toHaveLength(2)
    expect(compactions[0]).toMatchObject({ type: "item.started", kind: "compaction", meta: { compactionMethod: "Claude Code" } })
    expect(compactions[1]).toMatchObject({ type: "item.completed", status: "ok", text: "Claude Code compacted its context: ~205000 → ~70000 tokens." })
    h.engine.stop()
  })

  test("a compaction Claude Code reports as failed closes its item as an error", async () => {
    const fake = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        api.push({ type: "system", subtype: "status", status: "compacting" })
        api.push({ type: "system", subtype: "status", status: null, compact_result: "failed", compact_error: "prompt too long" })
        streamText(api, 0, "after")
        api.push(result())
      },
    })
    const h = engineWith([fake], { notify: () => {} })
    const turn = turnInput()
    await h.engine.runTurn(turn.input)
    const started = turn.events.find((event) => event.type === "item.started" && event.kind === "compaction")
    expect(started).toBeDefined()
    expect(turn.events.find((event) => event.type === "item.completed" && started?.type === "item.started" && event.itemId === started.itemId)).toMatchObject({ status: "error", text: "Claude Code could not compact its context: prompt too long" })
    h.engine.stop()
  })

  test("a resumed process's first result has no mark to count from; the next one counts the running total's whole growth", () => {
    expect(turnUsage({}, [{ type: "system", subtype: "compact_boundary" }, hello])).toMatchObject({ input: 2, output: 23, cacheWrite: 37_283 })
    const mark = {}
    turnUsage(mark, [hello])
    // The main thread spent 10 and 5; the rest of the growth is calls `result.usage` leaves out (sub-agents), counted all the same.
    const later = { ...compactResult, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }
    expect(turnUsage(mark, [later])).toMatchObject({ input: 1_998, output: 835, cacheRead: 24_863, cacheWrite: 12_442 })
  })
})

describe("claude protocol helpers", () => {
  test("arguments follow the session's model, effort, permission and resume id", () => {
    expect(claudeArgs({ permission: "full", model: "sonnet", effort: "minimal", resume: "abc" })).toEqual([
      "--output-format", "stream-json", "--verbose", "--input-format", "stream-json", "--include-partial-messages", "--permission-prompt-tool", "stdio",
      "--permission-mode", "bypassPermissions", "--allow-dangerously-skip-permissions", "--model", "sonnet", "--effort", "low", "--thinking-display", "summarized", "--resume=abc",
    ])
    expect(claudeArgs({ permission: "plan" })).toContain("plan")
    expect(claudeArgs({ permission: "plan", thinkingDisplay: false })).not.toContain("--thinking-display")
    // Fast mode holds for the process it starts, through `--settings`, and is absent when off.
    const fast = claudeArgs({ permission: "ask", model: "opus", fast: true })
    expect(fast.slice(fast.indexOf("--settings"), fast.indexOf("--settings") + 2)).toEqual(["--settings", JSON.stringify({ fastMode: true })])
    expect(claudeArgs({ permission: "ask", model: "opus" })).not.toContain("--settings")
    expect(claudeArgs({ permission: "plan" })).not.toContain("--append-system-prompt")
    const appended = claudeArgs({ permission: "plan", appendSystem: "A mermaid fence is drawn." })
    expect(appended[appended.indexOf("--append-system-prompt") + 1]).toBe("A mermaid fence is drawn.")
  })

  test("an advisor alias becomes Claude Code's --advisor flag right after the model; none adds nothing", () => {
    const args = claudeArgs({ permission: "ask", model: "sonnet", advisor: "opus" })
    expect(args.slice(args.indexOf("--model"), args.indexOf("--model") + 4)).toEqual(["--model", "sonnet", "--advisor", "opus"])
    expect(claudeArgs({ permission: "ask", model: "sonnet" })).not.toContain("--advisor")
  })

  test("claudeContext: full adds nothing; lean keeps only MendCode's MCP servers and drops auto memory; isolated also drops CLAUDE.md, hooks and output style; no level turns off /compact", () => {
    expect(claudeContextArgs("full")).toEqual({ args: [] })
    expect(claudeContextArgs("lean")).toEqual({ args: ["--strict-mcp-config"], env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" } })
    for (const level of ["lean", "isolated"] as const) expect(claudeContextArgs(level).args).not.toContain("--disable-slash-commands")
    expect(claudeContextArgs("isolated")).toEqual({
      args: ["--strict-mcp-config", "--settings", JSON.stringify({ disableAllHooks: true, outputStyle: "default" })],
      env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" },
    })
    // Settings files keep loading in every level: permission rules and login never change.
    for (const level of ["full", "lean", "isolated"] as const) expect(claudeContextArgs(level).args).not.toContain("--setting-sources")
    // The flag-layer settings merge with fast mode's instead of one replacing the other.
    expect(mergeSettingsArgs(["--settings", JSON.stringify({ fastMode: true }), ...claudeContextArgs("isolated").args])).toContain(JSON.stringify({ fastMode: true, disableAllHooks: true, outputStyle: "default" }))
  })

  test("run limits: no CLAUDE.md and no auto memory by variable; a PR review child (both limits) also skips the checkout's settings", () => {
    expect(claudeRunLimits(undefined)).toEqual({ args: [] })
    expect(claudeRunLimits({})).toEqual({ args: [] })
    expect(claudeRunLimits({ noContextFiles: true })).toEqual({ args: [], env: { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" } })
    expect(claudeRunLimits({ noMemory: true })).toEqual({ args: [], env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" } })
    expect(claudeRunLimits({ noContextFiles: true, noMemory: true })).toEqual({ args: ["--setting-sources", "user"], env: { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" } })
  })

  test("a bare sub-agent runs none of the user's hooks, besides no CLAUDE.md, no auto memory and only the user's settings", () => {
    expect(claudeRunLimits({ noContextFiles: true, noMemory: true, noHooks: true })).toEqual({ args: ["--setting-sources", "user", "--settings", JSON.stringify({ disableAllHooks: true })], env: { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" } })
    // A PR review child keeps the user's hooks, as before.
    expect(claudeRunLimits({ noContextFiles: true, noMemory: true }).args.join(" ")).not.toContain("disableAllHooks")
    expect(mergeSettingsArgs(["--settings", JSON.stringify({ fastMode: true }), ...claudeRunLimits({ noHooks: true }).args])).toEqual(["--settings", JSON.stringify({ fastMode: true, disableAllHooks: true })])
  })

  test("a fix session in a PR's checkout loads only the user's settings, so the PR's own hooks never run; its CLAUDE.md and memory stay", () => {
    expect(claudeRunLimits({ untrustedCheckout: true })).toEqual({ args: ["--setting-sources", "user"] })
  })

  test("a PR review child's language is the flag settings layer, above the user's own `language` (live e2e: reviews of one PR in two languages)", () => {
    expect(claudeRunLimits({ noContextFiles: true, noMemory: true, untrustedCheckout: true, responseLanguage: "English" }).args).toEqual(["--setting-sources", "user", "--settings", JSON.stringify({ language: "English" })])
    // Several `--settings` objects become one, later keys winning; a settings file path stays as it is.
    expect(mergeSettingsArgs(["--model", "opus", "--settings", JSON.stringify({ fastMode: true }), "--setting-sources", "user", "--settings", JSON.stringify({ language: "English" })]))
      .toEqual(["--model", "opus", "--settings", JSON.stringify({ fastMode: true, language: "English" }), "--setting-sources", "user"])
    expect(mergeSettingsArgs(["--settings", "/etc/claude.json", "--settings", "{\"language\":\"English\"}"])).toEqual(["--settings", "/etc/claude.json", "--settings", "{\"language\":\"English\"}"])
    expect(mergeSettingsArgs(["--model", "opus"])).toEqual(["--model", "opus"])
  })

  test("a fast-mode process with a run limit's language starts with one --settings that holds both", async () => {
    const fake = fakeClaude({ onUser(api) { api.push(result()) } })
    const h = engineWith([fake], { modelFor: () => ({ model: "opus", fast: true }), sessionArgs: () => claudeRunLimits({ untrustedCheckout: true, responseLanguage: "Português" }).args })
    expect(await h.engine.runTurn(turnInput().input)).toEqual({ status: "ok" })
    const args = h.spawned[0]!.args
    expect(args.filter((arg) => arg === "--settings")).toHaveLength(1)
    expect(JSON.parse(args[args.indexOf("--settings") + 1]!)).toEqual({ fastMode: true, language: "Português" })
    h.engine.stop()
  })

  test("Claude Code's background Bash cap is lifted by default, follows processLimits.lifetimeMinutes, and yields to a value the user set", async () => {
    expect(claudeBackgroundEnv({})).toEqual({ BASH_MAX_TIMEOUT_MS: "2147483647" })
    expect(claudeBackgroundEnv({ lifetimeMinutes: 0 })).toEqual({ BASH_MAX_TIMEOUT_MS: "2147483647" })
    expect(claudeBackgroundEnv({ lifetimeMinutes: 90 })).toEqual({ BASH_MAX_TIMEOUT_MS: "5400000" })
    expect(claudeBackgroundEnv({ lifetimeMinutes: 525_600 })).toEqual({ BASH_MAX_TIMEOUT_MS: "2147483647" })
    expect(claudeBackgroundEnv({ inherited: "600000" })).toBeUndefined()
    expect(claudeBackgroundEnv({})).not.toHaveProperty("BASH_DEFAULT_TIMEOUT_MS")
    const answer = (api: FakeApi) => {
      api.push({ type: "system", subtype: "init", session_id: "cc-bg" })
      streamText(api, 0, "ok")
      api.push(result({ session_id: "cc-bg" }))
    }
    const limits: { lifetimeMinutes?: number } = {}
    const { engine, spawned } = engineWith([fakeClaude({ onUser: answer }), fakeClaude({ onUser: answer })], { env: () => claudeBackgroundEnv(limits) })
    await engine.runTurn(turnInput().input)
    expect((spawned[0] as { env?: Record<string, string> }).env).toEqual({ BASH_MAX_TIMEOUT_MS: "2147483647" })
    engine.stop()
  })

  test("the cache TTL variables are opt-in and only for 1h;the child's environment is the daemon's own with them on top", () => {
    expect(claudeCacheEnv({})).toBeUndefined()
    expect(claudeCacheEnv({ promptCacheTtl: "1h" })).toBeUndefined()
    expect(claudeCacheEnv({ claudeCacheTtl: false, promptCacheTtl: "1h" })).toBeUndefined()
    expect(claudeCacheEnv({ claudeCacheTtl: true })).toBeUndefined()
    expect(claudeCacheEnv({ claudeCacheTtl: true, promptCacheTtl: "5m" })).toBeUndefined()
    expect(claudeCacheEnv({ claudeCacheTtl: true, promptCacheTtl: "1h" })).toEqual({ CLAUDE_CODE_PROMPT_CACHE_TTL: "1h", CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: "1h" })
    const base = { PATH: "/usr/bin", HOME: "/home/u", CLAUDE_CODE_PROMPT_CACHE_TTL: "5m" }
    // Nothing to add: undefined, so the process inherits as it always did.
    expect(claudeProcessEnv(undefined, base)).toBeUndefined()
    expect(claudeProcessEnv({}, base)).toBeUndefined()
    expect(claudeProcessEnv(claudeCacheEnv({ claudeCacheTtl: true, promptCacheTtl: "1h" }), base)).toEqual({ PATH: "/usr/bin", HOME: "/home/u", CLAUDE_CODE_PROMPT_CACHE_TTL: "1h", CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: "1h" })
  })

  test.skipIf(process.platform === "win32")("a spawned process really sees the variables next to the inherited ones (`env` stands in for claude)", async () => {
    const printed = async (env: Record<string, string> | undefined) => {
      const transport = spawnClaude({ bin: "/usr/bin/env", args: [], cwd: process.cwd(), ...(env ? { env } : {}) })
      const lines: string[] = []
      for await (const line of transport.lines) lines.push(line)
      await transport.exited
      return lines
    }
    const on = await printed(claudeCacheEnv({ claudeCacheTtl: true, promptCacheTtl: "1h" }))
    expect(on).toContain("CLAUDE_CODE_PROMPT_CACHE_TTL=1h")
    expect(on).toContain("CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL=1h")
    expect(on.some((line) => line.startsWith("PATH="))).toBe(true)
    const off = await printed(claudeCacheEnv({ promptCacheTtl: "1h" }))
    // Off adds nothing: the child has the variable only if this test's own environment does.
    expect(off.some((line) => line.startsWith("CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL="))).toBe(process.env.CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL !== undefined)
    expect(off.some((line) => line.startsWith("PATH="))).toBe(true)
  })

  test("quota from a single named window, a warning, and nothing usable", () => {
    expect(claudeQuota({ status: "allowed_warning", rateLimitType: "seven_day_opus", utilization: 0.905, resetsAt: 10 }, 1)).toEqual({
      type: "quota.snapshot",
      provider: "claude",
      windows: [{ id: "seven_day_opus", label: "seven day opus", usedPercent: 90.5, resetsAt: 10_000, windowMinutes: 10080 }],
      status: "warning",
      fetchedAt: 1,
      source: "claude code rate_limit_event",
    })
    expect(claudeQuota({ status: "allowed" }, 1)).toBeUndefined()
    expect(claudeQuota(undefined, 1)).toBeUndefined()
  })

  test("tool titles and outcomes", () => {
    expect(claudeToolTitle("Edit", { file_path: "src/a.ts" })).toBe("edit: src/a.ts")
    expect(claudeToolTitle("Grep", { pattern: "TODO" })).toBe("grep: TODO")
    expect(claudeToolTitle("Skill", { skill: "design" })).toBe("skill: design")
    expect(claudeToolTitle("mcp__linear__list", {})).toBe("mcp__linear__list")
    expect(resultOutcome({ subtype: "success", terminal_reason: "completed" })).toEqual({ status: "ok" })
    expect(resultOutcome({ subtype: "error_max_turns", is_error: true })).toEqual({ status: "error", code: "claude_turn_failed", message: "[CLAUDE]: error_max_turns" })
  })
  test("a signed-out Claude Code's turn names its official login, not Claude Code's own /login that MendCode's prompt lacks", () => {
    const failed = resultOutcome({ subtype: "success", is_error: true, result: "Not logged in · Please run /login" })
    expect(signInHint(failed)).toEqual({ status: "error", code: "claude_turn_failed", message: "[CLAUDE]: Not logged in · Please run /login · sign Claude Code in from a terminal: claude auth login" })
    const other = resultOutcome({ subtype: "error_max_turns", is_error: true })
    expect(signInHint(other)).toBe(other)
  })
})

describe("claude sub-agents", () => {
  const stream = (event: Record<string, unknown>) => ({ type: "stream_event", event, parent_tool_use_id: null })
  // The shape Claude Code 2.1.296 sent for a turn that called the Agent tool (texts shortened).
  const TURN = [
    stream({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_agent", name: "Agent" } }),
    stream({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"description":"Read a.txt","subagent_type":"general-purpose","prompt":"Locate a.txt."}' } }),
    stream({ type: "content_block_stop", index: 0 }),
    { type: "system", subtype: "task_started", task_id: "a01", tool_use_id: "toolu_agent", description: "Read a.txt", subagent_type: "general-purpose", is_backgrounded: false, prompt: "Locate a.txt." },
    { type: "assistant", message: { id: "msg_1", content: [{ type: "tool_use", id: "toolu_child", name: "Read", input: { file_path: "/work/a.txt" } }] }, parent_tool_use_id: "toolu_agent" },
    { type: "system", subtype: "task_progress", task_id: "a01", tool_use_id: "toolu_agent", description: "Reading a.txt", usage: { total_tokens: 27428, tool_uses: 1, duration_ms: 1154 } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_child", content: "hello", is_error: false }] }, parent_tool_use_id: "toolu_agent" },
    { type: "system", subtype: "task_notification", task_id: "a01", tool_use_id: "toolu_agent", status: "completed", summary: "The file says hello.", usage: { total_tokens: 33406, tool_uses: 1, duration_ms: 9163 } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_agent", content: "The file says hello." }] }, parent_tool_use_id: null },
  ]

  test("the call is marked as a sub-agent and what it does are items of its thread: its prompt, its tools, and its report with what it took", () => {
    const events: EngineEvent[] = []
    const mapper = createTurnMapper({ newItemId: () => ids("item"), emit: (event) => void events.push(event), model: "claude-haiku-5-5" })
    for (const message of TURN) mapper.accept(message)
    const call = events[0] as Extract<EngineEvent, { type: "item.started" }>
    expect(call).toMatchObject({ kind: "tool_call", meta: { tool: "agent Read a.txt", subagent: true, agent: "general-purpose", background: false } })
    const inThread = events.filter((event) => "meta" in event && event.meta?.agentParent === call.itemId)
    expect(inThread.map((event) => (event.type === "item.started" ? event.kind : `done:${event.type === "item.completed" ? event.text : ""}`))).toEqual([
      "user_message", "done:Locate a.txt.", "tool_call", "done:hello", "agent_message", "done:The file says hello.",
    ])
    expect(inThread.at(-1)).toMatchObject({ status: "ok", meta: { agentEnd: true, toolCalls: 1, tokens: 33406, durationMs: 9163 } })
    expect(events.find((event) => event.type === "item.started" && event.meta?.tool === "read: /work/a.txt")).toBeDefined()
    // The call itself ends with its result, as any tool.
    expect(events.at(-1)).toMatchObject({ type: "item.completed", itemId: call.itemId, status: "ok", text: "The file says hello." })
  })

  test("a sub-agent's thinking and text are items of its thread with its model, and a report that repeats its last text is not drawn twice", () => {
    const events: EngineEvent[] = []
    const mapper = createTurnMapper({ newItemId: () => ids("item"), emit: (event) => void events.push(event), model: "claude-haiku-5-5" })
    for (const message of TURN.slice(0, 4)) mapper.accept(message)
    mapper.accept({ type: "assistant", message: { id: "msg_2", model: "claude-sonnet-5-5-20260901", content: [{ type: "thinking", thinking: "Check the file first." }, { type: "text", text: "The file says hello." }] }, parent_tool_use_id: "toolu_agent" })
    for (const message of TURN.slice(7)) mapper.accept(message)
    const call = events[0] as Extract<EngineEvent, { type: "item.started" }>
    const inThread = events.filter((event) => "meta" in event && event.meta?.agentParent === call.itemId)
    expect(inThread.map((event) => (event.type === "item.started" ? event.kind : `done:${event.type === "item.completed" ? event.text : ""}`))).toEqual([
      "user_message", "done:Locate a.txt.", "reasoning", "done:Check the file first.", "agent_message", "done:The file says hello.", "agent_message", "done:",
    ])
    expect(inThread.find((event) => event.type === "item.started" && event.kind === "reasoning")).toMatchObject({ meta: { agentModel: "claude-sonnet-5-5-20260901" } })
    // Stored events weigh what they always did: a sub-agent's step carries its parent and model, never a context figure (that would add bytes to every stored step).
    for (const event of inThread) if (event.type === "item.started") expect(Object.keys(event.meta ?? {}).filter((key) => key !== "agentParent" && key !== "agentModel")).toEqual([])
  })

  test("a sub-agent's message about a call this turn did not make is dropped, and a tool it left open closes with the turn", () => {
    const events: EngineEvent[] = []
    const mapper = createTurnMapper({ newItemId: () => ids("item"), emit: (event) => void events.push(event), model: "claude-haiku-5-5" })
    mapper.accept({ type: "assistant", message: { id: "msg_x", content: [{ type: "tool_use", id: "toolu_x", name: "Read", input: {} }] }, parent_tool_use_id: "toolu_unknown" })
    expect(events).toEqual([])
    for (const message of TURN.slice(0, 5)) mapper.accept(message)
    mapper.finish("interrupted")
    expect(events.filter((event) => event.type === "item.completed" && event.status === "interrupted")).toHaveLength(2)
  })
})

describe("claude engine background tasks", () => {
  test("each background task is reported with the command line it runs, from the call that started it (streamed or whole)", async () => {
    const fake = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        streamTool(api, 0, "toolu_bash", "Bash", { command: "while sleep 5; do date; done\necho never", description: "Tick", run_in_background: true })
        api.push({ type: "system", subtype: "task_started", task_id: "b1", tool_use_id: "toolu_bash", description: "Tick", task_type: "local_bash" })
        api.push({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_mon", name: "Monitor", input: { command: "tail -f build.log", description: "Watch" } }] }, parent_tool_use_id: null })
        api.push({ type: "system", subtype: "task_started", task_id: "m1", tool_use_id: "toolu_mon", description: "Watch", task_type: "monitor" })
        api.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "b1", task_type: "local_bash", description: "Tick" }, { task_id: "m1", task_type: "monitor", description: "Watch" }, { task_id: "x1", task_type: "local_bash", description: "Orphan" }] })
        api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_bash", content: "Command running in background with ID: b1." }] } })
        api.push(result())
      },
    })
    const reported: unknown[] = []
    const h = engineWith([fake], { notify: () => {}, onBackground: (_sessionId, tasks) => void reported.push(tasks) })
    expect(await h.engine.runTurn(turnInput().input)).toEqual({ status: "ok" })
    expect(reported.at(-1)).toEqual([
      { id: "b1", description: "Tick", kind: "local_bash", command: "while sleep 5; do date; done" },
      { id: "m1", description: "Watch", kind: "monitor", command: "Monitor: tail -f build.log" },
      { id: "x1", description: "Orphan", kind: "local_bash" },
    ])
    h.engine.stop()
  })

  test("a background command that ends after the turn: its task list is reported, the daemon gets a notice, and that notice shows the answer Claude Code gave on its own without sending anything", async () => {
    const fake = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        streamTool(api, 0, "toolu_bg", "Bash", { command: "sleep 6; echo done-bg", run_in_background: true })
        api.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "bl4urb1ok", task_type: "local_bash", description: "Run sleep 6 then echo done-bg" }] })
        api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_bg", content: "Command running in background with ID: bl4urb1ok." }] } })
        streamText(api, 1, "started")
        api.push(result())
      },
    })
    const notices: string[] = []
    const reported: unknown[] = []
    const h = engineWith([fake], { notify: (_sessionId, text) => void notices.push(text), onBackground: (_sessionId, tasks) => void reported.push(tasks) })
    const first = turnInput()
    expect(await h.engine.runTurn(first.input)).toEqual({ status: "ok" })
    expect(reported).toEqual([[{ id: "bl4urb1ok", description: "Run sleep 6 then echo done-bg", kind: "local_bash" }]])
    // The command ends with no MendCode turn open; Claude Code tells the model and answers on its own.
    fake.api.push({ type: "system", subtype: "task_notification", task_id: "bl4urb1ok", tool_use_id: "toolu_bg", status: "completed", output_file: "/tmp/tasks/bl4urb1ok.output", summary: "Background command \"Run sleep 6 then echo done-bg\" completed (exit code 0)" })
    fake.api.push({ type: "system", subtype: "background_tasks_changed", tasks: [] })
    fake.api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
    streamText(fake.api, 0, "It finished with exit code 0.")
    fake.api.push(result())
    await Bun.sleep(10)
    expect(notices).toEqual(["Background command \"Run sleep 6 then echo done-bg\" completed (exit code 0)\nOutput: /tmp/tasks/bl4urb1ok.output"])
    expect(reported.at(-1)).toEqual([])
    const userWrites = fake.written.filter((message) => message.type === "user").length
    const notice = turnInput({ sessionId: first.input.sessionId, text: notices[0]! })
    expect(await h.engine.runTurn(notice.input)).toEqual({ status: "ok" })
    expect(fake.written.filter((message) => message.type === "user").length).toBe(userWrites)
    expect(notice.events.some((event) => event.type === "item.completed" && "text" in event && event.text === "It finished with exit code 0.")).toBe(true)
    h.engine.stop()
  })

  test("a resumed process's notice about a task an earlier process left is not queued: Claude Code does not answer it, so it would reach the model as the user's words", async () => {
    const fake = fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); api.push(result()) } })
    const notices: string[] = []
    const h = engineWith([fake], { notify: (_sessionId, text) => void notices.push(text) })
    expect(await h.engine.runTurn(turnInput().input)).toEqual({ status: "ok" })
    fake.api.push({ type: "system", subtype: "task_notification", task_id: "b9old", status: "failed", output_file: "", summary: "Orphaned by a previous Claude Code process exit and reported in an aggregate summary." })
    await Bun.sleep(10)
    expect(notices).toEqual([])
    expect(h.engine.busy()).toBe(false)
    h.engine.stop()
  })

  test("the tasks a process reports killed while MendCode ends it queue no notice", async () => {
    const fake = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        api.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "b1", task_type: "local_bash", description: "Run dashboard dev server" }] })
        api.push(result())
      },
    })
    const notices: string[] = []
    const h = engineWith([fake], { notify: (_sessionId, text) => void notices.push(text) })
    expect(await h.engine.runTurn(turnInput().input)).toEqual({ status: "ok" })
    h.engine.stop("restart")
    fake.api.push({ type: "system", subtype: "task_notification", task_id: "b1", status: "killed", output_file: "", summary: "Run dashboard dev server against local API" })
    await Bun.sleep(10)
    expect(notices).toEqual([])
  })

  test("a notice for a task without an output file has no empty Output line", async () => {
    const fake = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        api.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "b2", task_type: "local_bash", description: "Run tests" }] })
        api.push(result())
      },
    })
    const notices: string[] = []
    const h = engineWith([fake], { notify: (_sessionId, text) => void notices.push(text) })
    expect(await h.engine.runTurn(turnInput().input)).toEqual({ status: "ok" })
    fake.api.push({ type: "system", subtype: "task_notification", task_id: "b2", status: "completed", output_file: "", summary: "Run tests completed" })
    await Bun.sleep(10)
    expect(notices).toEqual(["Run tests completed"])
    h.engine.stop()
  })

  test("a background agent goes on reporting after its turn: its tools and its end reach the daemon under that turn, and its launch note is not shown", async () => {
    const fake = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        streamTool(api, 0, "toolu_agent", "Agent", { description: "T7 zb-shield", subagent_type: "general-purpose", prompt: "build it", run_in_background: true })
        api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_agent", content: "Async agent launched successfully. (This tool result is internal metadata) agentId: a040b" }] } })
        streamText(api, 1, "launched")
        api.push(result())
      },
    })
    const late: Array<{ turnId: string; event: EngineEvent }> = []
    const h = engineWith([fake], { notify: () => {}, onAgentEvent: (_sessionId, turnId, event) => void late.push({ turnId, event }) })
    const first = turnInput()
    expect(await h.engine.runTurn(first.input)).toEqual({ status: "ok" })
    const call = first.events.find((event) => event.type === "item.started" && event.meta?.subagent === true)
    if (call?.type !== "item.started") throw new Error("no agent call")
    expect(first.events.find((event) => event.type === "item.completed" && event.itemId === call.itemId)).toMatchObject({ text: "running in the background" })
    fake.api.push({ type: "assistant", parent_tool_use_id: "toolu_agent", message: { content: [{ type: "tool_use", id: "toolu_read", name: "Read", input: { file_path: "/work/app/Cargo.toml" } }] } })
    fake.api.push({ type: "user", parent_tool_use_id: "toolu_agent", message: { content: [{ type: "tool_result", tool_use_id: "toolu_read", content: "[workspace]" }] } })
    fake.api.push({ type: "system", subtype: "task_notification", task_id: "a040b", tool_use_id: "toolu_agent", status: "completed", summary: "T7 done", usage: { tool_uses: 1, total_tokens: 10, duration_ms: 5 } })
    await Bun.sleep(10)
    expect(late.every((entry) => entry.turnId === first.input.turnId)).toBe(true)
    expect(late.map((entry) => [entry.event.type, "meta" in entry.event ? entry.event.meta?.agentParent : undefined])).toEqual([
      ["item.started", call.itemId], ["item.completed", call.itemId], ["item.started", call.itemId], ["item.completed", call.itemId],
    ])
    expect(late[0]!.event).toMatchObject({ meta: { tool: "read: /work/app/Cargo.toml" } })
    expect(late[3]!.event).toMatchObject({ text: "T7 done", meta: { agentEnd: true } })
    h.engine.stop()
  })

  test("a background agent whose process dies after its turn ends interrupted with the reason, and the session's background list empties", async () => {
    const fake = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        streamTool(api, 0, "toolu_agent", "Agent", { description: "Audit quotes", subagent_type: "general-purpose", prompt: "audit", run_in_background: true })
        api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_agent", content: "Async agent launched successfully. agentId: a0d1" }] } })
        api.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "a0d1", task_type: "local_agent", description: "Audit quotes" }] })
        streamText(api, 1, "launched")
        api.push(result())
      },
    })
    const late: Array<{ turnId: string; event: EngineEvent }> = []
    const reported: unknown[][] = []
    const h = engineWith([fake], { notify: () => {}, onAgentEvent: (_sessionId, turnId, event) => void late.push({ turnId, event }), onBackground: (_sessionId, tasks) => void reported.push(tasks) })
    const first = turnInput()
    expect(await h.engine.runTurn(first.input)).toEqual({ status: "ok" })
    const call = first.events.find((event) => event.type === "item.started" && event.meta?.subagent === true)
    if (call?.type !== "item.started") throw new Error("no agent call")
    // The process is killed (no task notification ever comes): the agent ends under its turn, and nothing is left running.
    fake.api.exit("Killed: 9")
    await Bun.sleep(10)
    const end = late.find((entry) => entry.event.type === "item.completed" && entry.event.meta?.agentEnd === true)
    expect(end?.turnId).toBe(first.input.turnId)
    expect(end?.event).toMatchObject({ status: "interrupted", meta: { agentParent: call.itemId, agentEnd: true, stoppedBy: "engine", endReason: "engine exited" } })
    expect(reported.at(-1)).toEqual([])
    expect(h.engine.busy()).toBe(false)
    h.engine.stop()
  })

  test("a killed process whose output a child still holds open is taken as ended once its exit grace passes: its background agent ends too", async () => {
    const clock = createVirtualClock()
    const fake = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        streamTool(api, 0, "toolu_agent", "Agent", { description: "Audit quotes", subagent_type: "general-purpose", prompt: "audit", run_in_background: true })
        api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_agent", content: "Async agent launched successfully. agentId: a0d1" }] } })
        api.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "a0d1", task_type: "local_agent", description: "Audit quotes" }] })
        api.push(result())
      },
    })
    // The process exits, but its records never end (a grandchild inherited its stdout).
    let kill!: () => void
    const exited = new Promise<number>((resolve) => (kill = () => resolve(137)))
    const held = { ...fake, transport: { ...fake.transport, exited } }
    const late: EngineEvent[] = []
    const closes: string[] = []
    const h = engineWith([held], { clock, notify: () => {}, onAgentEvent: (_sessionId, _turnId, event) => void late.push(event), onClose: (_sessionId, reason) => void closes.push(reason) })
    expect(await h.engine.runTurn(turnInput().input)).toEqual({ status: "ok" })
    kill()
    await Bun.sleep(5)
    expect(closes).toEqual([])
    clock.advance(5_000)
    await Bun.sleep(5)
    expect(closes).toEqual(["process exited"])
    expect(late.find((event) => event.type === "item.completed" && event.meta?.agentEnd === true)).toMatchObject({ status: "interrupted", meta: { endReason: "engine exited" } })
    expect(h.engine.busy()).toBe(false)
    h.engine.stop()
  })

  test("a background agent of a turn its process dies in ends interrupted inside that turn", async () => {
    const fake = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        streamTool(api, 0, "toolu_agent", "Agent", { description: "Audit quotes", subagent_type: "general-purpose", prompt: "audit", run_in_background: true })
        api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_agent", content: "Async agent launched successfully. agentId: a0d1" }] } })
        queueMicrotask(() => api.exit("Killed: 9"))
      },
    })
    const late: Array<{ turnId: string; event: EngineEvent }> = []
    const h = engineWith([fake], { notify: () => {}, onAgentEvent: (_sessionId, turnId, event) => void late.push({ turnId, event }) })
    const first = turnInput()
    expect(await h.engine.runTurn(first.input)).toMatchObject({ status: "error", code: "claude_exited" })
    const call = first.events.find((event) => event.type === "item.started" && event.meta?.subagent === true)
    if (call?.type !== "item.started") throw new Error("no agent call")
    expect(first.events.find((event) => event.type === "item.completed" && event.meta?.agentEnd === true)).toMatchObject({ status: "interrupted", meta: { agentParent: call.itemId, stoppedBy: "engine", endReason: "engine exited" } })
    expect(late).toEqual([])
    h.engine.stop()
  })

  test("a sub-agent launched before the process was replaced and started again by a message opens its own thread instead of being dropped", async () => {
    const fake = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        // No Agent call in this process: the agent was launched by an earlier process of the session, and SendMessage starts it again.
        api.push({ type: "assistant", message: { id: "msg_send", content: [{ type: "tool_use", id: "toolu_send", name: "SendMessage", input: { to: "a704", message: "go on" } }] } })
        api.push({ type: "system", subtype: "task_started", task_id: "a704", tool_use_id: "toolu_old_agent", task_type: "local_agent", description: "Opus: furnish per PLAN.md", subagent_type: "general-purpose", prompt: "go on" })
        api.push({ type: "assistant", parent_tool_use_id: "toolu_old_agent", message: { content: [{ type: "tool_use", id: "toolu_read", name: "Read", input: { file_path: "/work/app/office_furnish.py" } }] } })
        streamText(api, 1, "sent")
        api.push(result())
      },
    })
    const late: Array<{ turnId: string; event: EngineEvent }> = []
    const h = engineWith([fake], { notify: () => {}, onAgentEvent: (_sessionId, turnId, event) => void late.push({ turnId, event }) })
    const turn = turnInput()
    expect(await h.engine.runTurn(turn.input)).toEqual({ status: "ok" })
    const call = turn.events.find((event) => event.type === "item.started" && event.meta?.subagent === true)
    expect(call).toMatchObject({ kind: "tool_call", meta: { tool: "agent Opus: furnish per PLAN.md", background: true, agent: "general-purpose" } })
    if (call?.type !== "item.started") throw new Error("no adopted call")
    const own = turn.events.filter((event) => event.type === "item.started" && event.meta?.agentParent === call.itemId)
    expect(own.some((event) => event.type === "item.started" && event.meta?.tool === "read: /work/app/office_furnish.py")).toBe(true)
    // It keeps reporting after the turn: the turn's mapper stays for it.
    fake.api.push({ type: "system", subtype: "task_notification", task_id: "a704", tool_use_id: "toolu_old_agent", status: "completed", summary: "furnished", usage: { tool_uses: 3, total_tokens: 10, duration_ms: 5 } })
    await Bun.sleep(10)
    expect(late.at(-1)?.event).toMatchObject({ text: "furnished", meta: { agentParent: call.itemId, agentEnd: true } })
    h.engine.stop()
  })

  test("an agent a message starts again in a new process (its notice names the message's call, its records its first call and its agent id) fills one thread and ends there", async () => {
    const fake = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        // Streamed first, as the real process does: the mapper then knows the call and must key the agent by its id.
        streamTool(api, 0, "toolu_send", "SendMessage", { to: "a525", message: "phase two" })
        api.push({ type: "assistant", message: { id: "msg_send", content: [{ type: "tool_use", id: "toolu_send", name: "SendMessage", input: { to: "a525", message: "phase two" } }] } })
        api.push({ type: "system", subtype: "task_started", task_id: "a525", tool_use_id: "toolu_send", task_type: "local_agent", description: "Fable redesigns Markets", subagent_type: "claude", prompt: "phase two" })
        api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_send", content: "Resuming agent a525" }] } })
        streamText(api, 1, "sent")
        api.push(result())
      },
    })
    const late: Array<{ turnId: string; event: EngineEvent }> = []
    const h = engineWith([fake], { notify: () => {}, onAgentEvent: (_sessionId, turnId, event) => void late.push({ turnId, event }) })
    const turn = turnInput()
    expect(await h.engine.runTurn(turn.input)).toEqual({ status: "ok" })
    const call = turn.events.find((event) => event.type === "item.started" && event.meta?.subagent === true)
    expect(call).toMatchObject({ kind: "tool_call", meta: { tool: "agent Fable redesigns Markets", background: true } })
    if (call?.type !== "item.started") throw new Error("no adopted call")
    const prompt = turn.events.filter((event) => event.type === "item.completed" && event.meta?.agentParent === call.itemId)
    expect(prompt.map((event) => event.type === "item.completed" ? event.text : "")).toEqual(["phase two"])
    // After the turn, its records (first call's id, its agent id) and its end (the message's call) reach the same thread.
    fake.api.push({ type: "assistant", parent_tool_use_id: "toolu_first_agent", agent_id: "a525", message: { content: [{ type: "tool_use", id: "toolu_read", name: "Read", input: { file_path: "/work/app/markets.ts" } }] } })
    fake.api.push({ type: "system", subtype: "task_notification", task_id: "a525", tool_use_id: "toolu_send", status: "completed", summary: "phase two done", usage: { tool_uses: 1, total_tokens: 10, duration_ms: 5 } })
    await Bun.sleep(10)
    expect(late.map((entry) => "meta" in entry.event ? entry.event.meta?.agentParent : undefined).every((parent) => parent === call.itemId)).toBe(true)
    expect(late[0]!.event).toMatchObject({ type: "item.started", meta: { tool: "read: /work/app/markets.ts" } })
    expect(late.at(-1)!.event).toMatchObject({ text: "phase two done", meta: { agentEnd: true } })
    h.engine.stop()
  })

  test("an ended agent a later turn's message starts again in the same process shows the message once, then its work and second end in its first thread", async () => {
    let turns = 0
    const fake = fakeClaude({
      onUser(api) {
        turns++
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        if (turns === 1) {
          streamTool(api, 0, "toolu_agent", "Agent", { description: "Markets", subagent_type: "general-purpose", prompt: "build it", run_in_background: true })
          api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_agent", content: "Async agent launched successfully. agentId: a694" }] } })
          api.push({ type: "system", subtype: "task_started", task_id: "a694", tool_use_id: "toolu_agent", task_type: "local_agent", description: "Markets", prompt: "build it" })
        } else {
          api.push({ type: "assistant", message: { id: "msg_send", content: [{ type: "tool_use", id: "toolu_send", name: "SendMessage", input: { to: "a694", message: "phase two" } }] } })
          api.push({ type: "system", subtype: "task_started", task_id: "a694", tool_use_id: "toolu_send", task_type: "local_agent", description: "Markets", prompt: "phase two" })
          api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_send", content: "Resuming agent a694" }] } })
        }
        streamText(api, 1, "ok")
        api.push(result())
      },
    })
    const late: Array<{ turnId: string; event: EngineEvent }> = []
    const h = engineWith([fake], { notify: () => {}, onAgentEvent: (_sessionId, turnId, event) => void late.push({ turnId, event }) })
    const first = turnInput()
    expect(await h.engine.runTurn(first.input)).toEqual({ status: "ok" })
    const call = first.events.find((event) => event.type === "item.started" && event.meta?.subagent === true)
    if (call?.type !== "item.started") throw new Error("no agent call")
    fake.api.push({ type: "system", subtype: "task_notification", task_id: "a694", tool_use_id: "toolu_agent", status: "completed", summary: "first round done", usage: { tool_uses: 1, total_tokens: 10, duration_ms: 5 } })
    await Bun.sleep(10)
    const second = turnInput({ sessionId: first.input.sessionId })
    expect(await h.engine.runTurn(second.input)).toEqual({ status: "ok" })
    expect(second.events.some((event) => event.type === "item.started" && event.meta?.subagent === true)).toBe(false)
    const resumedFrom = late.length
    fake.api.push({ type: "assistant", parent_tool_use_id: "toolu_agent", agent_id: "a694", message: { content: [{ type: "tool_use", id: "toolu_read", name: "Read", input: { file_path: "/work/app/markets.ts" } }] } })
    fake.api.push({ type: "system", subtype: "task_notification", task_id: "a694", tool_use_id: "toolu_send", status: "completed", summary: "phase two done", usage: { tool_uses: 2, total_tokens: 20, duration_ms: 9 } })
    await Bun.sleep(10)
    const everything = [...first.events, ...second.events, ...late.map((entry) => entry.event)]
    const messages = everything.filter((event) => event.type === "item.completed" && event.meta?.agentParent === call.itemId && event.text === "phase two")
    expect(messages).toHaveLength(1)
    expect(late.slice(resumedFrom).every((entry) => "meta" in entry.event && entry.event.meta?.agentParent === call.itemId)).toBe(true)
    expect(late.slice(resumedFrom)[0]!.event).toMatchObject({ type: "item.started", meta: { tool: "read: /work/app/markets.ts" } })
    expect(late.at(-1)!.event).toMatchObject({ text: "phase two done", meta: { agentEnd: true } })
    h.engine.stop()
  })

  test("a message the main agent sends to a running sub-agent shows once in that sub-agent's thread, also from a later turn", async () => {
    const sendMessage = (id: string) => ({ type: "assistant", message: { id: `msg_${id}`, content: [{ type: "tool_use", id, name: "SendMessage", input: { to: "a5c8", summary: "fix", message: "caso-87 is part of what is wrong" } }] } })
    let turns = 0
    const fake = fakeClaude({
      onUser(api) {
        turns++
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        if (turns === 1) {
          streamTool(api, 0, "toolu_agent", "Agent", { description: "Office layout", subagent_type: "general-purpose", prompt: "plan it", run_in_background: true })
          api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_agent", content: "Async agent launched successfully. agentId: a5c8" }] } })
        } else {
          api.push(sendMessage("toolu_send"))
          api.push(sendMessage("toolu_send"))
        }
        streamText(api, 1, "ok")
        api.push(result())
      },
    })
    const late: Array<{ turnId: string; event: EngineEvent }> = []
    const h = engineWith([fake], { notify: () => {}, onAgentEvent: (_sessionId, turnId, event) => void late.push({ turnId, event }) })
    const first = turnInput()
    expect(await h.engine.runTurn(first.input)).toEqual({ status: "ok" })
    const call = first.events.find((event) => event.type === "item.started" && event.meta?.subagent === true)
    if (call?.type !== "item.started") throw new Error("no agent call")
    const second = turnInput({ sessionId: first.input.sessionId })
    expect(await h.engine.runTurn(second.input)).toEqual({ status: "ok" })
    const shown = [...first.events, ...second.events, ...late.map((entry) => entry.event)].filter((event) => event.type === "item.completed" && event.meta?.sentToAgent === true)
    expect(shown).toHaveLength(1)
    expect(shown[0]).toMatchObject({ text: "caso-87 is part of what is wrong", meta: { agentParent: call.itemId } })
    h.engine.stop()
  })

  test("a background agent started again by a message after it ended keeps writing to its own thread, and its second end is reported too", async () => {
    const fake = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        streamTool(api, 0, "toolu_agent", "Agent", { description: "Report redesign", subagent_type: "general-purpose", prompt: "build it", run_in_background: true })
        api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_agent", content: "Async agent launched successfully. agentId: a694" }] } })
        streamText(api, 1, "launched")
        api.push(result())
      },
    })
    const late: Array<{ turnId: string; event: EngineEvent }> = []
    const h = engineWith([fake], { notify: () => {}, onAgentEvent: (_sessionId, turnId, event) => void late.push({ turnId, event }) })
    const first = turnInput()
    expect(await h.engine.runTurn(first.input)).toEqual({ status: "ok" })
    fake.api.push({ type: "system", subtype: "task_notification", task_id: "a694", tool_use_id: "toolu_agent", status: "completed", summary: "first round done", usage: { tool_uses: 1, total_tokens: 10, duration_ms: 5 } })
    await Bun.sleep(10)
    expect(late.at(-1)!.event).toMatchObject({ text: "first round done", meta: { agentEnd: true } })
    // The coordinator's message starts the ended agent again: its new work and its second end still reach its thread.
    const resumedFrom = late.length
    fake.api.push({ type: "assistant", parent_tool_use_id: "toolu_agent", message: { content: [{ type: "tool_use", id: "toolu_edit", name: "Read", input: { file_path: "/work/app/report.py" } }] } })
    fake.api.push({ type: "system", subtype: "task_notification", task_id: "a694", tool_use_id: "toolu_agent", status: "completed", summary: "second round done", usage: { tool_uses: 2, total_tokens: 20, duration_ms: 9 } })
    await Bun.sleep(10)
    const call = late[0]!.event.type === "item.started" ? late[0]!.event.meta?.agentParent : undefined
    expect(late.slice(resumedFrom).map((entry) => entry.event.type === "item.completed" || entry.event.type === "item.started" ? entry.event.meta?.agentParent : undefined).every((parent) => parent === call)).toBe(true)
    expect(late.slice(resumedFrom)[0]!.event).toMatchObject({ type: "item.started", meta: { tool: "read: /work/app/report.py" } })
    expect(late.at(-1)!.event).toMatchObject({ text: "second round done", meta: { agentEnd: true } })
    h.engine.stop()
  })

  test("a background agent's own long Bash call (Claude Code 2.1.317 reports it as a task owned by the sub-agent) stays in the agent's thread and never becomes a notice for the main agent", async () => {
    const fake = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        streamTool(api, 0, "toolu_agent", "Agent", { description: "B1 diff wrap", subagent_type: "general-purpose", prompt: "compare", run_in_background: true })
        api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_agent", content: "Async agent launched successfully. agentId: a2a7" }] } })
        api.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "a2a7", task_type: "local_agent", description: "B1 diff wrap" }] })
        streamText(api, 1, "launched")
        api.push(result())
      },
    })
    const notices: string[] = []
    const late: EngineEvent[] = []
    const h = engineWith([fake], { notify: (_sessionId, text) => void notices.push(text), onAgentEvent: (_sessionId, _turnId, event) => void late.push(event) })
    const first = turnInput()
    expect(await h.engine.runTurn(first.input)).toEqual({ status: "ok" })
    const command = "cd /tmp/b1 && gh search code --repo sst/opencode \"diffWrapMode\" --limit 5"
    // As recorded from Claude Code 2.1.317: the sub-agent's foreground Bash gets a task of its own once it runs a few seconds.
    fake.api.push({ type: "assistant", parent_tool_use_id: "toolu_agent", message: { content: [{ type: "tool_use", id: "toolu_bash", name: "Bash", input: { command } }] } })
    fake.api.push({ type: "system", subtype: "task_started", task_id: "brchy3yfk", owned_by_subagent: true, tool_use_id: "toolu_bash", description: command, is_backgrounded: false, parent_task_id: "a2a7", task_type: "local_bash" })
    fake.api.push({ type: "system", subtype: "task_notification", task_id: "brchy3yfk", tool_use_id: "toolu_bash", status: "completed", output_file: "", summary: command })
    fake.api.push({ type: "user", parent_tool_use_id: "toolu_agent", message: { content: [{ type: "tool_result", tool_use_id: "toolu_bash", content: "anomalyco/opencode" }] } })
    await Bun.sleep(10)
    expect(notices).toEqual([])
    expect(late.map((event) => event.type)).toEqual(["item.started", "item.completed"])
    expect(late[0]).toMatchObject({ meta: { tool: `shell: ${command}` } })
    // The agent's own end is still the notice Claude Code answers.
    fake.api.push({ type: "system", subtype: "task_notification", task_id: "a2a7", tool_use_id: "toolu_agent", status: "completed", output_file: "/tmp/tasks/a2a7.output", summary: "ok", usage: { tool_uses: 1 } })
    await Bun.sleep(10)
    expect(notices).toEqual(["ok\nOutput: /tmp/tasks/a2a7.output"])
    h.engine.stop()
  })

  test("a background agent's background shell ends while the user sends a message: no notice turn opens, and the message goes out at once", async () => {
    let calls = 0
    const fake = fakeClaude({
      onUser(api) {
        calls++
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        if (calls === 1) {
          streamTool(api, 0, "toolu_agent", "Agent", { description: "B1", subagent_type: "general-purpose", prompt: "run it in the background", run_in_background: true })
          api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_agent", content: "Async agent launched successfully. agentId: a7dd" }] } })
        }
        streamText(api, 1, calls === 1 ? "launched" : "answered")
        api.push(result())
      },
    })
    const notices: string[] = []
    const h = engineWith([fake], { notify: (_sessionId, text) => void notices.push(text) })
    const first = turnInput()
    expect(await h.engine.runTurn(first.input)).toEqual({ status: "ok" })
    // As recorded from Claude Code 2.1.317: the sub-agent's `run_in_background` Bash is a task owned by the sub-agent too.
    fake.api.push({ type: "assistant", parent_tool_use_id: "toolu_agent", message: { content: [{ type: "tool_use", id: "toolu_bg", name: "Bash", input: { command: "sleep 8; echo done-bg", run_in_background: true } }] } })
    fake.api.push({ type: "system", subtype: "task_started", task_id: "bfhn1fqzd", owned_by_subagent: true, tool_use_id: "toolu_bg", description: "Run delayed echo in background", is_backgrounded: true, parent_task_id: "a7dd", task_type: "local_bash" })
    // Claude Code lists it among the process's background tasks as well: being listed does not make its end the main agent's.
    fake.api.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "a7dd", task_type: "local_agent", description: "B1" }, { task_id: "bfhn1fqzd", task_type: "local_bash", description: "Run delayed echo in background", parent_task_id: "a7dd" }] })
    fake.api.push({ type: "system", subtype: "task_notification", task_id: "bfhn1fqzd", tool_use_id: "toolu_bg", status: "completed", output_file: "", summary: "Background command \"Run delayed echo in background\" completed (exit code 0)" })
    await Bun.sleep(10)
    expect(notices).toEqual([])
    const sent = h.engine.runTurn(turnInput({ sessionId: first.input.sessionId, text: "next" }).input)
    expect(await Promise.race([sent, Bun.sleep(200).then(() => "held")])).toEqual({ status: "ok" })
    expect(notices).toEqual([])
    h.engine.stop()
  })

  test("an agent Claude Code sends to the background on its own (async_launched, no run_in_background) is a background agent: bg call, reports after its turn", async () => {
    const fake = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        streamTool(api, 0, "toolu_agent", "Agent", { description: "Re-verify table", subagent_type: "general-purpose", prompt: "check it" })
        api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_agent", content: "Async agent launched successfully. agentId: ad41" }] }, tool_use_result: { isAsync: true, status: "async_launched", agentId: "ad41" } })
        streamText(api, 1, "launched")
        api.push(result())
      },
    })
    const late: EngineEvent[] = []
    const h = engineWith([fake], { notify: () => {}, onAgentEvent: (_sessionId, _turnId, event) => void late.push(event) })
    const first = turnInput()
    expect(await h.engine.runTurn(first.input)).toEqual({ status: "ok" })
    const call = first.events.find((event) => event.type === "item.started" && event.meta?.subagent === true)
    if (call?.type !== "item.started") throw new Error("no agent call")
    expect(first.events.find((event) => event.type === "item.completed" && event.itemId === call.itemId)).toMatchObject({ text: "running in the background", meta: { subagent: true, background: true, tool: "agent Re-verify table" } })
    fake.api.push({ type: "system", subtype: "task_notification", task_id: "ad41", tool_use_id: "toolu_agent", status: "completed", summary: "table ok", usage: { tool_uses: 3 } })
    await Bun.sleep(10)
    expect(late.at(-1)).toMatchObject({ type: "item.completed", status: "ok", text: "table ok", meta: { agentParent: call.itemId, agentEnd: true } })
    h.engine.stop()
  })

  test("a message Claude Code queues behind its own run (a resumed session's notice of unfinished agents) gets its own answer, not that run's empty result", async () => {
    const fake = fakeClaude({
      onUser(api) {
        const uuid = fake.written.filter((message) => message.type === "user").at(-1)!.uuid
        api.push({ type: "system", subtype: "task_notification", task_id: "ad41", status: "stopped", summary: "2 background agents didn't finish before the previous session ended" })
        api.push({ type: "command_lifecycle", command_uuid: uuid, state: "queued" })
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        api.push(result({ result: "" }))
        api.push({ type: "command_lifecycle", command_uuid: uuid, state: "started" })
        streamText(api, 0, "Relaunching both agents.")
        api.push(result())
        api.push({ type: "command_lifecycle", command_uuid: uuid, state: "completed" })
      },
    })
    const h = engineWith([fake], { notify: () => {} })
    const turn = turnInput({ text: "relaunch them" })
    expect(await h.engine.runTurn(turn.input)).toEqual({ status: "ok" })
    expect(turn.events.some((event) => event.type === "item.completed" && "text" in event && event.text === "Relaunching both agents.")).toBe(true)
    h.engine.stop()
  })

  test("esc ends every background agent as cancelled and stopped by the user, this turn's and an earlier turn's; Claude Code's late notice adds no second end", async () => {
    const controller = new AbortController()
    let turns = 0
    const fake = fakeClaude({
      onUser(api) {
        turns++
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        const id = `toolu_agent${turns}`
        streamTool(api, 0, id, "Agent", { description: `Agent ${turns}`, subagent_type: "general-purpose", prompt: "work", run_in_background: true })
        api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "Async agent launched successfully." }] } })
        if (turns === 1) { streamText(api, 1, "launched"); api.push(result()); return }
        streamTool(api, 1, "toolu_sleep", "Bash", { command: "sleep 60" })
        setTimeout(() => controller.abort(), 10)
      },
      onControl(api, request) {
        if (request.subtype === "interrupt") queueMicrotask(() => api.push(result({ terminal_reason: "aborted_tools" })))
        return {}
      },
    })
    const late: EngineEvent[] = []
    const h = engineWith([fake], { notify: () => {}, onAgentEvent: (_sessionId, _turnId, event) => void late.push(event) })
    const first = turnInput()
    expect(await h.engine.runTurn(first.input)).toEqual({ status: "ok" })
    const second = turnInput({ sessionId: first.input.sessionId, signal: controller.signal })
    expect(await h.engine.runTurn(second.input)).toEqual({ status: "ok" })
    const callOf = (events: EngineEvent[]) => { const call = events.find((event) => event.type === "item.started" && event.meta?.subagent === true); return call?.type === "item.started" ? call.itemId : undefined }
    const ended = (events: EngineEvent[], parent: unknown) => events.filter((event) => event.type === "item.completed" && event.meta?.agentEnd === true && event.meta?.agentParent === parent)
    expect(ended(second.events, callOf(second.events))).toEqual([expect.objectContaining({ status: "cancelled", meta: { agentParent: callOf(second.events), agentEnd: true, stoppedBy: "user" } })])
    expect(ended(late, callOf(first.events))).toEqual([expect.objectContaining({ status: "cancelled", meta: expect.objectContaining({ stoppedBy: "user" }) })])
    fake.api.push({ type: "system", subtype: "task_notification", task_id: "a2", tool_use_id: "toolu_agent2", status: "killed", summary: "stopped" })
    await Bun.sleep(10)
    expect(ended([...second.events, ...late], callOf(second.events))).toHaveLength(1)
    h.engine.stop()
  })

  test("a stop that spares the agents asks Claude Code to keep background agents running and ends none of them; they report after the turn", async () => {
    const controller = new AbortController()
    const interrupts: Array<Record<string, unknown>> = []
    const fake = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        streamTool(api, 0, "toolu_agent1", "Agent", { description: "Agent 1", subagent_type: "general-purpose", prompt: "work", run_in_background: true })
        api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_agent1", content: "Async agent launched successfully." }] } })
        streamTool(api, 1, "toolu_sleep", "Bash", { command: "sleep 60" })
        setTimeout(() => controller.abort(SPARE_AGENTS), 10)
      },
      onControl(api, request) {
        if (request.subtype === "interrupt") {
          interrupts.push(request)
          queueMicrotask(() => api.push(result({ terminal_reason: "aborted_tools" })))
        }
        return {}
      },
    })
    const late: EngineEvent[] = []
    const h = engineWith([fake], { notify: () => {}, onAgentEvent: (_sessionId, _turnId, event) => void late.push(event) })
    const turn = turnInput({ signal: controller.signal })
    expect(await h.engine.runTurn(turn.input)).toEqual({ status: "ok" })
    expect(interrupts).toEqual([{ subtype: "interrupt", spare_background_tasks: true }])
    expect(turn.events.some((event) => event.type === "item.completed" && event.meta?.agentEnd === true)).toBe(false)
    // The agent keeps running in Claude Code; its later end still reaches MendCode, under the turn that started it.
    fake.api.push({ type: "system", subtype: "task_notification", task_id: "a1", tool_use_id: "toolu_agent1", status: "completed", summary: "done" })
    await Bun.sleep(10)
    expect(late.some((event) => event.type === "item.completed" && event.meta?.agentEnd === true)).toBe(true)
    h.engine.stop()
  })

  test("send now hands the message to the running turn with Claude Code's send_now interrupt, so background agents keep running; the message's own turn adopts the answer", async () => {
    const fake = fakeClaude({
      onUser(api, content) {
        if (content.some((part: any) => part.text === "New info")) return
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        streamTool(api, 0, "toolu_agent", "Agent", { description: "Auditor", subagent_type: "general-purpose", prompt: "audit", run_in_background: true })
        api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_agent", content: "Async agent launched successfully." }] } })
        streamTool(api, 1, "toolu_sleep", "Bash", { command: "sleep 60" })
      },
      onControl(api, request) {
        if (request.subtype === "interrupt" && request.send_now) queueMicrotask(() => {
          api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_sleep", content: "Moved to the background." }] } })
          api.push(result())
          api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
          streamText(api, 0, "Got the new info.")
          api.push(result())
        })
        return { still_queued: [] }
      },
    })
    const h = engineWith([fake], { notify: () => {}, onAgentEvent: () => {} })
    const first = turnInput()
    let sendNow: ((message: { text: string; attachments: [] }) => boolean) | undefined
    first.input.onSendNow = (handler) => { sendNow = handler }
    const running = h.engine.runTurn(first.input)
    await Bun.sleep(10)
    expect(sendNow?.({ text: "New info", attachments: [] })).toBe(true)
    expect(await running).toEqual({ status: "ok" })
    const message = fake.written.find((written) => written.type === "user" && written.message.content.some((part: any) => part.text === "New info"))
    expect(message?.uuid).toBeString()
    const interrupts = fake.written.filter((written) => written.request?.subtype === "interrupt")
    expect(interrupts.map((written) => written.request)).toEqual([{ subtype: "interrupt", send_now: true, for_user_message_uuids: [message.uuid] }])
    const writes = fake.written.filter((written) => written.type === "user").length
    const next = turnInput({ sessionId: first.input.sessionId, text: "New info" })
    expect(await h.engine.runTurn(next.input)).toEqual({ status: "ok" })
    expect(fake.written.filter((written) => written.type === "user").length).toBe(writes)
    expect(next.events.some((event) => event.type === "item.completed" && "text" in event && event.text === "Got the new info.")).toBe(true)
    h.engine.stop()
  })

  test("send now that Claude Code takes into the running turn ends that turn where the message starts, so the answer follows the message", async () => {
    const fake = fakeClaude({
      onUser(api, content) {
        if (content.some((part: any) => part.text === "New info")) return
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        streamTool(api, 0, "toolu_curl", "Bash", { command: "curl example.test" })
      },
      onControl(api, request) {
        if (request.subtype === "interrupt" && request.send_now) queueMicrotask(() => {
          api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_curl", content: "ok" }] } })
          api.push({ type: "command_lifecycle", command_uuid: request.for_user_message_uuids[0], state: "started" })
          streamText(api, 0, "Got the new info.")
          api.push(result())
        })
        return { still_queued: [], send_now: "delivering" }
      },
    })
    const h = engineWith([fake], { notify: () => {} })
    const first = turnInput()
    let sendNow: ((message: { text: string; attachments: [] }) => boolean) | undefined
    first.input.onSendNow = (handler) => { sendNow = handler }
    const running = h.engine.runTurn(first.input)
    await Bun.sleep(10)
    expect(sendNow?.({ text: "New info", attachments: [] })).toBe(true)
    expect(await running).toEqual({ status: "ok" })
    await Bun.sleep(10)
    expect(first.events.some((event) => event.type === "item.completed" && "text" in event && event.text === "Got the new info.")).toBe(false)
    const next = turnInput({ sessionId: first.input.sessionId, text: "New info" })
    expect(await h.engine.runTurn(next.input)).toEqual({ status: "ok" })
    expect(next.events.some((event) => event.type === "item.completed" && "text" in event && event.text === "Got the new info.")).toBe(true)
    h.engine.stop()
  })

  test("a message queued while the turn runs goes to Claude Code at the next tool result and is answered inside the same turn", async () => {
    const fake = fakeClaude({
      onUser(api, content) {
        const queued = fake.written.at(-1)
        if (content.some((part: any) => part.text === "Also say BANANA")) {
          queueMicrotask(() => {
            api.push({ type: "command_lifecycle", command_uuid: queued.uuid, state: "started" })
            streamText(api, 0, "DONE BANANA")
            api.push({ type: "command_lifecycle", command_uuid: queued.uuid, state: "completed" })
            api.push(result())
          })
          return
        }
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        api.push({ type: "command_lifecycle", command_uuid: queued.uuid, state: "started" })
        streamTool(api, 0, "toolu_sleep", "Bash", { command: "sleep 8" })
        api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_sleep", content: "" }] } })
      },
    })
    const h = engineWith([fake], { notify: () => {} })
    const turn = turnInput()
    let offered = false
    turn.input.takeQueued = async () => (offered ? undefined : ((offered = true), { text: "Also say BANANA", attachments: [] }))
    expect(await h.engine.runTurn(turn.input)).toEqual({ status: "ok" })
    const steered = fake.written.filter((message) => message.type === "user").at(-1)
    expect(steered.message.content).toEqual([{ type: "text", text: "Also say BANANA" }])
    expect(fake.written.some((message) => message.request?.subtype === "interrupt")).toBe(false)
    expect(turn.events.some((event) => event.type === "item.completed" && "text" in event && event.text === "DONE BANANA")).toBe(true)
    h.engine.stop()
  })

  test("a message queued while a tool runs is written to Claude Code before that tool's result, so it is read with that result", async () => {
    for (const when of ["before the tool started", "while the tool runs"] as const) {
      let toolResultSent = false
      let writtenBeforeResult = false
      const fake = fakeClaude({
        onUser(api, content) {
          if (content.some((part: any) => part.text === "Also say BANANA")) {
            writtenBeforeResult = !toolResultSent
            const queued = fake.written.at(-1)
            api.push({ type: "command_lifecycle", command_uuid: queued.uuid, state: "queued" })
            toolResultSent = true
            api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_sleep", content: "" }] } })
            api.push({ type: "command_lifecycle", command_uuid: queued.uuid, state: "started" })
            streamText(api, 0, "DONE BANANA")
            api.push({ type: "command_lifecycle", command_uuid: queued.uuid, state: "completed" })
            api.push(result())
            return
          }
          api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
          api.push({ type: "command_lifecycle", command_uuid: fake.written.at(-1).uuid, state: "started" })
          // The tool runs until the message comes: its result is only sent with the message (or never, failing the turn's wait).
          streamTool(api, 0, "toolu_sleep", "Bash", { command: "sleep 8" })
        },
      })
      const h = engineWith([fake], { notify: () => {} })
      const turn = turnInput()
      let available = when === "before the tool started"
      let offered = false
      let tell: (() => void) | undefined
      const asked: Array<{ whileTools?: boolean } | undefined> = []
      const reads: string[] = []
      turn.input.onQueued = (handler) => { tell = handler }
      turn.input.takeQueued = async (options) => {
        asked.push(options)
        return !available || offered ? undefined : ((offered = true), { text: "Also say BANANA", attachments: [], read: (started: boolean) => void reads.push(`${started}:${toolResultSent}`) })
      }
      const running = h.engine.runTurn(turn.input)
      if (when === "while the tool runs") {
        for (let wait = 0; wait < 200 && !asked.length; wait++) await Bun.sleep(5)
        available = true
        tell?.()
      }
      expect(await running).toEqual({ status: "ok" })
      expect(writtenBeforeResult).toBe(true)
      expect(asked[0]).toEqual({ whileTools: true })
      // Told once Claude Code takes it in (after the tool's result), so it shows as queued until then.
      expect(reads).toEqual(["true:true"])
      expect(turn.events.some((event) => event.type === "item.completed" && "text" in event && event.text === "DONE BANANA")).toBe(true)
      h.engine.stop()
    }
  })

  test("a turn whose result comes while a steered message still waits ends with the answer to that message, not before", async () => {
    let steeredUuid = ""
    const fake = fakeClaude({
      onUser(api, content) {
        if (content.some((part: any) => part.text === "One more thing")) {
          steeredUuid = fake.written.at(-1).uuid
          api.push({ type: "command_lifecycle", command_uuid: steeredUuid, state: "queued" })
          api.push(result())
          queueMicrotask(() => {
            api.push({ type: "command_lifecycle", command_uuid: steeredUuid, state: "started" })
            streamText(api, 0, "Here is the one more thing.")
            api.push(result())
          })
          return
        }
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        api.push({ type: "command_lifecycle", command_uuid: fake.written.at(-1).uuid, state: "started" })
        streamTool(api, 0, "toolu_ls", "Bash", { command: "ls" })
        api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_ls", content: "a" }] } })
      },
    })
    const h = engineWith([fake], { notify: () => {} })
    const turn = turnInput()
    let offered = false
    turn.input.takeQueued = async () => (offered ? undefined : ((offered = true), { text: "One more thing", attachments: [] }))
    expect(await h.engine.runTurn(turn.input)).toEqual({ status: "ok" })
    expect(turn.events.some((event) => event.type === "item.completed" && "text" in event && event.text === "Here is the one more thing.")).toBe(true)
    h.engine.stop()
  })

  test("an agent call whose long prompt comes before its description is named by the description once its input is whole", async () => {
    const fake = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        streamTool(api, 0, "toolu_agent", "Agent", { prompt: "x".repeat(2_000), description: "G1Lit lighting profile", subagent_type: "general-purpose", run_in_background: true })
        api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_agent", content: "Async agent launched successfully." }] } })
        api.push(result())
      },
    })
    const h = engineWith([fake], { notify: () => {}, onAgentEvent: () => {} })
    const turn = turnInput()
    expect(await h.engine.runTurn(turn.input)).toEqual({ status: "ok" })
    const started = turn.events.find((event) => event.type === "item.started" && event.kind === "tool_call")
    expect(started).toMatchObject({ meta: { subagent: true } })
    expect(started && "meta" in started ? started.meta?.tool : undefined).not.toBe("agent G1Lit lighting profile")
    expect(turn.events.find((event) => event.type === "item.completed" && "itemId" in event && started && "itemId" in started && event.itemId === started.itemId)).toMatchObject({ meta: { tool: "agent G1Lit lighting profile", background: true } })
    h.engine.stop()
  })

  test("/env credentials reach the Claude Code process and its prompt names them; new ones restart an idle process", async () => {
    const answer = (api: any) => {
      api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
      streamText(api, 0, "ok")
      api.push(result())
    }
    let environment: { values: Record<string, string>; note: string } | undefined = { values: { INSTABOX_KEY: "ib-secret" }, note: "MendCode credentials (set by the user in /env) are in your shell's environment: INSTABOX_KEY." }
    const h = engineWith([fakeClaude({ onUser: answer }), fakeClaude({ onUser: answer })], { environment: () => environment })
    const first = turnInput()
    expect(await h.engine.runTurn(first.input)).toEqual({ status: "ok" })
    expect((h.spawned[0] as any).env).toMatchObject({ INSTABOX_KEY: "ib-secret" })
    expect(h.spawned[0]!.args.join(" ")).toContain("environment: INSTABOX_KEY.")
    expect(h.spawned[0]!.args.join(" ")).not.toContain("ib-secret")
    expect(await h.engine.runTurn(turnInput({ sessionId: first.input.sessionId }).input)).toEqual({ status: "ok" })
    expect(h.spawned).toHaveLength(1)
    environment = { values: { INSTABOX_KEY: "ib-rotated" }, note: environment.note }
    expect(await h.engine.runTurn(turnInput({ sessionId: first.input.sessionId }).input)).toEqual({ status: "ok" })
    expect(h.spawned).toHaveLength(2)
    expect((h.spawned[1] as any).env).toMatchObject({ INSTABOX_KEY: "ib-rotated" })
    h.engine.stop()
  })

  test("an /env save reaches a running Claude Code process's next Bash command without a restart; a removal unsets it; nothing stays on disk", async () => {
    const answer = (api: any) => {
      api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
      streamText(api, 0, "ok")
      api.push(result())
    }
    const folder = mkdtempSync(path.join(tmpdir(), "mend-claude-env-test-"))
    const updates = path.join(folder, "updates")
    let environment: { values: Record<string, string>; note: string } | undefined
    let listener: (() => void) | undefined
    const h = engineWith([fakeClaude({ onUser: answer })], { environment: () => environment, environmentDir: updates, onEnvironmentChange: (next) => { listener = next; return () => void (listener = undefined) } })
    // What Claude Code does before each Bash command: source CLAUDE_ENV_FILE in the shell that runs it.
    const bash = (env: Record<string, string>, command: string) => {
      const run = Bun.spawnSync(["/bin/sh", "-c", `. "$CLAUDE_ENV_FILE"; ${command}`], { env: { PATH: "/usr/bin:/bin", ...env } })
      return run.stdout.toString()
    }
    try {
      // The session was open before the credential existed: its process started with none.
      const first = turnInput()
      expect(await h.engine.runTurn(first.input)).toEqual({ status: "ok" })
      const env = (h.spawned[0] as any).env as Record<string, string>
      expect(env.CLAUDE_ENV_FILE).toStartWith(updates)
      expect(bash(env, `printf '%s' "\${FIXTURE_TOKEN-unset}"`)).toBe("unset")
      // Saved while the process runs: its next command has it, with quotes and newlines intact, and the process was not replaced.
      environment = { values: { FIXTURE_TOKEN: "pk.fixture'with\"quotes $HOME\nline" }, note: "names" }
      listener!()
      expect(bash(env, `printf '%s' "$FIXTURE_TOKEN"`)).toBe("pk.fixture'with\"quotes $HOME\nline")
      expect(h.spawned).toHaveLength(1)
      // Removed again: the process is back to what it started with, so its next command has no value and no update file is left.
      environment = undefined
      listener!()
      expect(bash(env, `printf '%s' "\${FIXTURE_TOKEN-unset}"`)).toBe("unset")
      expect(existsSync(env.MENDCODE_ENV_DELTA!)).toBe(false)
      // Every file the updates folder holds is private to the user.
      environment = { values: { FIXTURE_TOKEN: "pk.second" }, note: "names" }
      listener!()
      expect(statSync(env.MENDCODE_ENV_DELTA!).mode & 0o077).toBe(0)
      expect(statSync(updates).mode & 0o077).toBe(0)
      h.engine.stop()
      expect(listener).toBeUndefined()
      expect(existsSync(updates)).toBe(false)
    } finally {
      h.engine.stop()
      rmSync(folder, { recursive: true, force: true })
    }
  })

  test("a credential the process started with and the user removed is unset in its next command", async () => {
    const answer = (api: any) => {
      api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
      streamText(api, 0, "ok")
      api.push(result())
    }
    const folder = mkdtempSync(path.join(tmpdir(), "mend-claude-env-test-"))
    let environment: { values: Record<string, string>; note: string } | undefined = { values: { OLD_TOKEN: "old-fixture", KEPT_TOKEN: "kept-fixture" }, note: "names" }
    let listener: (() => void) | undefined
    const h = engineWith([fakeClaude({ onUser: answer })], { environment: () => environment, environmentDir: path.join(folder, "updates"), onEnvironmentChange: (next) => { listener = next; return () => {} } })
    try {
      expect(await h.engine.runTurn(turnInput().input)).toEqual({ status: "ok" })
      const env = (h.spawned[0] as any).env as Record<string, string>
      const bash = (command: string) => Bun.spawnSync(["/bin/sh", "-c", `. "$CLAUDE_ENV_FILE"; ${command}`], { env: { PATH: "/usr/bin:/bin", ...env } }).stdout.toString()
      expect(bash(`printf '%s' "$OLD_TOKEN"`)).toBe("old-fixture")
      environment = { values: { KEPT_TOKEN: "kept-fixture" }, note: "names" }
      listener!()
      expect(bash(`printf '%s|%s' "\${OLD_TOKEN-unset}" "$KEPT_TOKEN"`)).toBe("unset|kept-fixture")
      // Back to what the process started with: no update file is left.
      environment = { values: { OLD_TOKEN: "old-fixture", KEPT_TOKEN: "kept-fixture" }, note: "names" }
      listener!()
      expect(existsSync(env.MENDCODE_ENV_DELTA!)).toBe(false)
    } finally {
      h.engine.stop()
      rmSync(folder, { recursive: true, force: true })
    }
  })

  test("an undo cuts Claude Code's own conversation before the undone message, named by the uuid its turn gave it", async () => {
    const answer = (api: any) => {
      api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
      streamText(api, 0, "ok")
      api.push(result())
    }
    const rewinds: any[] = []
    const fake = fakeClaude({ onUser: answer, onControl: (_api, request) => request.subtype === "rewind_conversation" ? (rewinds.push(request), { rewound: true }) : undefined })
    const h = engineWith([fake, fakeClaude({ onUser: answer, onControl: (_api, request) => request.subtype === "rewind_conversation" ? (rewinds.push(request), { rewound: true }) : undefined })])
    const first = turnInput()
    expect(await h.engine.runTurn(first.input)).toEqual({ status: "ok" })
    const sent = fake.written.find((written) => written.type === "user")
    expect(sent?.uuid).toBe(messageUuid(first.input.turnId))
    expect(await h.engine.rewind!({ sessionId: first.input.sessionId, turnId: first.input.turnId })).toBe(true)
    expect(rewinds).toEqual([{ subtype: "rewind_conversation", target_message_uuid: messageUuid(first.input.turnId), interrupt_if_running: true }])
    h.engine.stop()
    // With no process running, the cut waits for the session's next one and goes before its message.
    const next = fakeClaude({ onUser: answer, onControl: (_api, request) => request.subtype === "rewind_conversation" ? (rewinds.push(request), { rewound: true }) : undefined })
    const later = engineWith([next])
    later.bound.set(first.input.sessionId, "cc-session-1")
    expect(await later.engine.rewind!({ sessionId: first.input.sessionId, turnId: first.input.turnId })).toBe(true)
    expect(await later.engine.runTurn(turnInput({ sessionId: first.input.sessionId }).input)).toEqual({ status: "ok" })
    expect(rewinds).toHaveLength(2)
    const order = next.written.map((written) => written.request?.subtype ?? written.type)
    expect(order.indexOf("rewind_conversation")).toBeLessThan(order.indexOf("user"))
    later.engine.stop()
  })

  test("an undo waiting for the next process is made by a bridged turn's own process, and never stays behind to cut a later conversation", async () => {
    const answer = (api: any) => {
      api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
      streamText(api, 0, "ok")
      api.push(result())
    }
    const rewinds: any[] = []
    const fakes = [0, 1].map(() => fakeClaude({ onUser: answer, onControl: (_api, request) => request.subtype === "rewind_conversation" ? (rewinds.push(request), { rewound: true }) : undefined }))
    const h = engineWith(fakes)
    const undone = turnInput()
    h.bound.set(undone.input.sessionId, "cc-session-1")
    expect(await h.engine.rewind!({ sessionId: undone.input.sessionId, turnId: undone.input.turnId })).toBe(true)
    const mcp = { args: ["--mcp-config", "/tmp/test-mcp.json"], cwd: "/temporary-project", scrub: (text: string) => text }
    expect(await h.engine.runTurn({ ...turnInput({ sessionId: undone.input.sessionId }).input, externalMcp: mcp })).toEqual({ status: "ok" })
    expect(rewinds).toEqual([{ subtype: "rewind_conversation", target_message_uuid: messageUuid(undone.input.turnId), interrupt_if_running: true }])
    const order = fakes[0]!.written.map((written) => written.request?.subtype ?? written.type)
    expect(order.indexOf("rewind_conversation")).toBeLessThan(order.indexOf("user"))
    // The next plain turn finds no undo left to make.
    expect(await h.engine.runTurn(turnInput({ sessionId: undone.input.sessionId }).input)).toEqual({ status: "ok" })
    expect(rewinds).toHaveLength(1)
    h.engine.stop()
  })

  test("an undo of a message Claude Code never received lets the next message go; a cut it refuses for another reason still stops it", async () => {
    const answer = (api: any) => {
      api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
      streamText(api, 0, "ok")
      api.push(result())
    }
    const refusing = (reason: string) => fakeClaude({ onUser: answer, onControl: (_api, request) => request.subtype === "rewind_conversation" ? { rewound: false, prefillText: null, precedingAssistantUuid: null, error: reason, reason } : undefined })
    const missing = refusing("target_not_found")
    const h = engineWith([missing])
    const undone = turnInput()
    h.bound.set(undone.input.sessionId, "cc-session-1")
    expect(await h.engine.rewind!({ sessionId: undone.input.sessionId, turnId: undone.input.turnId })).toBe(true)
    expect(await h.engine.runTurn(turnInput({ sessionId: undone.input.sessionId }).input)).toEqual({ status: "ok" })
    expect(missing.written.filter((written) => written.type === "user")).toHaveLength(1)
    // With the process running, the undo of such a message is applied at once: there is nothing of it to cut.
    expect(await h.engine.rewind!({ sessionId: undone.input.sessionId, turnId: ids("turn") })).toBe(true)
    h.engine.stop()

    const stale = refusing("stale_target")
    const other = engineWith([stale])
    const kept = turnInput()
    other.bound.set(kept.input.sessionId, "cc-session-1")
    expect(await other.engine.rewind!({ sessionId: kept.input.sessionId, turnId: kept.input.turnId })).toBe(true)
    expect(await other.engine.runTurn(turnInput({ sessionId: kept.input.sessionId }).input)).toMatchObject({ status: "error", code: "claude_start" })
    expect(stale.written.filter((written) => written.type === "user")).toHaveLength(0)
    other.engine.stop()
  })

  test("a turn cancelled while Claude Code still starts ends at once, sends nothing, and leaves the process for the next turn", async () => {
    let answerInitialize: (() => void) | undefined
    const fake = fakeClaude({
      onUser: (api) => { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); streamText(api, 0, "ok"); api.push(result()) },
      onControl: (api, request) => {
        if (request.subtype !== "initialize" || answerInitialize) return undefined
        answerInitialize = () => api.push({ type: "control_response", response: { subtype: "success", request_id: fake.written.find((written) => written.request?.subtype === "initialize").request_id, response: {} } })
        return null
      },
    })
    const h = engineWith([fake])
    const stop = new AbortController()
    const cancelled = turnInput({ signal: stop.signal })
    const running = h.engine.runTurn(cancelled.input)
    await Bun.sleep(5)
    stop.abort()
    expect(await Promise.race([running, Bun.sleep(200).then(() => "still starting")])).toEqual({ status: "ok" })
    answerInitialize!()
    await Bun.sleep(5)
    expect(fake.written.filter((written) => written.type === "user")).toHaveLength(0)
    expect(await h.engine.runTurn(turnInput({ sessionId: cancelled.input.sessionId }).input)).toEqual({ status: "ok" })
    expect(h.spawned).toHaveLength(1)
    expect(fake.written.filter((written) => written.type === "user")).toHaveLength(1)
    h.engine.stop()
  })

  test("an idle compaction leaves an undo waiting for the next message alone and starts no process", async () => {
    const fake = fakeClaude({ onUser: () => {}, onControl: () => ({ rewound: false }) })
    const h = engineWith([fake])
    const undone = turnInput()
    h.bound.set(undone.input.sessionId, "cc-session-1")
    expect(await h.engine.rewind!({ sessionId: undone.input.sessionId, turnId: undone.input.turnId })).toBe(true)
    const outcome = await h.engine.compact({ sessionId: undone.input.sessionId, turnId: ids("turn"), signal: new AbortController().signal, newItemId: () => ids("item"), emit: () => {}, idle: true })
    expect(outcome).toEqual({ status: "ok", note: "Not compacted while idle: an undo waits for the next message." })
    expect(h.spawned).toHaveLength(0)
    h.engine.stop()
  })

  test("/compact is sent to Claude Code as its own command; its compact_boundary packs the session and the summary becomes the card", async () => {
    const sent: string[] = []
    const fake = fakeClaude({
      onUser(api, content) {
        const text = content.map((part: any) => part.text ?? "").join("")
        sent.push(text)
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        if (text.startsWith("/compact")) {
          api.push({ type: "system", subtype: "status", status: "compacting" })
          api.push({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual", pre_tokens: 286_097, post_tokens: 9_800 } })
          api.push({ type: "user", isSynthetic: true, message: { role: "user", content: "This session is being continued from a previous conversation. Summary: the blasting filter." }, parent_tool_use_id: null })
          api.push({ type: "user", isReplay: true, message: { role: "user", content: "<local-command-stdout>Compacted</local-command-stdout>" }, parent_tool_use_id: null })
          api.push(result({ result: "" }))
        } else {
          streamText(api, 0, "ok")
          api.push(result())
        }
      },
    })
    const h = engineWith([fake])
    const first = turnInput({ mode: () => "full" })
    expect(await h.engine.runTurn(first.input)).toEqual({ status: "ok" })
    const events: EngineEvent[] = []
    const outcome = await h.engine.compact({ sessionId: first.input.sessionId, turnId: ids("turn"), signal: new AbortController().signal, newItemId: () => ids("item"), emit: (event) => void events.push(event), instructions: "keep the filter rules" })
    expect(outcome).toEqual({ status: "ok", compacted: true })
    expect(sent.at(-1)).toBe("/compact keep the filter rules")
    expect(events.some(event => event.type === "item.started" && event.kind === "agent_message")).toBe(false)
    expect(h.spawned).toHaveLength(1)
    const card = events.find((event) => event.type === "item.started" && event.kind === "compaction")
    expect(card).toMatchObject({ meta: { compactionMethod: "Claude Code" } })
    expect(events.find((event) => event.type === "item.completed" && event.itemId === (card as any).itemId)).toMatchObject({ text: expect.stringContaining("the blasting filter") })
    expect(events.some((event) => event.type === "item.started" && event.kind === "user_message")).toBe(false)
    h.engine.stop()
  })

  test("/compact before Claude Code has a conversation, or one it does not report, says why it did nothing", async () => {
    const h = engineWith([fakeClaude({ onUser: (api) => { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); api.push(result({ result: "" })) } })])
    const compact = (sessionId: SessionId) => h.engine.compact({ sessionId, turnId: ids("turn"), signal: new AbortController().signal, newItemId: () => ids("item"), emit: () => {} })
    const fresh = ids("session") as SessionId
    expect(await compact(fresh)).toEqual({ status: "ok", note: expect.stringContaining("no conversation") })
    expect(h.spawned).toHaveLength(0)
    h.bound.set(fresh, "cc-session-1")
    expect(await compact(fresh)).toEqual({ status: "ok", note: expect.stringContaining("reported no compaction") })
    // While idle the same `/compact` is sent (Claude Code driven through stream-json has no idle compaction of its own).
    expect(await h.engine.compact({ sessionId: fresh, turnId: ids("turn"), signal: new AbortController().signal, newItemId: () => ids("item"), emit: () => {}, idle: true })).toEqual({ status: "ok", note: expect.stringContaining("reported no compaction") })
    h.engine.stop()
  })

  test("a turn whose calls wrote the one-hour cache reports it, so the idle compaction waits for the hour; the five-minute cache reports nothing", async () => {
    const usageOf = async (cacheCreation: Record<string, number>) => {
      const h = engineWith([fakeClaude({ onUser: (api) => { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); api.push(result({ usage: { input_tokens: 18, cache_creation_input_tokens: 100, cache_read_input_tokens: 3000, output_tokens: 169, cache_creation: cacheCreation } })) } })])
      const turn = turnInput()
      await h.engine.runTurn(turn.input)
      h.engine.stop()
      return turn.events.find((event) => event.type === "usage") as Extract<EngineEvent, { type: "usage" }>
    }
    expect((await usageOf({ ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 100 })).cacheTtl).toBe("1h")
    expect((await usageOf({ ephemeral_5m_input_tokens: 100, ephemeral_1h_input_tokens: 0 })).cacheTtl).toBeUndefined()
  })

  test("a background task is stopped through Claude Code's stop_task request", async () => {
    const fake = fakeClaude({
      onUser(api) {
        api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
        api.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "a1", task_type: "local_agent", description: "T3 engine spike" }] })
        streamText(api, 0, "started")
        api.push(result())
      },
    })
    let stop: ((taskId: string) => Promise<void>) | undefined
    const h = engineWith([fake], { notify: () => {}, onBackground: (_sessionId, _tasks, stopTask) => { stop = stopTask } })
    expect(await h.engine.runTurn(turnInput().input)).toEqual({ status: "ok" })
    await stop!("a1")
    expect(fake.written.filter((message) => message.type === "control_request").map((message) => message.request).at(-1)).toEqual({ subtype: "stop_task", task_id: "a1" })
    h.engine.stop()
  })

  test("a message the user sends before the notice runs is sent as usual; the kept records are dropped, not shown as its answer", async () => {
    const fake = fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); streamText(api, 0, "answer"); api.push(result()) } })
    const h = engineWith([fake], { notify: () => {} })
    const first = turnInput()
    await h.engine.runTurn(first.input)
    fake.api.push({ type: "system", subtype: "task_notification", task_id: "t1", status: "completed", summary: "done" })
    streamText(fake.api, 0, "unseen")
    fake.api.push(result())
    await Bun.sleep(10)
    const next = turnInput({ sessionId: first.input.sessionId, text: "something else" })
    expect(await h.engine.runTurn(next.input)).toEqual({ status: "ok" })
    expect(fake.written.filter((message) => message.type === "user").at(-1).message.content.at(-1).text).toBe("something else")
    h.engine.stop()
  })
})

describe("claude engine plan mode note", () => {
  test("every turn in plan carries the plan note, the first turn after plan says it ended, and other turns carry nothing", async () => {
    const reply = (api: FakeApi) => { streamText(api, 0, "ok"); api.push(result()) }
    const fake = fakeClaude({ onUser: reply })
    const { engine } = engineWith([fake])
    const sessionId = ids("session")
    let mode: PermissionMode = "plan"
    const turn = (text: string) => engine.runTurn(turnInput({ sessionId, text, mode: () => mode }).input)
    expect(await turn("plan it")).toEqual({ status: "ok" })
    expect(await turn("and the tests")).toEqual({ status: "ok" })
    mode = "ask"
    expect(await turn("now build")).toEqual({ status: "ok" })
    expect(await turn("and more")).toEqual({ status: "ok" })
    const sent = fake.written.filter((message) => message.type === "user").map((message) => message.message.content.map((block: any) => block.text))
    expect(sent[0]).toEqual(["plan it", expect.stringContaining("Plan mode is on")])
    expect(sent[0]![1]).toContain("ExitPlanMode")
    expect(sent[1]).toEqual(["and the tests", sent[0]![1]])
    expect(sent[2]).toEqual(["now build", expect.stringContaining("Plan mode is off")])
    expect(sent[3]).toEqual(["and more"])
    engine.stop()
  })

  test("an internal read-only run in plan mode carries no plan note and no off note", async () => {
    const fake = fakeClaude({ onUser(api) { streamText(api, 0, "ok"); api.push(result()) } })
    const { engine } = engineWith([fake])
    const sessionId = ids("session")
    let mode: PermissionMode = "plan"
    const turn = (text: string) => engine.runTurn({ ...turnInput({ sessionId, text, mode: () => mode }).input, readOnlyRun: true })
    expect(await turn("review it")).toEqual({ status: "ok" })
    mode = "ask"
    expect(await turn("again")).toEqual({ status: "ok" })
    const sent = fake.written.filter((message) => message.type === "user").map((message) => message.message.content.map((block: any) => block.text))
    expect(sent).toEqual([["review it"], ["again"]])
    engine.stop()
  })

  test("an internal read-only run starts Claude Code in its default mode (no plan-mode reminders) and its refusals never name a plan", async () => {
    let decision: any
    const fake = fakeClaude({
      async onUser(api) {
        decision = await api.ask({ tool_name: "Bash", input: { command: "make" } })
        streamText(api, 0, "ok")
        api.push(result())
      },
    })
    const { engine, spawned } = engineWith([fake])
    const turn = turnInput({ mode: () => "plan" })
    expect(await engine.runTurn({ ...turn.input, readOnlyRun: true })).toEqual({ status: "ok" })
    engine.stop()
    expect(spawned[0]!.args).toEqual(expect.arrayContaining(["--permission-mode", "default"]))
    expect(fake.written.some((message) => message.request?.subtype === "set_permission_mode" && message.request.mode === "plan")).toBe(false)
    expect(turn.asked).toHaveLength(0)
    expect(decision).toEqual({ behavior: "deny", message: "This run is read-only: only read tools are allowed; answer from what you can read." })
    expect(JSON.stringify(decision)).not.toMatch(/plan/i)
  })

  test("MendCode's own /compact in plan is sent as typed; the same words from the user are text", async () => {
    const fake = fakeClaude({ onUser(api) { streamText(api, 0, "ok"); api.push(result()) } })
    const { engine } = engineWith([fake])
    const own = turnInput({ sessionId: ids("session"), text: "/compact", mode: () => "plan" })
    await engine.runTurn({ ...own.input, authority: { sourceId: "t", text: "/compact", synthetic: true } })
    expect(fake.written.filter((message) => message.type === "user")[0].message.content).toEqual([{ type: "text", text: "/compact" }])
    await engine.runTurn(turnInput({ sessionId: own.input.sessionId, text: "/compact", mode: () => "plan" }).input)
    expect(fake.written.filter((message) => message.type === "user")[1].message.content.map((block: any) => block.text).join("")).toBe("/compact")
    expect(fake.written.filter((message) => message.type === "user")[1].message.content.at(-1).text).toBe("t")
    engine.stop()
  })
})

test("Claude Code's own automatic compaction writes its summary in the user's language: a PreCompact command prints the session's language line", async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const languageDir = mkdtempSync(`${tmpdir()}/mc-lang-`)
  const fake = fakeClaude({ onUser(api) {
    api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
    api.push({ type: "control_request", request_id: "hook-1", request: { subtype: "hook_callback", callback_id: "mendcode-reply-language", input: { hook_event_name: "UserPromptSubmit", prompt: "arregla el pdf" } } })
    setTimeout(() => api.push(result()), 5)
  } })
  const h = engineWith([fake], { languageDir, replyLanguage: async () => "Reply in Spanish." })
  const turn = turnInput({ text: "arregla el pdf" })
  expect(await h.engine.runTurn(turn.input)).toEqual({ status: "ok" })
  const args = h.spawned[0]!.args
  const settings = JSON.parse(args[args.indexOf("--settings") + 1]!)
  const hook = settings.hooks.PreCompact[0]
  expect(hook.matcher).toBe("auto")
  // The command, as Claude Code runs it, prints the instructions for the summary.
  const printed = Bun.spawnSync(["/bin/sh", "-c", hook.hooks[0].command]).stdout.toString()
  expect(printed).toBe("Write the summary in the user's language. Reply in Spanish.\n")
  expect(readFileSync(`${languageDir}/${turn.input.sessionId}.txt`, "utf8")).toBe(printed)
  h.engine.stop()
  rmSync(languageDir, { recursive: true, force: true })
})

describe("retainAgentTurns", () => {
  const mapper = (name: string, running: boolean) => ({ name, hasBackgroundAgents: () => running })

  test("a mapper whose agent still runs outlives any number of later turns whose agents ended", () => {
    let kept = [mapper("long", true)]
    for (let turn = 1; turn <= 20; turn++) kept = retainAgentTurns([...kept, mapper(`short-${turn}`, false)])
    expect(kept).toHaveLength(8)
    expect(kept[0]!.name).toBe("long")
    expect(kept.slice(1).map((entry) => entry.name)).toEqual(["short-14", "short-15", "short-16", "short-17", "short-18", "short-19", "short-20"])
  })

  test("a mapper whose agents still run never leaves, however many there are; under the limit nothing leaves", () => {
    expect(retainAgentTurns(Array.from({ length: 9 }, (_, n) => mapper(`m${n}`, true))).map((entry) => entry.name)).toEqual(["m0", "m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8"])
    expect(retainAgentTurns([mapper("a", false), mapper("b", true)]).map((entry) => entry.name)).toEqual(["a", "b"])
  })
})

describe("claude engine network failures", () => {
  const failed = (text: string) => ({ ...result(), subtype: "success", is_error: true, result: text })
  const instant = { sleep: async () => {}, probe: async () => true }

  test("a turn that ends on ENOTFOUND is resumed in a fresh process of the same session, with a retrying notice, and then succeeds", async () => {
    const first = fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); api.push(failed("API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)")) } })
    const second = fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); streamText(api, 0, "done"); api.push(result()) } })
    const h = engineWith([first, second], instant)
    const turn = turnInput()
    expect(await h.engine.runTurn(turn.input)).toEqual({ status: "ok" })
    expect(turn.events).toContainEqual(expect.objectContaining({ type: "retrying", attempt: 1, offline: true }))
    expect(h.spawned).toHaveLength(2)
    expect(h.spawned[1]!.args).toContain("--resume=cc-session-1")
    expect(second.written.find((message) => message.type === "user").message.content.map((part: any) => part.text).join("")).toContain("Continue exactly where you left off")
    h.engine.stop()
  })

  test("a real error (not logged in, invalid request) fails at once without a retry", async () => {
    const only = fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); api.push(failed("Not logged in · Please run /login")) } })
    const h = engineWith([only], instant)
    const turn = turnInput()
    expect(await h.engine.runTurn(turn.input)).toMatchObject({ status: "error", code: "claude_turn_failed" })
    expect(turn.events.some((event) => event.type === "retrying")).toBe(false)
    expect(h.spawned).toHaveLength(1)
    h.engine.stop()
  })

  test("retries are bounded: the last failure is reported", async () => {
    const fakes = [0, 1, 2].map(() => fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); api.push(failed("API Error: 503 overloaded")) } }))
    const h = engineWith(fakes, { ...instant, retries: 2 })
    const turn = turnInput()
    expect(await h.engine.runTurn(turn.input)).toMatchObject({ status: "error", code: "claude_turn_failed" })
    expect(h.spawned).toHaveLength(3)
    expect(turn.events.filter((event) => event.type === "retrying")).toHaveLength(2)
    h.engine.stop()
  })

  test("a bridged turn spends the retry budget once: retries + 1 attempts, not one budget per layer", async () => {
    const fakes = Array.from({ length: 12 }, () => fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); api.push(failed("API Error: 503 overloaded")) } }))
    const h = engineWith(fakes, { ...instant, retries: 2 })
    const turn = turnInput()
    const mcp = { args: ["--mcp-config", "/tmp/test-mcp.json"], cwd: "/temporary-project", scrub: (text: string) => text }
    expect(await h.engine.runTurn({ ...turn.input, externalMcp: mcp })).toMatchObject({ status: "error", code: "claude_turn_failed" })
    expect(h.spawned).toHaveLength(3)
    expect(turn.events.filter((event) => event.type === "retrying")).toHaveLength(2)
    h.engine.stop()
  })

  test("a compaction that fails on the network is not retried as a conversation turn", async () => {
    // The first message is answered; every message after it (the /compact, then anything a retry would send) meets a provider failure.
    let answered = false
    const script = { onUser(api: FakeApi) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); if (answered) api.push(failed("API Error: 503 overloaded")); else { answered = true; api.push(result()) } } }
    const fakes = Array.from({ length: 4 }, () => fakeClaude(script))
    const h = engineWith(fakes, { ...instant, retries: 2 })
    const first = turnInput()
    expect(await h.engine.runTurn(first.input)).toEqual({ status: "ok" })
    const compacting = turnInput({ sessionId: first.input.sessionId })
    await h.engine.compact?.({ ...compacting.input, instructions: undefined } as never)
    const written = fakes.flatMap((fake) => fake.written.filter((message) => message.type === "user")).map((message) => message.message.content.map((part: any) => part.text).join(""))
    expect(written.some((text) => text.includes("Continue exactly where you left off"))).toBe(false)
    expect(compacting.events.some((event) => event.type === "retrying")).toBe(false)
    h.engine.stop()
  })

  test("after a failed turn the next message runs in a fresh process that resumes the session", async () => {
    const first = fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); api.push(failed("API Error: Not logged in")) } })
    const second = fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); streamText(api, 0, "back"); api.push(result()) } })
    const h = engineWith([first, second], instant)
    const a = turnInput()
    await h.engine.runTurn(a.input)
    const b = turnInput({ sessionId: a.input.sessionId, text: "continua" })
    expect(await h.engine.runTurn(b.input)).toEqual({ status: "ok" })
    expect(h.spawned).toHaveLength(2)
    h.engine.stop()
  })

  test("an outage longer than the provider-failure budget is waited out: the turn resumes once the network is back", async () => {
    const offline = Array.from({ length: 25 }, () => fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); api.push(failed("API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)")) } }))
    const back = fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); streamText(api, 0, "back"); api.push(result()) } })
    const h = engineWith([...offline, back], { ...instant, retries: 2 })
    const turn = turnInput()
    expect(await h.engine.runTurn(turn.input)).toEqual({ status: "ok" })
    expect(h.spawned).toHaveLength(26)
    expect(turn.events.filter((event) => event.type === "retrying").every((event) => (event as { offline?: boolean }).offline === true)).toBe(true)
    h.engine.stop()
  })

  test("network failures that go on past the ceiling while the API answers are a stuck engine: one restart, then the turn fails", async () => {
    const clock = createVirtualClock(1_000)
    // While the API answers, each wait ends at the first probe (5 s), so five minutes take some sixty attempts.
    const fakes = Array.from({ length: 100 }, () => fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); api.push(failed("API Error: Connection error.")) } }))
    const h = engineWith(fakes, { clock, sleep: async (ms) => void clock.advance(ms), probe: async () => true })
    const turn = turnInput()
    const outcome = await h.engine.runTurn(turn.input) as { status: string; code?: string; message?: string }
    expect(outcome).toMatchObject({ status: "error", code: "claude_stalled" })
    expect(outcome.message).toContain("restarted once")
    expect(h.spawned.length).toBeLessThan(100)
    expect(clock.now() - 1_000).toBeGreaterThanOrEqual(OFFLINE_CEILING_MS)
    const retrying = turn.events.filter((event) => event.type === "retrying") as Array<{ offline?: boolean; message: string }>
    expect(retrying.at(-1)!.offline).toBeUndefined()
    expect(retrying.at(-1)!.message).toContain("restarting Claude Code once")
    h.engine.stop()
  })

  test("a real outage (the probe fails too) is still waited out past the ceiling", async () => {
    const clock = createVirtualClock(1_000)
    let online = false
    const offline = Array.from({ length: 30 }, () => fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); if (online) { streamText(api, 0, "back"); api.push(result()) } else api.push(failed("API Error: Connection error.")) } }))
    let slept = 0
    const h = engineWith(offline, { clock, sleep: async (ms) => { clock.advance(ms); slept += ms; if (slept > 10 * 60_000) online = true }, probe: async () => online })
    const turn = turnInput()
    expect(await h.engine.runTurn(turn.input)).toEqual({ status: "ok" })
    expect(turn.events.filter((event) => event.type === "retrying").every((event) => (event as { offline?: boolean }).offline === true)).toBe(true)
    h.engine.stop()
  })

  test("a network outage does not spend the provider-failure retries that come after it", async () => {
    const offline = Array.from({ length: 4 }, () => fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); api.push(failed("API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)")) } }))
    const overloaded = Array.from({ length: 2 }, () => fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); api.push(failed("API Error: 503 overloaded")) } }))
    const back = fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); streamText(api, 0, "back"); api.push(result()) } })
    const h = engineWith([...offline, ...overloaded, back], { ...instant, retries: 2 })
    const turn = turnInput()
    expect(await h.engine.runTurn(turn.input)).toEqual({ status: "ok" })
    expect(h.spawned).toHaveLength(7)
    h.engine.stop()
  })

  test("transientFailure tells network, provider and real errors apart", () => {
    expect(transientFailure("[CLAUDE]: API Error: Can't reach the API server (ENOTFOUND)")).toBe("network")
    expect(transientFailure("[CLAUDE]: API Error: 529 overloaded_error")).toBe("transient")
    expect(transientFailure("[CLAUDE]: API Error: 401 invalid x-api-key")).toBeUndefined()
    expect(transientFailure("[CLAUDE]: Claude usage limit reached")).toBeUndefined()
  })
})

describe("claude engine processes that stop making progress", () => {
  const init = (api: FakeApi) => api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
  const offlineFailure = { ...result(), is_error: true, result: "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)" }
  const flush = async () => { for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => setImmediate(resolve)) }
  const advance = async (clock: ReturnType<typeof createVirtualClock>, ms: number) => {
    for (let elapsed = 0; elapsed < ms; elapsed += STALL_CHECK_MS) { clock.advance(STALL_CHECK_MS); await flush() }
  }

  test("a claude that hangs silently after a network failure is ended within a check of the network coming back, and the turn resumes", async () => {
    const clock = createVirtualClock(1_000)
    let online = false
    const failing = fakeClaude({ pid: 101, onUser(api) { init(api); api.push(offlineFailure) } })
    // The retry's process starts, then says nothing and never exits (no socket, no CPU).
    const hanging = fakeClaude({ pid: 102, onUser(api) { init(api) } })
    const back = fakeClaude({ pid: 103, onUser(api) { init(api); streamText(api, 0, "back"); api.push(result()) } })
    const closes: string[] = []
    const h = engineWith([failing, hanging, back], { clock, sleep: async () => {}, probe: async () => online, sockets: async () => false, onClose: (_sessionId, reason) => void closes.push(reason) })
    const turn = turnInput()
    let outcome: unknown
    const running = h.engine.runTurn(turn.input).then((value) => (outcome = value))
    await flush()
    expect(h.spawned).toHaveLength(2)
    // A night offline: the hung process is probed at every check and left alone, since a new one could not reach the API either.
    await advance(clock, 8 * 60 * 60_000)
    expect(h.spawned).toHaveLength(2)
    expect(outcome).toBeUndefined()
    online = true
    await advance(clock, STALL_CHECK_MS)
    await running
    expect(outcome).toEqual({ status: "ok" })
    expect(h.spawned).toHaveLength(3)
    expect(h.spawned[2]!.args).toContain("--resume=cc-session-1")
    expect(closes).toContain("made no progress")
    expect(turn.events.filter((event) => event.type === "retrying")).toHaveLength(2)
    h.engine.stop()
  })

  test("a long turn that keeps writing, a long silent tool run and a long think on an open request are never ended", async () => {
    const clock = createVirtualClock(1_000)
    let api!: FakeApi
    let socketOpen = false
    const fake = fakeClaude({ pid: 201, onUser(given) { api = given; init(given) } })
    const h = engineWith([fake], { clock, probe: async () => true, sockets: async () => socketOpen })
    const turn = turnInput()
    let outcome: unknown
    const running = h.engine.runTurn(turn.input).then((value) => (outcome = value))
    await flush()
    // Half an hour with a record a minute and no socket seen: a keepalive is progress.
    for (let minute = 0; minute < 30; minute++) {
      api.push({ type: "stream_event", event: { type: "ping" }, parent_tool_use_id: null })
      await flush()
      await advance(clock, 60_000)
    }
    // A build that prints nothing for 40 minutes.
    streamTool(api, 0, "toolu_long", "Bash", { command: "make release", description: "Build" })
    await flush()
    await advance(clock, 40 * 60_000)
    api.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_long", content: "built" }] }, parent_tool_use_id: null })
    await flush()
    // A long think with its request open: 15 silent minutes, below the limit.
    socketOpen = true
    await advance(clock, 15 * 60_000)
    expect(outcome).toBeUndefined()
    streamText(api, 1, "done")
    api.push(result())
    await running
    expect(outcome).toEqual({ status: "ok" })
    expect(h.spawned).toHaveLength(1)
    h.engine.stop()
  })

  /**
   * Processes of one Claude Code session that act as Claude Code 2.1.351 does: a message whose uuid the session already holds is
   * reported `completed` at once and never answered; any other is queued, started, answered by `answer` (nothing: it hangs) and completed.
   */
  function dedupingSession(answers: Array<((api: FakeApi) => void) | undefined>) {
    const held = new Set<string>()
    return answers.map((answer, index) => {
      const fake: ReturnType<typeof fakeClaude> = fakeClaude({ pid: 400 + index, onUser(api) {
        const uuid = fake.written.filter((message) => message.type === "user").at(-1)!.uuid as string
        if (held.has(uuid)) return api.push({ type: "command_lifecycle", command_uuid: uuid, state: "completed" })
        held.add(uuid)
        api.push({ type: "command_lifecycle", command_uuid: uuid, state: "queued" })
        api.push({ type: "command_lifecycle", command_uuid: uuid, state: "started" })
        init(api)
        if (!answer) return
        answer(api)
        api.push({ type: "command_lifecycle", command_uuid: uuid, state: "completed" })
      } })
      return fake
    })
  }
  const userUuids = (fakes: Array<ReturnType<typeof fakeClaude>>) => fakes.flatMap((fake) => fake.written.filter((message) => message.type === "user").map((message) => message.uuid as string))

  test("a hung turn resumes under a uuid of its own, so Claude Code answers the resume instead of dropping it as one it already holds", async () => {
    const clock = createVirtualClock(1_000)
    const fakes = dedupingSession([undefined, (api) => { streamText(api, 0, "back"); api.push(result()) }])
    const h = engineWith(fakes, { clock, sleep: async () => {}, probe: async () => true, sockets: async () => false })
    const turn = turnInput()
    let outcome: unknown
    const running = h.engine.runTurn(turn.input).then((value) => (outcome = value))
    await flush()
    await advance(clock, 3 * 60_000)
    await Promise.race([running, Bun.sleep(200)])
    expect(outcome).toEqual({ status: "ok" })
    const [first, resume] = userUuids(fakes)
    expect(first).toBe(messageUuid(turn.input.turnId))
    expect(resume).not.toBe(first)
    h.engine.stop()
  })

  test("a turn whose message Claude Code drops is sent once more under a fresh uuid, at once, without waiting for the stall check", async () => {
    const clock = createVirtualClock(1_000)
    // The session already holds the turn's uuid (an earlier process took it), so the first process drops it.
    const fakes = dedupingSession([(api) => api.push(result()), undefined, (api) => { streamText(api, 0, "answered"); api.push(result()) }])
    const h = engineWith(fakes.slice(1), { clock, sleep: async () => {}, probe: async () => true })
    const warm = turnInput()
    // Seed the held uuid through the first fake's session.
    fakes[0]!.transport.write(JSON.stringify({ type: "user", uuid: messageUuid(warm.input.turnId), message: { role: "user", content: [] } }))
    await flush()
    let outcome: unknown
    const running = h.engine.runTurn(warm.input).then((value) => (outcome = value))
    await Promise.race([running, Bun.sleep(200)])
    expect(outcome).toEqual({ status: "ok" })
    expect(warm.events).toContainEqual(expect.objectContaining({ type: "retrying", attempt: 1 }))
    expect(warm.events.some((event) => event.type === "retrying" && (event as { offline?: boolean }).offline)).toBe(false)
    const sent = fakes[2]!.written.find((message) => message.type === "user")
    expect(sent.message.content.map((part: any) => part.text).join("")).toBe("hello")
    expect(sent.uuid).not.toBe(messageUuid(warm.input.turnId))
    h.engine.stop()
  })

  test("a process that is stuck again after its one restart ends the turn as failed, with a clear message and never as offline", async () => {
    const clock = createVirtualClock(1_000)
    const fakes = dedupingSession([undefined, undefined, (api) => api.push(result())])
    const h = engineWith(fakes, { clock, sleep: async () => {}, probe: async () => true, sockets: async () => false })
    const turn = turnInput()
    let outcome: any
    const running = h.engine.runTurn(turn.input).then((value) => (outcome = value))
    await flush()
    await advance(clock, 10 * 60_000)
    await Promise.race([running, Bun.sleep(200)])
    expect(outcome).toMatchObject({ status: "error", code: "claude_stalled" })
    expect(outcome.message).toContain("restarted once and is still stuck")
    expect(h.spawned).toHaveLength(2)
    const retrying = turn.events.filter((event) => event.type === "retrying") as Array<{ offline?: boolean; message: string }>
    expect(retrying).toHaveLength(1)
    expect(retrying[0]!.offline).toBeUndefined()
    expect(retrying[0]!.message).toContain("restarting Claude Code once")
    h.engine.stop()
  })

  test("silence past the limit with the API reachable ends the process even when it holds a socket", async () => {
    const clock = createVirtualClock(1_000)
    const stuck = fakeClaude({ pid: 301, onUser(api) { init(api) } })
    const back = fakeClaude({ pid: 302, onUser(api) { init(api); streamText(api, 0, "back"); api.push(result()) } })
    const h = engineWith([stuck, back], { clock, sleep: async () => {}, probe: async () => true, sockets: async () => true })
    const turn = turnInput()
    let outcome: unknown
    const running = h.engine.runTurn(turn.input).then((value) => (outcome = value))
    await flush()
    await advance(clock, STALL_LIMIT_MS - STALL_CHECK_MS)
    expect(h.spawned).toHaveLength(1)
    await advance(clock, 2 * STALL_CHECK_MS)
    await running
    expect(outcome).toEqual({ status: "ok" })
    expect(h.spawned).toHaveLength(2)
    h.engine.stop()
  })
})

test("a slash message ending in an emoji splits before the whole emoji, never between its two UTF-16 units", () => {
  const blocks = plainTextContent([{ type: "text", text: "/explain 😀" }]) as Array<{ text: string }>
  expect(blocks.map((block) => block.text)).toEqual(["/explain ", "😀"])
  for (const block of blocks) expect(JSON.parse(JSON.stringify(block.text))).toBe(block.text)
  expect(blocks.map((block) => block.text).join("")).toBe("/explain 😀")
  expect((plainTextContent([{ type: "text", text: "/😀" }]) as Array<{ text: string }>).map((block) => block.text)).toEqual(["/", "😀"])
})

describe("/reload while Claude Code is busy in ways no turn shows", () => {
  test("a response Claude Code gives to a finished background task is not cut by a reload that waited for the tasks", async () => {
    const fake = fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); api.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "bl1", task_type: "local_bash", description: "Run sleep" }] }); streamText(api, 0, "started"); api.push(result()) } })
    const notices: string[] = []
    const closes: string[] = []
    const h = engineWith([fake], { notify: (_sessionId, text) => void notices.push(text), onClose: (_sessionId, reason) => void closes.push(reason) })
    const first = turnInput()
    expect(await h.engine.runTurn(first.input)).toEqual({ status: "ok" })
    expect(await h.engine.refresh?.(first.input.sessionId)).toBe("later")
    fake.api.push({ type: "system", subtype: "task_notification", task_id: "bl1", status: "completed", output_file: "", summary: "Run sleep completed" })
    fake.api.push({ type: "system", subtype: "background_tasks_changed", tasks: [] })
    fake.api.push({ type: "system", subtype: "init", session_id: "cc-session-1" })
    streamText(fake.api, 0, "It finished.")
    fake.api.push(result())
    await Bun.sleep(10)
    expect(closes).toEqual([])
    const notice = turnInput({ sessionId: first.input.sessionId, text: notices[0]! })
    expect(await h.engine.runTurn(notice.input)).toEqual({ status: "ok" })
    expect(notice.events.some((event) => event.type === "item.completed" && "text" in event && event.text === "It finished.")).toBe(true)
    expect(closes).toEqual(["MCP servers changed"])
    h.engine.stop()
  })

  test("a process whose turn is still reading its attachments is not idle: the reload waits for the turn", async () => {
    const fake = fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); streamText(api, 0, "seen"); api.push(result()) } })
    const closes: string[] = []
    let release: () => void = () => {}
    const slow = new Promise<void>((resolve) => { release = resolve })
    const h = engineWith([fake, fakeClaude({ onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }); api.push(result()) } })], { readBlob: async () => { await slow; return new Uint8Array([1, 2, 3]) }, onClose: (_sessionId, reason) => void closes.push(reason) })
    const warm = turnInput()
    expect(await h.engine.runTurn(warm.input)).toEqual({ status: "ok" })
    const next = turnInput({ sessionId: warm.input.sessionId, text: "mira [Image #1]" })
    next.input.attachments = [{ sha256: "a".repeat(64), mime: "image/png", bytes: 3, name: "shot.png", label: "[Image #1]", at: "mira [Image #1]".length } as any]
    const running = h.engine.runTurn(next.input)
    await Bun.sleep(10)
    expect(await h.engine.refresh?.(warm.input.sessionId)).toBe("later")
    expect(closes).toEqual([])
    release()
    expect(await running).toEqual({ status: "ok" })
    expect(fake.written.filter((message) => message.type === "user")).toHaveLength(2)
    expect(closes).toEqual(["MCP servers changed"])
    h.engine.stop()
  })
})

describe("a question about the running turn, and what is in the context", () => {
  const running = async (onControl: (api: FakeApi, request: any) => unknown) => {
    const fake = fakeClaude({
      onUser(api) { api.push({ type: "system", subtype: "init", session_id: "cc-session-1" }) },
      onControl: (api, request) => (request.subtype === "side_question" || request.subtype === "get_context_usage" ? onControl(api, request) : {}),
    })
    const h = engineWith([fake])
    const run = turnInput()
    const done = h.engine.runTurn(run.input)
    await Bun.sleep(10)
    const ask = (patch: object = {}) => h.engine.sideAnswer!({ sessionId: run.input.sessionId, question: "how is it going?", attachments: [], cache: "unknown", signal: new AbortController().signal, ...patch })
    const finish = async () => { streamText(fake.api, 0, "done"); fake.api.push(result()); await done; return run.events }
    return { ...h, fake, ask, finish, sessionId: run.input.sessionId }
  }

  test("Claude Code answers from its own copy; the turn's items do not change, and nothing is asked once it ends", async () => {
    const asked: any[] = []
    const h = await running((_api, request) => { asked.push(request); return { response: "Still on it.", synthetic: false } })
    expect(await h.ask()).toEqual({ text: "Still on it." })
    expect(asked).toEqual([{ subtype: "side_question", question: "how is it going?", history: [] }])
    expect(await h.ask({ attachments: [{ sha256: "a".repeat(64), mime: "image/png", bytes: 3 }] })).toBeDefined()
    expect(asked[1].question).toContain("an image you cannot see here")
    expect(JSON.stringify(await h.finish())).not.toContain("Still on it.")
    expect(await h.ask()).toBeUndefined()
    expect(asked).toHaveLength(2)
    h.engine.stop()
  })

  test("its canned words for no answer are not shown, a cold unknown context is not sent again, and a withdrawn question is cancelled", async () => {
    let silent = false
    const h = await running(() => (silent ? null : { response: "No answer.", synthetic: true }))
    expect(await h.ask()).toBeUndefined()
    expect(await h.ask({ cache: "cold" })).toBeUndefined()
    expect(h.fake.written.filter((line) => line.request?.subtype === "side_question")).toHaveLength(1)
    silent = true
    const stop = new AbortController()
    const waiting = h.ask({ signal: stop.signal })
    stop.abort()
    expect(await waiting).toBeUndefined()
    const sent = h.fake.written.findLast((line) => line.request?.subtype === "side_question")
    expect(h.fake.written.at(-1)).toEqual({ type: "control_cancel_request", request_id: sent.request_id })
    await h.finish()
    h.engine.stop()
  })

  test("the running process says what fills the context: only what is loaded, adding up to what is used", async () => {
    const h = await running(() => ({
      categories: [
        { id: "system_prompt", name: "System prompt", tokens: 3_000, kind: "used" }, { id: "mcp_tools", name: "MCP tools", tokens: 500, kind: "used" }, { id: "mcp_instructions", name: "MCP instructions", tokens: 200, kind: "used" },
        { id: "memory_files", name: "Memory files", tokens: 900, kind: "used" }, { id: "later", name: "Something new", tokens: 40, kind: "used" }, { id: "messages", name: "Messages", tokens: 5_000, kind: "used" },
        { id: "mcp_tools_deferred", name: "MCP tools (deferred)", tokens: 270_000, kind: "deferred" }, { id: "free_space", name: "Free space", tokens: 90_000, kind: "free" }, { id: "autocompact_buffer", name: "Autocompact buffer", tokens: 33_000, kind: "buffer" },
      ],
      mcpTools: [{ name: "a", serverName: "graft", tokens: 500, isLoaded: true }, { name: "b", serverName: "linear", tokens: 9_000, isLoaded: false }], mcpInstructions: [{ serverName: "graft", tokens: 200 }],
      memoryFiles: [{ path: "/work/app/CLAUDE.md", type: "Project", tokens: 900 }], agents: [], isAutoCompactEnabled: true, autoCompactThreshold: 417_000, apiUsage: { input_tokens: 1 },
    }))
    const live = (await h.engine.liveContext!(h.sessionId))!
    expect(live).toMatchObject({ usedTokens: 9_640, compactAtTokens: 417_000, mcpTools: [{ label: "graft", tokens: 700, count: 1 }], memoryFiles: [{ label: "/work/app/CLAUDE.md", tokens: 900 }] })
    expect(live.categories.map((entry) => [entry.id, entry.tokens])).toEqual([["system", 3_000], ["mcp", 700], ["memory", 900], ["later", 40], ["messages", 5_000]])
    expect(await h.engine.liveContext!(ids("session"))).toBeUndefined()
    await h.finish()
    h.engine.stop()
  })
})
