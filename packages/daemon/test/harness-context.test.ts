import { afterEach, describe, expect, test } from "bun:test"
import { ContextReport, type ModelInfo, type SessionEvent } from "@mendcode/protocol"
import { createHarnessHistory, harnessContextReport } from "../src/harness-context"
import { boot, openSession, say, stop, type NativeHarness } from "./native-harness"

let seq = 0
const item = (kind: string, text: string, extra: { meta?: object; done?: object; turnId?: string; status?: string } = {}) => {
  const itemId = `itm_${++seq}`
  return [{ type: "item.started", itemId, turnId: extra.turnId ?? "t", kind, seq, ...(extra.meta ? { meta: extra.meta } : {}) }, { type: "item.completed", itemId, status: extra.status ?? "ok", text, seq: ++seq, ...extra.done }] as unknown as SessionEvent[]
}
const held = (events: SessionEvent[], undone: string[] = []) => { const fold = createHarnessHistory(new Set(undone)); fold.add(events); return fold.result() }
const usage = (context: number, at = 1_000_000) => ({ type: "usage.recorded", provider: "claude", model: "claude-opus", input: 0, output: 0, cacheRead: 0, cacheWrite: 0, context, seq: at }) as never
const total = (entries: ReadonlyArray<{ tokens: number }> | undefined) => (entries ?? []).reduce((sum, entry) => sum + entry.tokens, 0)

describe("/context for a session Claude Code or Codex runs", () => {
  test("the history is MendCode's transcript by role; the rest of the measured context is the harness's own prompt, tools and files", () => {
    const report = harnessContextReport({
      harness: "Claude Code", model: "claude-opus", contextWindow: 200_000, compactAtTokens: 200_000, lastUsage: usage(30_000),
      history: held([...item("user_message", "u".repeat(4_000)), ...item("tool_call", "o".repeat(7_990), { meta: { tool: "shell: npm" } }), ...item("agent_message", "a".repeat(2_000))]),
    })
    expect(ContextReport.parse(report)).toBeTruthy()
    expect(report.sections.map((entry) => [entry.id, entry.tokens])).toEqual([["system:harness", 26_500], ["history:user", 1_000], ["history:assistant", 500], ["history:tool", 2_000]])
    expect(report).toMatchObject({ measuredTokens: 30_000, estimatedTokens: 30_000, contextWindow: 200_000 })
    expect(report.largest[0]).toMatchObject({ role: "tool", preview: "shell: npm" })
  })

  test("messages never take more than what is used, and the parts add up to it", () => {
    const history = held(item("user_message", "u".repeat(4_571_920)))
    const report = harnessContextReport({ harness: "Codex", model: "gpt", history, lastUsage: usage(181_331), compactAtTokens: 239_000 })
    expect(report.categories).toMatchObject([{ id: "messages", tokens: 181_331 }])
    expect(total(report.sections)).toBe(181_331)
    // One message is no larger than all of them.
    expect(report.largest.map((entry) => entry.tokens)).toEqual([181_331])
    const read = harnessContextReport({ harness: "Codex", model: "gpt", history: held(item("tool_call", "o".repeat(800_000), { meta: { tool: "read: a.ts" } })), lastUsage: usage(50_000), compactAtTokens: 239_000 })
    expect(read.files).toMatchObject([{ path: "a.ts", tokens: 50_000 }])
    expect(harnessContextReport({ harness: "Codex", model: "gpt", history, compactAtTokens: 100 }).measuredTokens).toBeUndefined()
  })

  test("only what came after the last finished compaction counts, with its summary; a count from before it is not used", () => {
    const before = item("tool_call", "o".repeat(400_000), { meta: { tool: "read: old.ts" } })
    const packed = item("compaction", "s".repeat(4_000), { done: { meta: { postTokens: 21_000 } } })
    const after = item("tool_call", "n".repeat(8_000), { meta: { tool: "read: new.ts" } })
    const history = held([...before, ...packed, ...item("compaction", "failed", { status: "error" }), ...after])
    expect(history.byRole).toMatchObject({ user: { chars: 4_000, count: 1 }, tool: { count: 1 } })
    expect(history.files.map((file) => file.path)).toEqual(["new.ts"])
    const report = harnessContextReport({ harness: "Claude Code", model: "m", history, lastUsage: usage(230_000, 1), compactAtTokens: 239_000 })
    expect(report.measuredTokens).toBeUndefined()
    expect(report.estimatedTokens).toBe(21_000)
    expect(total(report.categories)).toBe(21_000)
  })

  test("sizes are the real ones past any display limit; a sub-agent's and an undone turn's messages are left out", () => {
    const big = [12_000, 24_000, 36_000, 48_000, 60_000].flatMap((size, index) => item("tool_call", "x".repeat(size), { meta: { tool: `read: f${index}.ts` } }))
    const history = held([...big, ...item("agent_message", "z".repeat(90_000), { meta: { agentParent: "x" } }), ...item("user_message", "z".repeat(90_000), { turnId: "gone" })], ["gone"])
    expect(history.largest.map((entry) => entry.chars)).toEqual([60_011, 48_011, 36_011, 24_011, 12_011])
    expect(history.byRole.user.count + history.byRole.assistant.count).toBe(0)
  })

  test("what Claude Code itself reports wins over every estimate, and the last call's count stays the measured one", () => {
    const live = { usedTokens: 60_000, compactAtTokens: 417_000, categories: [{ id: "memory", label: "memory", chars: 40_000, tokens: 10_000, count: 2 }, { id: "messages", label: "messages", chars: 200_000, tokens: 50_000 }], memoryFiles: [{ id: "file:a", label: "a", chars: 40_000, tokens: 10_000 }] }
    const report = harnessContextReport({ harness: "Claude Code", model: "m", history: held(item("user_message", "hi")), live, lastUsage: usage(61_500), contextWindow: 1_000_000, compactAtTokens: 1 })
    expect(ContextReport.parse(report)).toMatchObject({ measuredTokens: 61_500, estimatedTokens: 60_000, compactAtTokens: 417_000, memoryFiles: [{ label: "a" }] })
    expect(total(report.categories)).toBe(60_000)
    expect(report.categories!.find((entry) => entry.id === "messages")).toMatchObject({ tokens: 50_000, count: 1 })
  })
})

describe("context.query through the daemon", () => {
  let h: NativeHarness | undefined
  afterEach(async () => { await h?.cleanup(); h = undefined })

  test("a session on a Claude Code model gets a report instead of an error", async () => {
    const claude: ModelInfo = { id: "claude-test", name: "Claude test · Claude Code", efforts: [], contextWindow: 200_000, engine: "claude" }
    h = await boot({ steps: [stop("done")], extraModels: [claude] })
    const id = await openSession(h)
    await say(h, id, "what is in the context?")
    expect(await h.client.send({ type: "session.model.set", sessionId: id, choice: { model: "claude-test" } })).toMatchObject({ ok: true })
    const reply = await h.client.send({ type: "context.query", sessionId: id })
    if (!reply.ok) throw new Error(reply.error.message)
    const report = ContextReport.parse(reply.result)
    // Claude Code's catalog window is not what it serves: unknown until a call reports it.
    expect(report).toMatchObject({ model: "claude-test", harness: "Claude Code" })
    expect(report.contextWindow).toBeUndefined()
    expect(report.sections.find((entry) => entry.id === "history:user")).toMatchObject({ count: 1 })
    expect(report.sections.find((entry) => entry.id === "history:assistant")).toMatchObject({ count: 1 })
  }, 15_000)
})
