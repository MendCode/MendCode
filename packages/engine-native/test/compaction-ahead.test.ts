import { describe, expect, test } from "bun:test"
import type { EngineEvent } from "@mendcode/kernel"
import { aheadPolicy, compactionMode, type AheadDiscardReason } from "@mendcode/protocol/wire"
import type { CompactionConfig } from "@mendcode/protocol"
import { createNativeEngine, memoryHistory, type ModelEvent, type ModelMessage, type ModelProvider, type ModelRequest } from "../src"
import { createAheadCompactions, prefixFingerprint } from "../src/compaction-ahead"
import { echoTool, ids, stop, turn } from "./harness"

/**
 * Compaction ahead (docs/compaction.md, "Compaction ahead"): from the start point the summary is written in the background on the
 * session's last request, and the compaction at the point installs it with no model call. Every way it is dropped falls back to the
 * compaction of before (`classic`).
 */
const SUMMARY = "## Goal\nShip the pagination fix."
const usage = (input: number, output = 10): ModelEvent => ({ type: "usage", usage: { input, output, reasoning: 0, cacheRead: 0, cacheWrite: 0 } })
const isSummary = (request: ModelRequest) => {
  const last = request.messages.at(-1) as { role: string; content?: string } | undefined
  return last?.role === "user" && typeof last.content === "string" && last.content.includes("Summarize")
}
type Gate = { promise: Promise<void>; open(): void }
const gate = (): Gate => {
  let open!: () => void
  const promise = new Promise<void>((resolve) => { open = resolve })
  return { promise, open }
}

/** Main calls answer from `main` in order; summary requests (any of them, at any time) wait for `summaryGate` and answer `summary`. */
function routedProvider(main: ModelEvent[][], options: { summary?: () => ModelEvent[]; summaryGate?: () => Promise<void>; summaryDelayMs?: number } = {}) {
  const requests: ModelRequest[] = []
  const summaries: ModelRequest[] = []
  const provider: ModelProvider = {
    id: "scripted",
    model: "script-1",
    async *stream(request) {
      if (isSummary(request)) {
        summaries.push({ ...request, messages: structuredClone(request.messages) })
        await options.summaryGate?.()
        if (options.summaryDelayMs) await new Promise((resolve) => setTimeout(resolve, options.summaryDelayMs))
        yield usage(50, 20)
        yield* options.summary?.() ?? stop(SUMMARY)
        return
      }
      requests.push({ ...request, messages: structuredClone(request.messages) })
      const step = main.shift()
      if (!step) throw new Error("script exhausted")
      yield* step
    },
  }
  return { provider, requests, summaries }
}

type Options = Partial<Parameters<typeof createNativeEngine>[0]>
function fixture(main: ModelEvent[][], config: CompactionConfig = {}, options: Options & { routed?: ReturnType<typeof routedProvider> } = {}) {
  const { routed: given, ...rest } = options
  const routed = given ?? routedProvider(main)
  const history = options.history ?? memoryHistory()
  const changes: Array<{ state: string; reason?: AheadDiscardReason }> = []
  const waiters: Array<{ state: string; resolve(): void }> = []
  const engine = createNativeEngine({
    provider: routed.provider, tools: [echoTool], history, cwdFor: () => "/repo", system: () => "sys", compactionPrompt: "Summarize",
    compactAtTokens: 1_000, compaction: () => config,
    compactionAhead: (_sessionId, state, reason) => {
      changes.push({ state, ...(reason ? { reason } : {}) })
      for (const waiter of waiters.splice(0)) if (waiter.state === state) waiter.resolve(); else waiters.push(waiter)
    },
    ...rest,
  })
  const sessionId = ids("session")
  const say = async (text: string) => {
    const run = turn({ text, sessionId, mode: () => "full" })
    const outcome = await engine.runTurn(run.input)
    return { outcome, events: run.events }
  }
  /** What the actor does after a turn: compacts inside it when the engine asks. */
  const afterTurn = async () => engine.needsCompaction(sessionId) ? compact() : undefined
  const compact = async (extra: { instructions?: string; idle?: true; signal?: AbortSignal } = {}) => {
    const events: EngineEvent[] = []
    const started = performance.now()
    const outcome = await engine.compact({ sessionId, turnId: ids("turn"), signal: extra.signal ?? new AbortController().signal, newItemId: () => ids("item"), emit: (event) => void events.push(event), ...(extra.instructions ? { instructions: extra.instructions } : {}), ...(extra.idle ? { idle: true as const } : {}) })
    return { outcome, events, waitedMs: performance.now() - started, cards: events.flatMap((event) => event.type === "item.started" && event.kind === "compaction" ? [event.meta ?? {}] : []) }
  }
  const reached = (state: "writing" | "ready" | "none") => changes.some((change) => change.state === state) ? Promise.resolve() : new Promise<void>((resolve) => waiters.push({ state, resolve }))
  const stored = async () => (await history.load(sessionId)) ?? []
  return { ...routed, engine, history, sessionId, say, compact, afterTurn, changes, reached, stored }
}
const summaryMessage = (messages: readonly ModelMessage[]) => (messages[0] as { content: string }).content

