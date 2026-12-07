import { describe, expect, test } from "bun:test"
import type { TurnInput } from "@mendcode/kernel"
import { createIdFactory } from "@mendcode/protocol"
import { defineTool } from "@mendcode/tools"
import { z } from "zod"
import { capabilityIndex, createNativeEngine, memoryHistory, type ModelEvent, type ModelProvider, type ModelRequest, type RunLimits } from "../src"

const ids = createIdFactory()

function scripted(steps: ModelEvent[][]) {
  const requests: ModelRequest[] = []
  const provider: ModelProvider = {
    id: "scripted",
    model: "script-1",
    async *stream(request) {
      requests.push({ ...request, messages: structuredClone(request.messages) })
      const step = steps.shift()
      if (!step) throw new Error("script exhausted")
      yield* step
    },
  }
  return { provider, requests }
}

const named = (name: string) => defineTool({ name, description: name, permission: "read", args: z.object({}), execute: async () => ({ output: name, truncated: false, title: name, isError: false }) })
const stop = (text: string): ModelEvent[] => [{ type: "text", delta: text }, { type: "finish", reason: "stop" }]
const task: ModelEvent[] = [{ type: "tool_call", call: { callId: "task-1", name: "task", args: { description: "look", prompt: "look around" } } }, { type: "finish", reason: "tool_calls" }]
const turn = (turnOptions?: TurnInput["turnOptions"]): TurnInput => ({
  permissionMode: () => "full", setPermissionMode: () => {}, sessionId: ids("session"), turnId: ids("turn"), text: "launch a sub-agent", attachments: [],
  signal: new AbortController().signal, newItemId: () => ids("item"), emit: () => {}, ask: async () => ({ kind: "deny" }),
  ...(turnOptions ? { turnOptions } : {}),
})

/** The capability line the daemon puts last in the system prompt (main.ts `capabilities-index`), as the model gets it. */
function engine(provider: ModelProvider, extra: { limits?: RunLimits; experimental?: Record<string, boolean> } = {}) {
  return createNativeEngine({
    provider, tools: [named("read"), named("webfetch"), named("memory")], history: memoryHistory(), cwdFor: () => "/repo",
    system: (_cwd, context) => `sys ${context?.tools ? capabilityIndex(context.tools) : ""}`, compactionPrompt: "summarize", subagents: true,
    permissionPolicy: () => ({ tier: "full", ...(extra.experimental ? { experimental: extra.experimental } : {}) }),
    ...(extra.limits ? { runLimits: () => extra.limits } : {}),
  })
}
const names = (request: ModelRequest | undefined) => (request?.tools ?? []).map((tool) => tool.name)

describe("task under tool limits", () => {
  test("a turn that excludes tools still offers task, and its sub-agent holds the same exclusions without a daemon registry", async () => {
    const { provider, requests } = scripted([task, stop("child answer"), stop("done")])
    await engine(provider).runTurn(turn({ excludeTools: ["webfetch", "memory"] }))
    expect(names(requests[0])).toContain("task")
    expect(names(requests[0])).not.toContain("webfetch")
    // The child is started from the same turn: it cannot call what its parent could not.
    expect(requests).toHaveLength(3)
    expect(names(requests[1])).toContain("read")
    expect(names(requests[1])).not.toContain("webfetch")
    expect(names(requests[1])).not.toContain("memory")
  })

  test("a scripted run's own limits keep task as well, and an allow-list without task does not", async () => {
    const own = scripted([stop("ok")])
    await engine(own.provider, { limits: { excludeTools: ["webfetch"], offline: true } }).runTurn(turn())
    expect(names(own.requests[0])).toContain("task")
    const listed = scripted([stop("ok")])
    await engine(listed.provider, { limits: { tools: ["read"] } }).runTurn(turn())
    expect(names(listed.requests[0])).toEqual(["read"])
    const allowed = scripted([stop("ok")])
    await engine(allowed.provider, { limits: { tools: ["read", "task"] } }).runTurn(turn())
    expect(names(allowed.requests[0])).toEqual(["read", "task"])
  })

  test("a turn without task says so in one line at the end of the capability line; a turn with it is unchanged", async () => {
    const withTask = scripted([stop("ok")])
    await engine(withTask.provider).runTurn(turn({ excludeTools: ["webfetch"] }))
    const without = scripted([stop("ok")])
    await engine(without.provider).runTurn(turn({ excludeTools: ["task"] }))
    const plain = scripted([stop("ok")])
    await engine(plain.provider).runTurn(turn())
    const system = (request: ModelRequest | undefined) => String(request?.system)
    const note = " This turn has no sub-agents (`task`): if asked to launch one, say so instead of searching for it."
    expect(system(without.requests[0])).toContain(note)
    expect(system(withTask.requests[0])).not.toContain("no sub-agents")
    expect(system(plain.requests[0])).not.toContain("no sub-agents")
    // The note comes after everything the line already said: the bytes before it are those of the same line without it.
    const line = system(without.requests[0])
    expect(line.endsWith(note)).toBe(true)
    expect(capabilityIndex({ listed: ["webfetch", "memory"], deferred: [], noTask: true })).toBe(`${capabilityIndex({ listed: ["webfetch", "memory"], deferred: [] })}${note}`)
  })

  test("a catalogue that never had task (the tier has no sub-agents) carries no note", async () => {
    const { provider, requests } = scripted([stop("ok")])
    await createNativeEngine({
      provider, tools: [named("read")], history: memoryHistory(), cwdFor: () => "/repo",
      system: (_cwd, context) => `sys ${context?.tools ? capabilityIndex(context.tools) : ""}`, compactionPrompt: "summarize",
      permissionPolicy: () => ({}),
    }).runTurn(turn({ excludeTools: ["webfetch"] }))
    expect(String(requests[0]!.system)).not.toContain("no sub-agents")
  })
})
