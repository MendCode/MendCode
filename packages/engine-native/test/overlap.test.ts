import { describe, expect, test } from "bun:test"
import { defineTool } from "@mendcode/tools"
import { z } from "zod"
import { createNativeEngine, memoryHistory } from "../src"
import { callTool, scriptedProvider, stop, turn } from "./harness"

const LINE = "[overlap] session «Docs» ran `bun test` at the same time; a.ts changed meanwhile, and a change made by either may show in this result."

function setup(port: NonNullable<Parameters<typeof createNativeEngine>[0]["overlap"]>, tool: { name: string; args: unknown }) {
  const ran: string[] = []
  const { provider, requests } = scriptedProvider([callTool(tool.name, tool.args), stop("done")])
  const shell = defineTool({ name: "shell", description: "shell", permission: "execute", args: z.object({ command: z.string() }), execute: async ({ command }) => (ran.push(command), { output: "a.ts changed", truncated: false, title: "shell", isError: false }) })
  const edit = defineTool({ name: "edit", description: "edit", permission: "write", args: z.object({ path: z.string(), text: z.string() }), execute: async ({ path }) => (ran.push(path), { output: "edited", truncated: false, title: "edit", isError: false }) })
  const engine = createNativeEngine({ provider, tools: [shell, edit], history: memoryHistory(), cwdFor: () => "/repo", system: () => "sys", compactionPrompt: "summarize", overlap: port })
  return { engine, ran, requests }
}

describe("overlap notes in the native engine", () => {
  test("a call another one overlapped: the model reads the line at the end of its result, the card gets it as a note, not as output", async () => {
    const begun: unknown[] = []
    const { engine, requests } = setup({ begin: async (call) => (begun.push(call), { end: async () => ({ line: LINE, detail: ["session «Docs»: `bun test`", "changed meanwhile: a.ts"] }) }), read: () => {} }, { name: "shell", args: { command: "git diff" } })
    const { input, events } = turn({ text: "go", mode: () => "full" })
    await engine.runTurn(input)
    expect(begun).toEqual([{ sessionId: input.sessionId, cwd: "/repo", tool: "shell", command: "git diff", files: [] }])
    expect(requests[1]!.messages.flatMap((message) => (message.role === "tool" ? [message.output] : []))).toEqual([`a.ts changed\n${LINE}`])
    const completed = events.find((event) => event.type === "item.completed" && event.meta?.overlap !== undefined)
    expect(completed?.type === "item.completed" && completed.text).toBe("a.ts changed")
    expect(completed?.type === "item.completed" && completed.meta?.overlapDetail).toBe("session «Docs»: `bun test`\nchanged meanwhile: a.ts")
  })

  test("a call nothing overlapped carries no line and no note", async () => {
    const { engine, requests } = setup({ begin: async () => ({ end: async () => undefined }), read: () => {} }, { name: "shell", args: { command: "ls" } })
    const { input, events } = turn({ text: "go", mode: () => "full" })
    await engine.runTurn(input)
    expect(requests[1]!.messages.flatMap((message) => (message.role === "tool" ? [message.output] : []))).toEqual(["a.ts changed"])
    expect(events.some((event) => event.type === "item.completed" && event.meta?.overlap !== undefined)).toBe(false)
  })

  test("a refused edit does not run: the model reads why, as an error", async () => {
    const refuse = "[overlap] Not applied: session «Docs» is editing a.ts right now. Wait for it, read a.ts again, then make your change on top of theirs."
    const { engine, ran, requests } = setup({ begin: async () => ({ refuse, end: async () => undefined }), read: () => {} }, { name: "edit", args: { path: "a.ts", text: "x" } })
    const { input } = turn({ text: "go", mode: () => "full" })
    await engine.runTurn(input)
    expect(ran).toEqual([])
    const result = requests[1]!.messages.find((message) => message.role === "tool")
    expect(result?.role === "tool" && [result.output, result.isError]).toEqual([refuse, true])
  })
})