describe("the policy", () => {
  test("defaults: ahead, starting at 90 % of the point and swapping at the point, applied when idle, dropped after 20 turns", () => {
    expect(compactionMode(undefined)).toBe("ahead")
    expect(aheadPolicy({}, 475_000)).toEqual({ startAt: 427_500, swapAt: 475_000, applyIdle: true, maxTurns: 20 })
  })

  test("classic, off, `auto: false` and the provider's own checkpoint have no summary ahead", () => {
    expect(aheadPolicy({ mode: "classic" }, 1000)).toBeUndefined()
    expect(aheadPolicy({ mode: "off" }, 1000)).toBeUndefined()
    expect(compactionMode({ auto: false, mode: "ahead" })).toBe("off")
    expect(aheadPolicy({ auto: false }, 1000)).toBeUndefined()
    expect(aheadPolicy({ strategy: "native" }, 1000)).toBeUndefined()
    expect(aheadPolicy({ strategy: "auto" }, 1000)).toBeUndefined()
    expect(aheadPolicy({ strategy: "portable" }, 1000)).toBeDefined()
  })

  test("the start always comes before the swap, whatever the settings say", () => {
    expect(aheadPolicy({ ahead_start: 95, ahead_swap: 80 }, 1000)).toMatchObject({ startAt: 790, swapAt: 800 })
    expect(aheadPolicy({ ahead_start: 10, ahead_swap: 200, ahead_max_turns: 0, ahead_idle: false }, 1000)).toEqual({ startAt: 500, swapAt: 1000, applyIdle: false, maxTurns: 1 })
  })
})

describe("writing ahead", () => {
  test("below the start point nothing is written", async () => {
    const { say, summaries, changes } = fixture([[usage(800), ...stop("one")]])
    await say("hello")
    await Bun.sleep(5)
    expect(summaries).toHaveLength(0)
    expect(changes).toEqual([])
  })

  test("past the start point the summary repeats the last request (the cached prefix) and shows nothing in the turn", async () => {
    const { say, summaries, requests, reached, engine, sessionId } = fixture([[usage(500), ...stop("one")], [usage(920), ...stop("two")]])
    await say("hello")
    const { events } = await say("again")
    await reached("ready")
    expect(summaries).toHaveLength(1)
    const sent = requests[1]!
    expect(summaries[0]!.system).toBe(sent.system)
    expect(summaries[0]!.tools).toEqual(sent.tools)
    expect(summaries[0]!.messages.slice(0, sent.messages.length)).toEqual(sent.messages)
    expect(summaries[0]!.messages).toHaveLength(sent.messages.length + 1)
    expect(events.some((event) => event.type === "item.started" && event.kind === "compaction")).toBe(false)
    // Not the session's context: the point is still judged on the main call's count.
    expect(engine.needsCompaction(sessionId)).toBe(false)
  })

  test("its usage is reported with the session's next compaction or turn, once", async () => {
    const { say, reached, compact } = fixture([[usage(920), ...stop("one")], [usage(930), ...stop("two")]])
    await say("hello")
    await reached("ready")
    const next = await say("again")
    expect(next.events.filter((event) => event.type === "usage" && event.output === 20)).toHaveLength(1)
    const { events } = await compact()
    expect(events.filter((event) => event.type === "usage" && event.output === 20)).toHaveLength(0)
  })
})

