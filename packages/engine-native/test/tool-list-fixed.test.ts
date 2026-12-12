import { describe, expect, test } from "bun:test"
import type { Settings } from "@mendcode/protocol"
import { CHATGPT_PLAN_ROUTE } from "../src/chatgpt-auth"
import { ADAPTERS, fileTool, recordLineage } from "./prefix-harness"

/**
 * The tool list opens the cached prefix on every provider, so any tool added to it mid-chat makes the next call read the whole
 * conversation uncached. A background command used to add `shell_output` and `shell_kill` on the call after it started; a `task`, its
 * `task_status`. Those auxiliary tools are listed from the first call whenever the tool that implies them is, and the ChatGPT
 * subscription backend loads what `tool_search` finds inside the conversation, so the list a chat sends there never changes.
 */
const settings: Settings = { tier: "full" }
const tools = ["read", "shell", "shell_output", "shell_kill", "task", "task_status", "webfetch", "notebook_edit"].map((name) => fileTool(name, 400))
const tooling = (body: Record<string, any>) => JSON.stringify(body.tools ?? [])

const steps = [
  { calls: [{ name: "read", args: { path: "a.ts" } }] },
  { calls: [{ name: "shell", args: { command: "sleep 60", background: true } }] },
  { calls: [{ name: "shell_output", args: { id: "bg_1" } }] },
  { calls: [{ name: "task", args: { description: "look", prompt: "look" } }] },
  { calls: [{ name: "read", args: { path: "b.ts" } }] },
  { text: "Done." },
]

describe("a chat's tool list never changes", () => {
  for (const adapter of ADAPTERS) {
    test(`${adapter}: a background command and a task leave the tool list as the first call sent it`, async () => {
      const calls = await recordLineage({ adapter, tools, turns: [{ text: "work", steps }], engineOptions: { permissionPolicy: () => settings } })
      expect(calls).toHaveLength(steps.length)
      const first = tooling(calls[0]!.body)
      for (const name of ["shell_output", "shell_kill", "task_status"]) expect(first, `${name} is listed from the first call`).toContain(`"${name}"`)
      for (const [index, call] of calls.entries()) expect(tooling(call.body), `call ${index + 1}`).toBe(first)
    })
  }

  // The plan route refuses the client-executed `tool_search` (400 subscription_sharing_unsupported_capability), so a find there still appends
  // to the list, once: `CHATGPT_PLAN_ROUTE.clientToolSearch` stays false.
  test("the ChatGPT plan route keeps the function shape of tool_search", () => expect(CHATGPT_PLAN_ROUTE.clientToolSearch).toBe(false))

  for (const [route, responses] of [["ChatGPT subscription backend", { clientToolSearch: true, systemAsDeveloper: true }]] as const) {
    test(`${route}: a tool found with tool_search is loaded in the conversation, not added to the list`, async () => {
      const calls = await recordLineage({
        adapter: "responses", tools, responses,
        turns: [{ text: "edit the notebook", steps: [{ calls: [{ name: "tool_search", args: { query: "notebook" } }] }, { calls: [{ name: "notebook_edit", args: { path: "a.ipynb" } }] }, { text: "Done." }] }],
        engineOptions: { permissionPolicy: () => settings },
      })
      expect(calls).toHaveLength(3)
      for (const [index, call] of calls.entries()) expect(tooling(call.body), `call ${index + 1}`).toBe(tooling(calls[0]!.body))
      expect(JSON.stringify(calls[1]!.body.input)).toContain("tool_search_output")
    })
  }
})
