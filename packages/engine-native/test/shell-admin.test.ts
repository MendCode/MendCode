import { describe, expect, test } from "bun:test"
import type { Settings } from "@mendcode/protocol"
import { ADMIN_SHELL_TOOL, BUILTIN_TOOLS, defineTool, shellAdmin } from "@mendcode/tools"
import { createNativeEngine, memoryHistory } from "../src"
import { callTool, scriptedProvider, stop, turn } from "./harness"

/** The real tool's schema, card rule and refusal; its run is a log entry, so nothing is ever elevated here. */
function stubbed(log: string[]) {
  return defineTool({ ...shellAdmin, execute: async ({ argv }) => (log.push(argv.join(" ")), { output: "ran as admin", truncated: false, title: "admin", isError: false }) })
}
const withoutAdmin = BUILTIN_TOOLS.filter((tool) => tool.name !== ADMIN_SHELL_TOOL)
const firstRequest = async (tools: typeof BUILTIN_TOOLS, settings: Settings) => {
  const { provider, requests } = scriptedProvider([stop("a")])
  await createNativeEngine({ provider, history: memoryHistory(), tools, cwdFor: () => "/repo", system: () => "sys", compactionPrompt: "summarize", permissionPolicy: () => settings }).runTurn(turn({ text: "go" }).input)
  return JSON.stringify(requests[0]!.tools)
}

describe("shell_admin costs no request bytes until a session looks for it", () => {
  test("every tier, and no tier at all, sends the same tools with it as without it", async () => {
    for (const settings of [{}, { tier: "minimalist" }, { tier: "balanced" }, { tier: "full" }, { tier: "balanced", experimental: { tool_discovery: false } }] as Settings[]) {
      expect(await firstRequest(BUILTIN_TOOLS, settings)).toBe(await firstRequest(withoutAdmin, settings))
    }
  })

  test("tool_search finds it by sudo, admin or root", async () => {
    for (const query of ["sudo", "admin", "root"]) {
      const { provider, requests } = scriptedProvider([callTool("tool_search", { query, limit: 3 }), stop("done")])
      await createNativeEngine({ provider, history: memoryHistory(), tools: [...BUILTIN_TOOLS], cwdFor: () => "/repo", system: () => "sys", compactionPrompt: "summarize", permissionPolicy: () => ({ tier: "balanced" }) }).runTurn(turn({ text: "go" }).input)
      expect(requests.at(-1)!.tools.map((tool) => tool.name)).toContain(ADMIN_SHELL_TOOL)
    }
  })
})

describe("shell_admin asks on its own card every time, and only in the user's own local turn", () => {
  const call = { argv: ["true"], reason: "test" }
  function run(options: { attended: boolean; mode: "full" | "ask"; answer: "approve" | "deny" }) {
    const log: string[] = []
    const { provider, requests } = scriptedProvider([callTool("tool_search", { query: "sudo", limit: 1 }), callTool(ADMIN_SHELL_TOOL, call), stop("done")])
    const engine = createNativeEngine({ provider, history: memoryHistory(), tools: [...withoutAdmin, stubbed(log)], cwdFor: () => process.cwd(), system: () => "sys", compactionPrompt: "summarize", permissionPolicy: () => ({ tier: "balanced" }) })
    const t = turn({ text: "load the driver as admin", mode: () => options.mode, answers: [options.answer === "approve" ? { kind: "approve", scope: "session" } : { kind: "deny" }] })
    t.input.authority = { sourceId: "item", text: "load the driver as admin", ...(options.attended ? { attended: true } : {}) }
    return { log, requests, t, done: engine.runTurn(t.input) }
  }
  const lastOutput = (requests: ReturnType<typeof scriptedProvider>["requests"]) => (requests.at(-1)!.messages.at(-1) as { output: string }).output

  test("full access still shows the card, with no rule to save; an approval covers this call only", async () => {
    const first = run({ attended: true, mode: "full", answer: "approve" })
    await first.done
    expect(first.t.asked).toHaveLength(1)
    expect(first.t.asked[0]).toMatchObject({ kind: "approval", tool: ADMIN_SHELL_TOOL, title: "Run as administrator (root)?", permissionContext: { always: [] } })
    expect(first.t.asked[0]!.detail).toContain("as administrator (root): [\"true\"]")
    expect(first.log).toEqual(["true"])
    // A "session" answer is not remembered: the next call asks again.
    const second = run({ attended: true, mode: "full", answer: "deny" })
    await second.done
    expect(second.t.asked).toHaveLength(1)
    expect(second.log).toEqual([])
  })

  test("a turn not typed in the user's own terminal is refused before any card", async () => {
    const remote = run({ attended: false, mode: "full", answer: "approve" })
    await remote.done
    expect(remote.t.asked).toEqual([])
    expect(remote.log).toEqual([])
    expect(lastOutput(remote.requests)).toContain("only the main agent of a turn the user typed in their own terminal")
  })
})