describe("the swap at the point", () => {
  test("a native child session prepares its own summary and installs it without a second call", async () => {
    const tasks = { isChild: () => true, run: async () => { throw new Error("unexpected nested task") }, status: async () => "" }
    const f = fixture([[usage(920), ...stop("first")], [usage(1010), ...stop("second")]], {}, { tasks })
    await f.say("inspect the sidebar")
    await f.reached("ready")
    await f.say("keep the icons")
    expect((await f.afterTurn())?.cards).toEqual([expect.objectContaining({ ahead: true })])
    expect(f.summaries).toHaveLength(1)
    expect(JSON.stringify(await f.stored())).toContain("keep the icons")
    const off = fixture([[usage(1010), ...stop("ok")]], { mode: "off" }, { tasks })
    await off.say("no automatic compaction")
    expect(await off.afterTurn()).toBeUndefined()
    expect(off.changes).toEqual([])
  })

  test("installs the ready summary with no model call; everything after the snapshot stays verbatim", async () => {
    const { say, reached, afterTurn, summaries, requests, stored } = fixture([[usage(920), ...stop("first answer")], [usage(1_010), ...stop("second answer")]])
    await say("first question")
    await reached("ready")
    await say("second question")
    const calls = summaries.length + requests.length
    const result = await afterTurn()
    expect(result?.outcome).toMatchObject({ status: "ok", compacted: true })
    expect(summaries.length + requests.length).toBe(calls)
    expect(result?.cards).toEqual([expect.objectContaining({ ahead: true, cachedPrefix: true })])
    const history = await stored()
    expect(summaryMessage(history)).toContain(SUMMARY)
    const texts = history.slice(1).map((message) => (message as { content: string }).content)
    expect(texts).toContain("second question")
    expect(texts).toContain("second answer")
    expect(texts.some((text) => text.startsWith("first question"))).toBe(true)
  })

  test("a summary still being written is awaited, not written again", async () => {
    const opened = gate()
    const provider = routedProvider([[usage(920), ...stop("one")], [usage(1_010), ...stop("two")]], { summaryGate: () => opened.promise })
    const { say, reached, afterTurn, summaries, stored } = fixture([], {}, { routed: provider })
    await say("hello")
    await reached("writing")
    await say("again")
    const pending = afterTurn()
    await Bun.sleep(5)
    opened.open()
    expect((await pending)?.outcome).toMatchObject({ compacted: true })
    expect(summaries).toHaveLength(1)
    expect(summaryMessage(await stored())).toContain(SUMMARY)
  })

  test("from `ahead_swap` a ready summary is installed before the point", async () => {
    const { say, reached, engine, sessionId } = fixture([[usage(850), ...stop("one")], [usage(960), ...stop("two")]], { ahead_start: 80, ahead_swap: 95 })
    await say("hello")
    await reached("ready")
    await say("again")
    expect(engine.needsCompaction(sessionId)).toBe(true)
  })
})

