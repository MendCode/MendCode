import { describe, expect, test } from "bun:test"
import { createIdFactory } from "@mendcode/protocol"
import type { EngineEvent } from "@mendcode/kernel"
import { createTurnMapper, markProcessSpend, processSpend, spendSince, type ClaudeSpendMark } from "../src"

type Usage = Extract<EngineEvent, { type: "usage" }>
const ids = createIdFactory({ now: () => 1_000 })

/** One turn through a fresh mapper sharing `mark` with the process; returns its usage events in order, and the mapper. */
function runTurn(mark: ClaudeSpendMark, messages: Array<Record<string, unknown>>, options: { finish?: "interrupted"; model?: string } = {}) {
  const events: EngineEvent[] = []
  const mapper = createTurnMapper({ newItemId: () => ids("item"), emit: (event) => void events.push(event), model: options.model ?? "claude-opus-5-5", processMark: mark, compactAt: 250_000 })
  for (const message of messages) mapper.accept(message)
  if (options.finish) mapper.finish(options.finish)
  return events.filter((event): event is Usage => event.type === "usage")
}

/** A whole main-thread assistant message with its call's usage. */
const mainCall = (id: string, usage: Record<string, number>, model = "claude-opus-5-5") => ({ type: "assistant", parent_tool_use_id: null, message: { id, model, usage, content: [] } })
/** The model's Agent call, streamed, so the mapper knows the sub-agent whose records name it. */
const agentCall = (toolUseId: string, index = 0) => [
  { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_start", index, content_block: { type: "tool_use", id: toolUseId, name: "Agent" } } },
  { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify({ description: "look", prompt: "look", subagent_type: "Explore" }) } } },
  { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_stop", index } },
]
/** A sub-agent's whole assistant message, as Claude Code forwards it with the Agent call's id. */
const agentMessage = (toolUseId: string, id: string, usage: Record<string, number>, model: string) => ({ type: "assistant", parent_tool_use_id: toolUseId, message: { id, model, usage, content: [] } })
const result = (usage: Record<string, unknown>, modelUsage: Record<string, Record<string, number>>) => ({ type: "result", subtype: "success", is_error: false, usage, modelUsage })
const sum = (events: Usage[], field: "input" | "output" | "reasoning" | "cacheRead" | "cacheWrite") => events.reduce((total, event) => total + event[field], 0)

