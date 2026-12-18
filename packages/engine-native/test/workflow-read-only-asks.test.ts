import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { z } from "zod"
import type { PermissionMode, WorkflowTaskExecution } from "@mendcode/protocol"
import { defineTool, type Tool } from "@mendcode/tools"
import { createGrantStore, createNativeEngine, memoryHistory, type ModelEvent } from "../src"
import { callTool, scriptedProvider, stop, turn } from "./harness"

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const temp = () => { const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "wf-read-asks-"))); dirs.push(dir); return dir }

/** A workflow task's turn as the daemon routes it: a read-only task runs in plan mode, whatever its run's permission. */
function taskTurn({ runPermission, readOnly = true, steps, extraTools = [], inheritedRoots }: { runPermission: PermissionMode; readOnly?: boolean; steps: ModelEvent[][]; extraTools?: Tool[]; inheritedRoots?: string[] }) {
  const cwd = temp()
  const log: string[] = []
  const tools = ["read", "write"].map((name) => defineTool({ name, description: name, permission: name === "read" ? "read" : "write", args: z.object({ path: z.string().optional() }), execute: async (args) => { log.push(`${name}:${args.path}`); return { output: "ok", title: name, isError: false, truncated: false } } }))
  const { provider } = scriptedProvider(steps)
  const engine = createNativeEngine({
    provider, tools, history: memoryHistory(), grants: createGrantStore(), cwdFor: () => cwd, system: () => "sys", compactionPrompt: "summarize", permissionPolicy: () => ({}),
    ...(extraTools.length ? { projectTools: async () => extraTools } : {}),
    ...(inheritedRoots ? { loopRun: { reportOnly: () => false, inheritedReads: () => ({ all: false, roots: inheritedRoots }) } } : {}),
  })
  const execution: WorkflowTaskExecution = { directory: cwd, workspace: readOnly ? { mode: "read-only" } : { mode: "in-place" }, permission: runPermission, readOnly }
  const t = turn({ text: "research", mode: () => (readOnly ? "plan" : runPermission), answers: [{ kind: "deny" }, { kind: "deny" }] })
  t.input.workflow = { execution, beforeCall: () => undefined, reserveChild: () => false }
  return { engine, input: t.input, asked: t.asked, log, cwd }
}

describe("read-only workflow tasks never stop for read-only calls", () => {
  test("a task of a full-access run reads outside the project without asking, and still cannot write", async () => {
    const outside = temp()
    const file = path.join(outside, "rules", "notes.md")
    const h = taskTurn({ runPermission: "full", steps: [callTool("read", { path: file }), callTool("write", { path: path.join(outside, "x") }), stop("ok")] })
    await h.engine.runTurn(h.input)
    expect(h.asked).toEqual([])
    expect(h.log).toEqual([`read:${file}`])
  })

  test("a task of a run that asks reads the starter's directories without asking and asks, naming the path, for any other", async () => {
    const shared = temp(), other = temp()
    const h = taskTurn({ runPermission: "ask", inheritedRoots: [shared], steps: [callTool("read", { path: path.join(shared, "a.md") }), callTool("read", { path: path.join(other, "b.md") }), stop("ok")] })
    await h.engine.runTurn(h.input)
    expect(h.log).toEqual([`read:${path.join(shared, "a.md")}`])
    expect(h.asked.map((request) => [request.title, request.tool])).toEqual([["external directory access", "read"]])
    expect(h.asked[0]?.detail).toContain(path.join(other, "*"))
  })

  test("a repeated read-only call is refused for the model to adapt, never left waiting for a person", async () => {
    const h = taskTurn({ runPermission: "ask", steps: [...Array.from({ length: 3 }, () => callTool("read", { path: "a.md" })), stop("adapted")] })
    await h.engine.runTurn(h.input)
    expect(h.asked).toEqual([])
    expect(h.log).toEqual(["read:a.md", "read:a.md"])
  })

  test("an MCP tool that declares read-only runs in a full-access run's read-only task and asks in a run that asks", async () => {
    const calls: string[] = []
    const peek = { ...defineTool({ name: "mcp__docs__peek", description: "peek", permission: "execute", args: z.object({}), execute: async () => { calls.push("peek"); return { output: "ok", title: "peek", isError: false, truncated: false } } }), readOnlyHint: true } as Tool
    const call = (): ModelEvent[] => [{ type: "tool_call", call: { callId: `peek-${calls.length}`, name: "mcp__docs__peek", args: {} } }, { type: "finish", reason: "tool_calls" }]
    const full = taskTurn({ runPermission: "full", extraTools: [peek], steps: [call(), stop("ok")] })
    await full.engine.runTurn(full.input)
    expect(full.asked).toEqual([])
    expect(calls).toEqual(["peek"])
    const asking = taskTurn({ runPermission: "ask", extraTools: [peek], steps: [call(), stop("ok")] })
    await asking.engine.runTurn(asking.input)
    expect(asking.asked.map((request) => request.tool)).toEqual(["mcp__docs__peek"])
    expect(calls).toEqual(["peek"])
  })
})