describe("dropped: the compaction at the point writes its own", () => {
  async function dropped(config: CompactionConfig, change: (f: ReturnType<typeof fixture>) => Promise<void> | void, main: ModelEvent[][] = [[usage(920), ...stop("one")], [usage(1_010), ...stop("two")]], options: Options = {}) {
    const f = fixture(main, config, options)
    await f.say("hello")
    await f.reached("ready")
    await change(f)
    const before = f.summaries.length
    const result = await f.compact()
    return { ...f, result, wroteAgain: f.summaries.length > before }
  }

  test("prefix_changed: an earlier message was edited (undo, edit, snip)", async () => {
    const { result, wroteAgain, changes } = await dropped({}, async ({ history, sessionId }) => {
      const messages = (await history.load(sessionId))!
      await history.replace(sessionId, [{ role: "user", content: "hello, edited" }, ...messages.slice(1)])
    })
    expect(result.outcome).toMatchObject({ compacted: true })
    expect(wroteAgain).toBe(true)
    expect(changes.at(-1)).toEqual({ state: "none", reason: "prefix_changed" })
  })

  test("model_changed: the session's model is another one now", async () => {
    let model = "script-1"
    const { wroteAgain, changes } = await dropped({}, () => { model = "script-2" }, undefined, { modelFor: () => ({ model }) })
    expect(wroteAgain).toBe(true)
    expect(changes).toContainEqual({ state: "none", reason: "model_changed" })
  })

  test("prompt_changed: the compaction prompt (COMPACTION.md) changed", async () => {
    let prompt = "Summarize"
    const { wroteAgain, changes } = await dropped({}, () => { prompt = "Summarize briefly" }, undefined, { compactionPrompt: () => prompt })
    expect(wroteAgain).toBe(true)
    expect(changes).toContainEqual({ state: "none", reason: "prompt_changed" })
  })

  test("too_many_turns: more turns ended than `ahead_max_turns`", async () => {
    const f = fixture([[usage(920), ...stop("one")], [usage(930), ...stop("two")], [usage(940), ...stop("three")]], { ahead_max_turns: 1 })
    await f.say("hello")
    await f.reached("ready")
    f.engine.needsCompaction(f.sessionId)
    await f.say("again")
    f.engine.needsCompaction(f.sessionId)
    expect(f.changes.at(-1)).toEqual({ state: "none", reason: "too_many_turns" })
  })

  test("mode_changed: the mode is classic now", async () => {
    const config: CompactionConfig = {}
    const { wroteAgain, changes } = await dropped(config, () => { config.mode = "classic" })
    expect(wroteAgain).toBe(true)
    expect(changes).toContainEqual({ state: "none", reason: "mode_changed" })
  })

  test("compacted: a `/compact` with instructions wrote its own summary first", async () => {
    const f = fixture([[usage(920), ...stop("one")]])
    await f.say("hello")
    await f.reached("ready")
    expect((await f.compact({ instructions: "Keep the test names." })).outcome).toMatchObject({ compacted: true })
    expect(f.changes.at(-1)).toEqual({ state: "none", reason: "compacted" })
    expect(f.summaries).toHaveLength(2)
  })

  test("failed: a reply that is no summary is never installed", async () => {
    const provider = routedProvider([[usage(920), ...stop("one")]], { summary: () => [{ type: "tool_call", call: { callId: "c", name: "echo", args: { text: "x" } } }, { type: "finish", reason: "tool_calls" }] })
    const f = fixture([], {}, { routed: provider })
    await f.say("hello")
    await f.reached("none")
    expect(f.changes.at(-1)).toEqual({ state: "none", reason: "failed" })
  })

  test("a compaction role with a model or an effort of its own: nothing is written ahead, and that summariser writes at the point", async () => {
    for (const own of [{ model: "script-small" }, { model: "script-1", effort: "low" as const }]) {
      const f = fixture([[usage(950), ...stop("one")], [usage(1_010), ...stop("two")]], {}, { modelFor: (_sessionId, role) => role === "compaction" ? own : { model: "script-1" } })
      await f.say("hello")
      await f.say("again")
      expect(f.changes).toEqual([])
      expect((await f.afterTurn())?.outcome).toMatchObject({ compacted: true })
      expect(f.summaries).toEqual([expect.objectContaining(own)])
    }
  })

  test("model_changed: the compaction role got a model of its own since", async () => {
    let own = false
    const { wroteAgain, changes } = await dropped({}, () => { own = true }, undefined, { modelFor: (_sessionId, role) => ({ model: own && role === "compaction" ? "script-small" : "script-1" }) })
    expect(wroteAgain).toBe(true)
    expect(changes).toContainEqual({ state: "none", reason: "model_changed" })
  })

  test("classic: nothing is written ahead, the summary is written at the point", async () => {
    const f = fixture([[usage(950), ...stop("one")], [usage(1_010), ...stop("two")]], { mode: "classic" })
    await f.say("hello")
    await f.say("again")
    await Bun.sleep(5)
    expect(f.summaries).toHaveLength(0)
    expect((await f.afterTurn())?.outcome).toMatchObject({ compacted: true })
    expect(f.summaries).toHaveLength(1)
  })
})

