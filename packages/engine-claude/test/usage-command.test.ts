import { describe, expect, test } from "bun:test"
import { createVirtualClock } from "@mendcode/kernel"
import { readClaudeUsage, type ClaudeTransport } from "../src"

/** A stand-in for one `claude` process answering the stream-json protocol, as in quota-probe.test.ts. */
function fakeProcess(onUser: (push: (message: unknown) => void) => void, commands: string[] | undefined = ["compact", "usage"]) {
  const queue: string[] = []
  let wake: (() => void) | undefined
  let done = false
  const written: any[] = []
  const push = (message: unknown) => { queue.push(JSON.stringify(message)); wake?.() }
  const transport: ClaudeTransport = {
    write(line) {
      const message = JSON.parse(line)
      written.push(message)
      if (message.type === "control_request" && message.request?.subtype === "initialize") push({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: { commands: commands.map((name) => ({ name })) } } })
      if (message.type === "user") onUser(push)
    },
    lines: (async function* () {
      while (!done || queue.length) {
        if (queue.length) { yield queue.shift()!; continue }
        await new Promise<void>((resolve) => (wake = resolve))
      }
    })(),
    close() { done = true; wake?.() },
    exited: Promise.resolve(0),
    stderrTail: () => "",
  }
  return { transport, written }
}

const PAGE = "Current week (all models): 74% used · resets Dec 12 at 12pm (America/New_York)"

describe("Claude Code's /usage, read without a model turn", () => {
  test("sends /usage once, with every tool, hook and MCP server off, and returns what Claude Code itself answered", async () => {
    const fake = fakeProcess((push) => {
      push({ type: "assistant", message: { model: "<synthetic>", content: [{ type: "text", text: PAGE }] } })
      push({ type: "result", subtype: "success", num_turns: 0, total_cost_usd: 0, result: PAGE })
    })
    let args: string[] = []
    const text = await readClaudeUsage({ cwd: "/probe", clock: createVirtualClock(5), transportFactory: (input) => { args = input.args; return fake.transport } })
    expect(text).toBe(PAGE)
    expect(fake.written.filter((message) => message.type === "user").map((message) => JSON.stringify(message.message.content))).toEqual([JSON.stringify([{ type: "text", text: "/usage" }])])
    expect(args[args.indexOf("--tools") + 1]).toBe("")
    expect(args).toContain("--no-session-persistence")
    expect(args).toContain("--strict-mcp-config")
    expect(JSON.parse(args[args.indexOf("--settings") + 1]!)).toEqual({ disableAllHooks: true })
  })

  test("a Claude Code that sends /usage to a real model is stopped at its first answer and the read fails", async () => {
    const fake = fakeProcess((push) => {
      push({ type: "assistant", message: { model: "claude-haiku-4-5", content: [{ type: "text", text: "I can't check usage." }] } })
      push({ type: "result", subtype: "success", num_turns: 1, total_cost_usd: 0.001, result: "I can't check usage." })
    })
    await expect(readClaudeUsage({ cwd: "/probe", clock: createVirtualClock(5), transportFactory: () => fake.transport })).rejects.toThrow("no /usage command")
  })

  test("a Claude Code that does not list /usage is sent no prompt at all, so nothing can be spent", async () => {
    const fake = fakeProcess((push) => push({ type: "assistant", message: { model: "claude-haiku-4-5", content: [] } }), ["compact"])
    await expect(readClaudeUsage({ cwd: "/probe", clock: createVirtualClock(5), transportFactory: () => fake.transport })).rejects.toThrow("no /usage command")
    expect(fake.written.filter((message) => message.type === "user")).toEqual([])
  })

  test("an empty answer fails plainly", async () => {
    const fake = fakeProcess((push) => push({ type: "result", subtype: "success", num_turns: 0, result: "" }))
    await expect(readClaudeUsage({ cwd: "/probe", clock: createVirtualClock(5), transportFactory: () => fake.transport })).rejects.toThrow("/usage answered nothing")
  })
})
