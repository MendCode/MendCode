import { describe, expect, test } from "bun:test"
import type { MemoryContributeInput } from "@mendcode/protocol"
import { createMemoryApi, type ExtensionMemoryPort } from "../src/extensions/memory-api"
import type { ExtensionRecord } from "../src/extensions/types"

const record = (patch: Partial<ExtensionRecord> = {}) => ({ layer: "user", ...patch }) as ExtensionRecord

function setup(patch: Partial<ExtensionRecord> = {}) {
  const sent: MemoryContributeInput[] = []
  const failures: string[] = []
  const port: ExtensionMemoryPort = {
    directory: (sessionId) => sessionId === "ses_here" ? "/repo" : sessionId === "ses_there" ? "/elsewhere" : undefined,
    recall: async () => ({ memories: [], budgetTokens: 1_500, tokens: 0, omitted: 0 }),
    contribute: async (_sessionId, input) => { sent.push(input); return { outcome: "pending", memoryId: "mem_1", redacted: 0, remaining: 9 } },
  }
  const { memory } = createMemoryApi({ record: record(patch), name: "example-package", port, fail: (message) => failures.push(message) })
  return { memory, sent, failures }
}

describe("api.memory for extensions", () => {
  test("a proposal carries the extension's own name, whatever the extension passes", async () => {
    const { memory, sent } = setup()
    const answer = await memory.contribute("ses_here", { text: "Run the linter first", evidence: "seen twice", confidence: 0.6, package: "someone-else" } as Parameters<typeof memory.contribute>[1])
    expect(answer).toEqual({ ok: true, outcome: "pending", memoryId: "mem_1", remaining: 9 })
    expect(sent).toEqual([{ package: "example-package", text: "Run the linter first", evidence: "seen twice", confidence: 0.6 }])
  })

  test("bad input and unknown sessions answer an error and send nothing", async () => {
    const { memory, sent, failures } = setup()
    expect(await memory.contribute("ses_here", { text: "A fact", evidence: "seen", confidence: 3 })).toMatchObject({ ok: false })
    expect(await memory.contribute("ses_here", { text: "", evidence: "seen", confidence: 0.5 })).toMatchObject({ ok: false })
    expect(await memory.contribute("ses_nowhere", { text: "A fact", evidence: "seen", confidence: 0.5 })).toMatchObject({ ok: false, error: "memory.contribute: unknown session" })
    expect(await memory.recall("ses_here", { budgetTokens: 0 })).toMatchObject({ ok: false })
    expect(sent).toEqual([])
    expect(failures).toHaveLength(4)
  })

  test("a project extension acts only on its own project's sessions", async () => {
    const { memory, sent } = setup({ layer: "project", scopeDir: "/repo" })
    expect(await memory.recall("ses_here", { task: "deploy" })).toMatchObject({ ok: true })
    expect(await memory.recall("ses_there")).toMatchObject({ ok: false })
    expect(await memory.contribute("ses_there", { text: "A fact", evidence: "seen", confidence: 0.5 })).toMatchObject({ ok: false })
    expect(sent).toEqual([])
  })

  test("without a daemon port every call answers an error", async () => {
    const { memory } = createMemoryApi({ record: record(), name: "example-package", port: undefined, fail: () => {} })
    expect(await memory.recall("ses_here")).toMatchObject({ ok: false })
  })
})