describe("Claude Code turn usage from the process's running total", () => {
  test("a sub-agent's calls count, under the sub-agent's model, though the result's own usage covers only the main thread", () => {
    const main = { input_tokens: 6, output_tokens: 3_128, cache_read_input_tokens: 181_611, cache_creation_input_tokens: 4_000 }
    const agent = { input_tokens: 40, output_tokens: 12_985, cache_read_input_tokens: 900_000, cache_creation_input_tokens: 30_000 }
    const events = runTurn({ spend: {} }, [
      ...agentCall("toolu_agent"),
      agentMessage("toolu_agent", "msg_agent", agent, "claude-haiku-5-5"),
      mainCall("msg_main", main),
      result({ ...main, output_tokens_details: { thinking_tokens: 900 } }, {
        // Claude Code lists the sub-agent's model first: the main model's event still comes last, with the context.
        "claude-haiku-5-5": { inputTokens: 40, outputTokens: 12_985, cacheReadInputTokens: 900_000, cacheCreationInputTokens: 30_000, thinkingTokens: 2_000 },
        "claude-opus-5-5": { inputTokens: 6, outputTokens: 3_128, cacheReadInputTokens: 181_611, cacheCreationInputTokens: 4_000, thinkingTokens: 900, contextWindow: 1_000_000 },
      }),
    ])
    expect(events.map((event) => event.model)).toEqual(["claude-haiku-5-5", "claude-opus-5-5"])
    expect(events[0]).toMatchObject({ input: 40, output: 12_985, reasoning: 2_000, cacheRead: 900_000, cacheWrite: 30_000 })
    expect(events[0]!.context).toBeUndefined()
    expect(events[1]).toMatchObject({ input: 6, output: 3_128, reasoning: 900, cacheRead: 181_611, cacheWrite: 4_000, context: 6 + 181_611 + 4_000 + 3_128, contextWindow: 1_000_000, compactAt: 250_000 })
  })

  test("a fresh process's turn that compacted 28 times and ran Sonnet agents equals Claude Code's own cost record, by model, reasoning included", () => {
    // `cost-state` of a real bench process (one turn, 28 auto-compactions, background Sonnet agents).
    const opus = { inputTokens: 264_571, outputTokens: 1_477_261, thinkingTokens: 132_646, cacheReadInputTokens: 56_566_197, cacheCreationInputTokens: 5_522_977, contextWindow: 1_000_000 }
    const sonnet = { inputTokens: 8_016, outputTokens: 101_812, thinkingTokens: 35_725, cacheReadInputTokens: 12_230_122, cacheCreationInputTokens: 564_766 }
    const events = runTurn({ spend: {} }, [
      { type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto" } },
      mainCall("msg_last", { input_tokens: 3, output_tokens: 2_000, cache_read_input_tokens: 150_000, cache_creation_input_tokens: 5_000 }),
      result({ input_tokens: 936, output_tokens: 918_409, cache_read_input_tokens: 49_429_226, cache_creation_input_tokens: 5_426_574, output_tokens_details: { thinking_tokens: 123_554 } }, { "claude-opus-5-5": opus, "claude-sonnet-5-5": sonnet }),
    ])
    expect(events.map((event) => event.model)).toEqual(["claude-sonnet-5-5", "claude-opus-5-5"])
    expect({ input: sum(events, "input"), output: sum(events, "output"), reasoning: sum(events, "reasoning"), cacheRead: sum(events, "cacheRead"), cacheWrite: sum(events, "cacheWrite") })
      .toEqual({ input: 272_587, output: 1_579_073, reasoning: 168_371, cacheRead: 68_796_319, cacheWrite: 6_087_743 })
    expect(events[0]).toMatchObject({ input: 8_016, output: 101_812, cacheRead: 12_230_122, cacheWrite: 564_766 })
  })

  test("a resumed process's first turn counts the calls the stream showed, main thread and sub-agents, never the session's earlier total", () => {
    const mark: ClaudeSpendMark = {}
    const main = { input_tokens: 2_745, output_tokens: 16_543, cache_read_input_tokens: 2_228_317, cache_creation_input_tokens: 110_428 }
    const agent = { input_tokens: 12, output_tokens: 3_466, cache_read_input_tokens: 400_000, cache_creation_input_tokens: 20_000 }
    const before = { "claude-opus-5-5": { inputTokens: 481_309, outputTokens: 3_141_144, cacheReadInputTokens: 751_689_027, cacheCreationInputTokens: 11_895_150 }, "claude-haiku-5-5": { inputTokens: 50_012, outputTokens: 103_466, cacheReadInputTokens: 9_400_000, cacheCreationInputTokens: 220_000 } }
    const events = runTurn(mark, [
      ...agentCall("toolu_fg"),
      agentMessage("toolu_fg", "msg_agent", agent, "claude-haiku-5-5"),
      mainCall("msg_main", main),
      result({ ...main, output_tokens_details: { thinking_tokens: 4_000 } }, before),
    ])
    expect(events.map((event) => [event.model, event.output])).toEqual([["claude-haiku-5-5", 3_466], ["claude-opus-5-5", 16_543]])
    expect(events[1]).toMatchObject({ input: 2_745, reasoning: 4_000, cacheRead: 2_228_317, cacheWrite: 110_428 })
    // From there the turn is the exact growth: 1,000 more main output and 500 more from an agent.
    const next = runTurn(mark, [result({ input_tokens: 1, output_tokens: 1_000 }, { ...before, "claude-opus-5-5": { ...before["claude-opus-5-5"], outputTokens: 3_142_144 }, "claude-haiku-5-5": { ...before["claude-haiku-5-5"], outputTokens: 103_966 } })])
    expect(next.map((event) => [event.model, event.output])).toEqual([["claude-haiku-5-5", 500], ["claude-opus-5-5", 1_000]])
  })

  test("a run no turn counts (background agents finishing between turns, a drained result) counts once, with the process's next turn", () => {
    const mark: ClaudeSpendMark = { spend: {} }
    const first = runTurn(mark, [result({ input_tokens: 5, output_tokens: 100 }, { "claude-opus-5-5": { inputTokens: 5, outputTokens: 100 } })])
    expect(sum(first, "output")).toBe(100)
    // Between turns, a background agent's run ended with a result of its own: the mark stays.
    markProcessSpend(mark, result({ input_tokens: 0, output_tokens: 0 }, { "claude-opus-5-5": { inputTokens: 5, outputTokens: 100 }, "claude-sonnet-5-5": { inputTokens: 7, outputTokens: 4_000 } }))
    const second = runTurn(mark, [result({ input_tokens: 2, output_tokens: 50 }, { "claude-opus-5-5": { inputTokens: 7, outputTokens: 150 }, "claude-sonnet-5-5": { inputTokens: 7, outputTokens: 4_000 } })])
    expect(second.map((event) => [event.model, event.output])).toEqual([["claude-sonnet-5-5", 4_000], ["claude-opus-5-5", 50]])
    // Every token of the process is counted exactly once.
    expect(sum(first, "output") + sum(second, "output")).toBe(4_150)
    const third = runTurn(mark, [result({ input_tokens: 0, output_tokens: 0 }, { "claude-opus-5-5": { inputTokens: 7, outputTokens: 150 }, "claude-sonnet-5-5": { inputTokens: 7, outputTokens: 4_000 } })])
    expect(third.map((event) => [event.model, event.output])).toEqual([["claude-opus-5-5", 0]])
  })

  test("a turn cut before its result counts its calls, and the process's next result does not count them again", () => {
    const mark: ClaudeSpendMark = { spend: {} }
    const cut = runTurn(mark, [mainCall("msg_1", { input_tokens: 3, output_tokens: 700, cache_read_input_tokens: 10_000, cache_creation_input_tokens: 0 })], { finish: "interrupted" })
    expect(cut).toEqual([expect.objectContaining({ model: "claude-opus-5-5", output: 700, partial: true })])
    // The drained result of the cut turn holds 900 output: the 200 the stream never showed count with the next turn.
    markProcessSpend(mark, result({ input_tokens: 3, output_tokens: 900 }, { "claude-opus-5-5": { inputTokens: 3, outputTokens: 900, cacheReadInputTokens: 10_000 } }))
    const next = runTurn(mark, [result({ input_tokens: 1, output_tokens: 60 }, { "claude-opus-5-5": { inputTokens: 4, outputTokens: 960, cacheReadInputTokens: 10_000 } })])
    expect(next).toEqual([expect.objectContaining({ model: "claude-opus-5-5", input: 1, output: 260, cacheRead: 0 })])
  })

  test("a model id with Claude Code's context suffix is the same model as the call that named it without", () => {
    const events = runTurn({ spend: {} }, [
      mainCall("msg_1", { input_tokens: 1, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, "claude-opus-4-7"),
      result({ input_tokens: 1, output_tokens: 10 }, { "claude-opus-4-7[1m]": { inputTokens: 1, outputTokens: 10, contextWindow: 1_000_000 } }),
    ], { model: "claude-opus-4-7" })
    expect(events).toEqual([expect.objectContaining({ model: "claude-opus-4-7[1m]", output: 10, contextWindow: 1_000_000 })])
  })

  test("a first turn cut before its result, whose model the result then names with the suffix, counts once", () => {
    const mark: ClaudeSpendMark = { spend: {} }
    const cut = runTurn(mark, [mainCall("msg_1", { input_tokens: 3, output_tokens: 700, cache_read_input_tokens: 10_000, cache_creation_input_tokens: 0 }, "claude-opus-4-7")], { finish: "interrupted", model: "claude-opus-4-7" })
    expect(cut).toEqual([expect.objectContaining({ output: 700, partial: true })])
    const next = runTurn(mark, [result({ input_tokens: 1, output_tokens: 60 }, { "claude-opus-4-7[1m]": { inputTokens: 4, outputTokens: 960, cacheReadInputTokens: 10_000 } })], { model: "claude-opus-4-7" })
    expect(next).toEqual([expect.objectContaining({ model: "claude-opus-4-7[1m]", input: 1, output: 260, cacheRead: 0 })])
  })

  test("a /compact that calls no model never takes the name of an older model the session used", () => {
    const ever = { "claude-opus-5-5": { inputTokens: 900, outputTokens: 90_000, cacheReadInputTokens: 9_000_000, contextWindow: 1_000_000 }, "claude-opus-5-6": { inputTokens: 5, outputTokens: 50, cacheReadInputTokens: 500, contextWindow: 1_000_000 } }
    const compact = result({ input_tokens: 0, output_tokens: 0 }, ever)
    const mark: ClaudeSpendMark = {}
    runTurn(mark, [mainCall("msg_now", { input_tokens: 5, output_tokens: 50, cache_read_input_tokens: 500 }, "claude-opus-5-6"), result({ input_tokens: 5, output_tokens: 50, cache_read_input_tokens: 500 }, ever)], { model: "opus" })
    expect(runTurn(mark, [compact], { model: "opus" })).toMatchObject([{ model: "claude-opus-5-6", input: 0, output: 0, contextWindow: 1_000_000 }])
    // The first turn of a resumed process: nothing says which version runs, so the alias stands.
    expect(runTurn({}, [compact], { model: "opus" }).map((event) => event.model)).toEqual(["opus"])
  })

  test("a synthetic message (an API error) leaves the context at the last real call's", () => {
    const events = runTurn({ spend: {} }, [
      mainCall("msg_1", { input_tokens: 2, output_tokens: 500, cache_read_input_tokens: 190_000, cache_creation_input_tokens: 10_000 }),
      { type: "assistant", parent_tool_use_id: null, message: { id: "synthetic_1", model: "<synthetic>", usage: { input_tokens: 0, output_tokens: 0 }, content: [{ type: "text", text: "API Error: Your computer went to sleep" }] } },
      result({ input_tokens: 2, output_tokens: 500 }, { "claude-opus-5-5": { inputTokens: 2, outputTokens: 500, cacheReadInputTokens: 190_000, cacheCreationInputTokens: 10_000 } }),
    ])
    expect(events.at(-1)!.context).toBe(200_502)
  })

  test("the running total keeps each model apart and a gap never goes below zero", () => {
    const now = processSpend(result({}, { a: { inputTokens: 5, outputTokens: 9, thinkingTokens: 4 }, b: { outputTokens: 1 } }))!
    expect(spendSince(now, { a: { input: 2, output: 10, reasoning: 1, cacheRead: 0, cacheWrite: 0 } })).toEqual({ a: { input: 3, output: 0, reasoning: 3, cacheRead: 0, cacheWrite: 0 }, b: { input: 0, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0 } })
  })
})