describe("idle, cancellation and restarts", () => {
  test("a compaction while idle installs a ready summary with no model call", async () => {
    const f = fixture([[usage(920), ...stop("one")]])
    await f.say("hello")
    await f.reached("ready")
    const calls = f.summaries.length
    const { outcome, cards } = await f.compact({ idle: true })
    expect(outcome).toMatchObject({ compacted: true })
    expect(f.summaries).toHaveLength(calls)
    expect(cards).toEqual([expect.objectContaining({ ahead: true })])
  })

  test("off: a compaction while idle that was asked for before writes and replaces nothing", async () => {
    const config: CompactionConfig = {}
    const f = fixture([[usage(920), ...stop("one")]], config)
    await f.say("hello")
    await f.reached("ready")
    const before = await f.stored()
    config.mode = "off"
    expect((await f.compact({ idle: true })).outcome).toEqual({ status: "ok" })
    expect(f.summaries).toHaveLength(1)
    expect(await f.stored()).toEqual(before)
    expect(f.changes.at(-1)).toEqual({ state: "none", reason: "mode_changed" })
  })

  test("a compaction cancelled while it waits installs nothing; the summary is still used by the next one", async () => {
    const opened = gate()
    const provider = routedProvider([[usage(920), ...stop("one")]], { summaryGate: () => opened.promise })
    const f = fixture([], {}, { routed: provider })
    await f.say("hello")
    await f.reached("writing")
    const before = await f.stored()
    const cancel = new AbortController()
    const waiting = f.compact({ signal: cancel.signal })
    await Bun.sleep(5)
    cancel.abort()
    expect((await waiting).outcome).toMatchObject({ status: "ok" })
    expect(await f.stored()).toEqual(before)
    opened.open()
    await f.reached("ready")
    expect((await f.compact()).cards).toEqual([expect.objectContaining({ ahead: true })])
    expect(f.summaries).toHaveLength(1)
  })

  test("a daemon restart while a summary is written: the new process writes its own, the old summary is never installed", async () => {
    const opened = gate()
    const provider = routedProvider([[usage(920), ...stop("one")]], { summaryGate: () => opened.promise })
    const first = fixture([], {}, { routed: provider })
    await first.say("hello")
    await first.reached("writing")
    const before = await first.stored()
    const restarted = fixture([], {}, { history: first.history, routed: routedProvider([]) })
    const events: EngineEvent[] = []
    const outcome = await restarted.engine.compact({ sessionId: first.sessionId, turnId: ids("turn"), signal: new AbortController().signal, newItemId: () => ids("item"), emit: (event) => void events.push(event) })
    expect(outcome).toMatchObject({ compacted: true })
    expect(restarted.summaries).toHaveLength(1)
    expect(events.some((event) => event.type === "item.started" && event.meta?.ahead === true)).toBe(false)
    const packed = await first.stored()
    expect(packed).not.toEqual(before)
    opened.open()
    await first.reached("ready")
    // The first process's summary finished, but only its own compaction could install it: the history is the restarted one's.
    expect(await first.stored()).toEqual(packed)
  })
})

describe("the prefix check", () => {
  test("ignores the reasoning a new turn drops, and nothing else", async () => {
    const with_: ModelMessage[] = [{ role: "user", content: "a" }, { role: "assistant", content: "b", toolCalls: [], reasoning: { provider: "p", model: "m", blocks: [] } as never }]
    const without: ModelMessage[] = [{ role: "user", content: "a" }, { role: "assistant", content: "b", toolCalls: [] }]
    expect(await prefixFingerprint(with_)).toBe(await prefixFingerprint(without))
    expect(await prefixFingerprint([{ role: "user", content: "a!" }, without[1]!])).not.toBe(await prefixFingerprint(without))
  })

  test("one generation starts a bounded number of summaries", () => {
    const compactions = createAheadCompactions({ now: () => 0 })
    const sessionId = ids("session")
    const write = async () => "failed" as const
    let started = 0
    for (let i = 0; i < 6; i++) if (compactions.start(sessionId, { generation: 1, model: "m", prompt: "p" }, write)) { started++; compactions.discard(sessionId, "failed") }
    expect(started).toBe(3)
    expect(compactions.start(sessionId, { generation: 2, model: "m", prompt: "p" }, write)).toBe(true)
  })
})

describe("end to end with a slow summarizer", () => {
  test("the wait at the point is the summary's time in classic and almost none ahead", async () => {
    const run = async (config: CompactionConfig) => {
      const provider = routedProvider([[usage(920), ...stop("one")], [usage(1_010), ...stop("two")]], { summaryDelayMs: 300 })
      const f = fixture([], config, { routed: provider })
      await f.say("hello")
      if (config.mode !== "classic") await f.reached("ready")
      await f.say("again")
      const result = await f.afterTurn()
      expect(result?.outcome).toMatchObject({ compacted: true })
      return result!.waitedMs
    }
    const classic = await run({ mode: "classic" })
    const ahead = await run({})
    expect(classic).toBeGreaterThanOrEqual(290)
    expect(ahead).toBeLessThan(50)
  })
})
