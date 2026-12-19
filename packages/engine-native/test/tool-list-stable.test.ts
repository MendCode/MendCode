import { describe, expect, test } from "bun:test"
import type { Settings } from "@mendcode/protocol"
import { defineTool } from "@mendcode/tools"
import { z } from "zod"
import { MAX_DISCOVERED_TOOLS } from "../src/tool-discovery"
import { createNativeEngine, memoryHistory, type ModelRequest } from "../src"
import { callTool, scriptedProvider, stop, turn } from "./harness"

/**
 * The tool list opens every provider's cached prefix. A deferred tool that leaves it or comes back between two calls of a chat makes the
 * next call read the whole conversation uncached: a background command that ended took `shell_kill` and `shell_output` out of the list
 * (they are implied only while one runs), and the next one put them back.
 */
const tool = (name: string) => defineTool({ name, description: `${name} fixture`, permission: "read", args: z.object({ path: z.string().optional() }), execute: async () => ({ output: `${name} ran`, title: name, isError: false, truncated: false }) })
const names = (request: ModelRequest) => request.tools.map((spec) => spec.name)

function chat(steps: Parameters<typeof scriptedProvider>[0], runningBefore: (call: number) => boolean, more: string[] = []) {
  const { provider, requests } = scriptedProvider(steps)
  const settings: Settings = { tier: "full" }
  const engine = createNativeEngine({
    provider, history: memoryHistory(), tools: [tool("read"), tool("shell_output"), tool("shell_kill"), ...more.map(tool)],
    cwdFor: () => "/repo", system: () => "sys", compactionPrompt: "summarize", permissionPolicy: () => settings,
    // A background command runs only while the given calls are prepared (the call about to be sent is `requests.length + 1`).
    background: () => ({ list: () => (runningBefore(requests.length + 1) ? [{ id: "bg_1" }] : []) }) as never,
  })
  return { engine, requests }
}

describe("a chat's tool list only grows", () => {
  test("a background command that ends keeps its tools listed, inside a turn and into the next turn", async () => {
    const { engine, requests } = chat([
      callTool("read", { path: "a" }), callTool("read", { path: "b" }), callTool("read", { path: "c" }), stop("done"),
      callTool("read", { path: "d" }), stop("again"),
    ], (call) => call === 2)
    const first = turn({ text: "work", mode: () => "full" })
    await engine.runTurn(first.input)
    await engine.runTurn(turn({ text: "more", sessionId: first.input.sessionId, mode: () => "full" }).input)
    expect(requests).toHaveLength(6)
    const lists = requests.map(names)
    expect(lists[1], "the running command implies its tools").toContain("shell_kill")
    for (let index = 1; index < lists.length; index++) {
      const before = lists[index - 1]!, now = lists[index]!
      expect(now.slice(0, before.length), `call ${index + 1} starts with call ${index}'s list`).toEqual(before)
    }
  })

  test("a list full of found tools still takes the ones a running background command needs", async () => {
    const found = Array.from({ length: MAX_DISCOVERED_TOOLS + 2 }, (_, index) => `catalog_${index}`)
    const { engine, requests } = chat([...found.map((name) => callTool(name, {})), callTool("read", { path: "a" }), stop("done")], (call) => call > found.length, found)
    await engine.runTurn(turn({ text: "work", mode: () => "full" }).input)
    const full = names(requests[found.length - 1]!), last = names(requests.at(-1)!)
    expect(full.filter((name) => name.startsWith("catalog_"))).toHaveLength(MAX_DISCOVERED_TOOLS)
    expect(last).toEqual(expect.arrayContaining(["shell_output", "shell_kill"]))
    expect(last.slice(0, full.length)).toEqual(full)
  })

  test("each session keeps its own list", async () => {
    const { engine, requests } = chat([callTool("read", { path: "a" }), stop("done"), stop("other")], (call) => call === 2)
    const first = turn({ text: "work", mode: () => "full" })
    await engine.runTurn(first.input)
    await engine.runTurn(turn({ text: "fresh", mode: () => "full" }).input)
    expect(names(requests[1]!)).toContain("shell_kill")
    expect(names(requests[2]!)).not.toContain("shell_kill")
  })
})
