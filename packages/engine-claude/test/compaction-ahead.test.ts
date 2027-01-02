import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { claudeAheadPolicy, CLAUDE_COMPACT_RESERVE, DEFAULT_CLAUDE_AHEAD_START_PERCENT } from "@mendcode/protocol/wire"
import { aheadProcess, aheadPromptFile, CLAUDE_AHEAD_PLUGIN, ensureAheadPlugin } from "../src/compaction-ahead"
import { aheadHarness, disposeAheadHarnesses } from "./ahead-harness"
import { quantile, replayShapes } from "../../../benchmarks/claude-compaction-ahead"

const root = mkdtempSync(path.join(tmpdir(), "mendcode-claude-ahead-test-"))
afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  disposeAheadHarnesses()
})
const harness = aheadHarness

describe("compaction ahead hooks module", () => {
  test("below the start point nothing is forked and Claude Code compacts on its own", async () => {
    const h = await harness()
    await h.step(500)
    await h.step(799)
    expect(h.forks).toHaveLength(0)
    expect(await h.compact()).toEqual({ messages: [{ role: "user", text: "core summary", toolUses: [] }] })
    expect(h.core()).toBe(1)
  })

  test("past the start point one summary is forked; the compaction answers with it at once and keeps every later message with its handle", async () => {
    const h = await harness({ language: "Write the summary in the user's language. Reply in Spanish." })
    await h.step(500)
    await h.step(820)
    await h.step(900)
    expect(h.forks).toHaveLength(1)
    expect(h.forks[0]!.prompt).toContain("Create a new anchored summary")
    expect(h.forks[0]!.prompt).toContain("## Goal\nSummarize.")
    expect(h.forks[0]!.prompt).toContain("Reply in Spanish.")
    h.forks[0]!.reply.resolve({ isAnswered: true, text: "## Goal\n- ship it" })
    await Bun.sleep(0)
    // Covered: the request the fork repeated, up to its last user message (index 2); the tail starts with that request's answer.
    await h.step(950)
    const answered = await h.compact()
    expect(h.core()).toBe(0)
    const messages = answered.messages as Array<{ role: string; text: string; handle?: string }>
    expect(messages[0]!.role).toBe("user")
    expect(messages[0]!.text).toStartWith("Summary of the conversation so far (earlier messages were compacted):\n\n## Goal\n- ship it")
    expect(messages.slice(1).map((message) => message.handle)).toEqual(["h3", "h4", "h5", "h6", "h7"])
  })

  test("the summary ends at a row Claude Code holds: a refused newest row falls back to the one before, and the tail starts after it", async () => {
    const h = await harness({ refuseNewest: 1 })
    await h.step(500)
    await h.step(820)
    await Bun.sleep(0)
    expect(h.refused).toEqual(["row-2"])
    expect(h.forks.map((fork) => fork.upTo)).toEqual(["row-0"])
    h.forks[0]!.reply.resolve({ isAnswered: true, text: "## Goal\n- earlier" })
    await Bun.sleep(0)
    const answered = await h.compact()
    expect((answered.messages as Array<{ handle?: string }>).slice(1).map((message) => message.handle)).toEqual(["h1", "h2", "h3"])
    expect(h.core()).toBe(0)
  })

  test("tools that finish while the answer still streams: the summary ends at the last row sent, not at results no request holds", async () => {
    const h = await harness()
    await h.toolsStep(500, 5)
    await h.toolsStep(820, 5)
    await Bun.sleep(0)
    expect(h.refused).toEqual([])
    expect(h.forks.map((fork) => fork.upTo)).toEqual(["row-10"])
  })

  test("a compaction that lists a step's calls before its results still uses the summary, and keeps no result without its call", async () => {
    for (const refuseNewest of [0, 6]) {
      const h = await harness({ refuseNewest })
      await h.toolsStep(400, 5)
      await h.toolsStep(500, 5)
      await h.toolsStep(820, 5)
      await Bun.sleep(0)
      expect(h.forks).toHaveLength(1)
      h.forks[0]!.reply.resolve({ isAnswered: true, text: "## Goal\n- grouped" })
      await Bun.sleep(0)
      await h.toolsStep(900, 3)
      const messages = (await h.compact()).messages as typeof h.transcript
      expect(h.core()).toBe(0)
      expect(messages[0]!.text).toContain("- grouped")
      const calls = new Set(messages.flatMap((message) => message.toolUses.map((use) => use.tool_use_id)))
      const results = messages.flatMap((message) => (message.toolResults ?? []).map((result) => result.tool_use_id))
      expect(results.length).toBeGreaterThan(0)
      expect(results.filter((id) => !calls.has(id))).toEqual([])
      expect(calls.size).toBe(results.length)
    }
  })

  test("steps whose rows were all refused spend none of the three summaries a compaction may start", async () => {
    const input = { refuseNewest: 99 }
    const h = await harness(input)
    for (let index = 0; index < 4; index++) {
      await h.step(810 + index)
      await Bun.sleep(0)
    }
    expect(h.forks).toHaveLength(0)
    input.refuseNewest = 0
    await h.step(830)
    expect(h.forks).toHaveLength(1)
  })

  test("a summary still being written is awaited, not written again", async () => {
    const h = await harness()
    await h.step(810)
    const pending = h.compact()
    await Bun.sleep(0)
    expect(h.core()).toBe(0)
    h.forks[0]!.reply.resolve({ isAnswered: true, text: "## Goal\n- awaited" })
    expect(((await pending).messages as Array<{ text: string }>)[0]!.text).toContain("- awaited")
    expect(h.forks).toHaveLength(1)
    expect(h.core()).toBe(0)
  })

  test("a summary that outlasts the wait is raced by Claude Code's own: the first one done is used", async () => {
    const late = await harness()
    await late.step(810)
    const first = late.compact("auto", { own: new Promise<void>(() => {}) })
    late.waitedAlone()
    await Bun.sleep(0)
    expect(late.core()).toBe(1)
    late.forks[0]!.reply.resolve({ isAnswered: true, text: "## Goal\n- just in time" })
    expect(((await first).messages as Array<{ text: string }>)[0]!.text).toContain("- just in time")

    const never = await harness()
    await never.step(810)
    const second = never.compact()
    never.waitedAlone()
    expect(await second).toEqual({ messages: [{ role: "user", text: "core summary", toolUses: [] }] })
    expect(never.core()).toBe(1)
  })

  test("a ready summary outlives its process: the session's next one compacts with it, and it is used once", async () => {
    const before = await harness({ files: {} })
    await before.step(500)
    await before.step(810)
    before.forks[0]!.reply.resolve({ isAnswered: true, text: "## Goal\n- carried over" })
    await Bun.sleep(0)
    await before.endTurn()
    const shared = { files: before.files, transcript: before.transcript }
    const next = await harness(shared)
    await next.load()
    await next.step(900)
    expect(next.forks).toHaveLength(0)
    expect(((await next.compact()).messages as Array<{ text: string }>)[0]!.text).toContain("- carried over")
    expect(next.core()).toBe(0)
    const after = await harness(shared)
    await after.compact()
    expect(after.core()).toBe(1)
  })

  test("a kept summary the conversation left behind (an undo between turns) or a broken file is replaced by a new one", async () => {
    const before = await harness({ files: {} })
    await before.step(500)
    await before.step(810)
    before.forks[0]!.reply.resolve({ isAnswered: true, text: "## Goal\n- undone" })
    await Bun.sleep(0)
    before.transcript[2] = { role: "user", text: "edited", toolUses: [] }
    const undone = await harness({ files: before.files, transcript: before.transcript })
    await undone.step(820)
    expect(undone.forks).toHaveLength(1)
    const broken = await harness({ files: { "/ahead/ready.json": "{\"first\":" } })
    await broken.step(810)
    expect(broken.forks).toHaveLength(1)
  })

  test("a short reply that answers the conversation instead of summarizing it is not used", async () => {
    const h = await harness()
    await h.step(810)
    h.forks[0]!.reply.resolve({ isAnswered: true, text: "OK" })
    await Bun.sleep(0)
    await h.compact()
    expect(h.core()).toBe(1)
  })

  test("a conversation that no longer starts as the fork read it (an undo, an edit) is compacted by Claude Code", async () => {
    const h = await harness()
    await h.step(500)
    await h.step(810)
    h.forks[0]!.reply.resolve({ isAnswered: true, text: "## Goal\n- stale" })
    await Bun.sleep(0)
    h.transcript[2] = { role: "user", text: "edited", toolUses: [] }
    expect(await h.compact()).toEqual({ messages: [{ role: "user", text: "core summary", toolUses: [] }] })
    expect(h.core()).toBe(1)
  })

  test("any covered message that changed drops the summary: one in the middle, or a correction as long as the text it replaces", async () => {
    const long = `${"a".repeat(300)} use Redis`
    for (const [at, before, after] of [[1, undefined, undefined], [2, long, `${"a".repeat(300)} use MySQL`]] as const) {
      const h = await harness()
      await h.step(500)
      if (before) h.transcript[2] = { role: "user", text: before, toolUses: [] }
      await h.step(810)
      h.forks[0]!.reply.resolve({ isAnswered: true, text: "## Goal\n- stale" })
      await Bun.sleep(0)
      h.transcript[at] = { ...h.transcript[at]!, text: after ?? `${h.transcript[at]!.text}!` }
      await h.compact()
      expect(h.core()).toBe(1)
    }
  })

  test("a sub-agent's compaction, a precompute and a /compact with the user's own instructions stay Claude Code's", async () => {
    const h = await harness()
    await h.step(500)
    await h.step(810)
    await h.step(820, "agent-1")
    expect(h.forks).toHaveLength(1)
    h.forks[0]!.reply.resolve({ isAnswered: true, text: "## Goal\n- main" })
    await Bun.sleep(0)
    await h.compact("auto", { agentId: "agent-1" })
    await h.compact("manual", { instructions: "focus on the tests\n\nWrite the summary in the user's language. Reply in English." })
    expect(h.core()).toBe(2)
  })

  test("a /compact MendCode sends with only its language line uses the ready summary", async () => {
    const h = await harness()
    await h.step(500)
    await h.step(810)
    h.forks[0]!.reply.resolve({ isAnswered: true, text: "## Goal\n- manual" })
    await Bun.sleep(0)
    const answered = await h.compact("manual", { instructions: "Write the summary in the user's language. Reply in English." })
    expect((answered.messages as Array<{ text: string }>)[0]!.text).toContain("- manual")
    expect(h.core()).toBe(0)
  })

  test("a failed fork or a reply that prints tool calls leaves the compaction to Claude Code; at most three are started before it compacts", async () => {
    const h = await harness()
    await h.step(810)
    h.forks[0]!.reply.resolve({ isAnswered: false, reason: "api-error" })
    await Bun.sleep(0)
    await h.step(820)
    h.forks[1]!.reply.resolve({ isAnswered: true, text: "<tool_call>{}</tool_call>" })
    await Bun.sleep(0)
    await h.step(830)
    h.forks[2]!.reply.resolve({ isAnswered: false, reason: "aborted" })
    await Bun.sleep(0)
    await h.step(840)
    expect(h.forks).toHaveLength(3)
    await h.compact()
    expect(h.core()).toBe(1)
    // A new generation may start again.
    await h.step(850)
    expect(h.forks).toHaveLength(4)
  })

  test("a tail longer than half the compaction point is not kept: Claude Code compacts", async () => {
    const h = await harness({ point: 40 })
    await h.step(810)
    h.forks[0]!.reply.resolve({ isAnswered: true, text: "## Goal\n- long tail" })
    await Bun.sleep(0)
    for (let index = 0; index < 4; index++) await h.step(900)
    await h.compact()
    expect(h.core()).toBe(1)
  })

  test("a summary older than the turn limit is dropped, and a resume or clear forgets it", async () => {
    const h = await harness({ maxTurns: 1 })
    await h.step(810)
    h.forks[0]!.reply.resolve({ isAnswered: true, text: "## Goal\n- old" })
    await Bun.sleep(0)
    await h.endTurn()
    await h.endTurn()
    await h.compact()
    expect(h.core()).toBe(1)
    await h.step(810)
    expect(h.forks).toHaveLength(2)
    await h.load()
    await h.compact()
    expect(h.core()).toBe(2)
  })

  test("after an earlier summary the fork is asked to update it", async () => {
    const h = await harness()
    h.transcript.push({ role: "user", text: "Summary of the conversation so far (earlier messages were compacted):\n\n## Goal\n- before", toolUses: [] }, { role: "assistant", text: "ok", toolUses: [] })
    await h.step(810)
    expect(h.forks[0]!.prompt).toStartWith("Update the anchored summary")
  })
})

describe("compaction ahead on recorded sessions", () => {
  test("776 recorded Claude Code compactions: the turn's median wait drops from the whole summary to under 3 s", async () => {
    const result = await replayShapes()
    expect(result.before).toHaveLength(776)
    expect(quantile(result.before, 0.5)).toBeGreaterThan(30)
    expect(quantile(result.after, 0.5)).toBeLessThan(3)
    expect(result.after.filter((wait) => wait < 3).length / result.after.length).toBeGreaterThan(0.85)
  })
})

describe("compaction ahead process", () => {
  test("the policy starts at 80 % of Claude Code's point by default, follows ahead_start, and is off outside ahead or without a window", () => {
    const point = 272_000 - CLAUDE_COMPACT_RESERVE
    expect(claudeAheadPolicy(undefined, 272_000)).toEqual({ startAt: Math.floor(point * DEFAULT_CLAUDE_AHEAD_START_PERCENT / 100), point, maxTurns: 20 })
    expect(claudeAheadPolicy({ ahead_start: 90, ahead_max_turns: 5 }, 272_000)).toEqual({ startAt: Math.floor(point * 0.9), point, maxTurns: 5 })
    expect(claudeAheadPolicy({ mode: "classic" }, 272_000)).toBeUndefined()
    expect(claudeAheadPolicy({ auto: false }, 272_000)).toBeUndefined()
    expect(claudeAheadPolicy(undefined, undefined)).toBeUndefined()
  })

  test("the plugin folder is written once per module, whole, and an older build's folder goes", async () => {
    const dir = path.join(root, "plugin-dir")
    const stale = path.join(dir, "plugin-0000000000000000")
    await Bun.write(path.join(stale, "hooks", "register.js"), "old")
    const folder = await ensureAheadPlugin(dir)
    expect(await ensureAheadPlugin(dir)).toBe(folder)
    expect(readdirSync(dir)).toEqual([path.basename(folder)])
    expect(await Bun.file(path.join(folder, ".claude-plugin", "plugin.json")).json()).toMatchObject({ name: CLAUDE_AHEAD_PLUGIN })
    expect(await Bun.file(path.join(folder, "hooks", "hooks.json")).json()).toMatchObject({ modules: ["./register.js"] })
    expect(await Bun.file(path.join(folder, "hooks", "register.js")).text()).toContain("export function register(on)")
    const prompt = await aheadPromptFile(dir, "## Goal")
    expect(await aheadPromptFile(dir, "## Goal")).toBe(prompt)
    expect(await Bun.file(prompt).text()).toBe("## Goal")
    expect(aheadProcess({ plugin: folder, promptFile: prompt, policy: { startAt: 191_200, point: 239_000, maxTurns: 20 }, languageFile: "/tmp/l.txt", readyFile: "/tmp/r.json" })).toEqual({
      args: ["--plugin-dir", folder],
      env: { MENDCODE_AHEAD_AT: "191200", MENDCODE_AHEAD_POINT: "239000", MENDCODE_AHEAD_MAX_TURNS: "20", MENDCODE_AHEAD_PROMPT_FILE: prompt, MENDCODE_AHEAD_LANGUAGE_FILE: "/tmp/l.txt", MENDCODE_AHEAD_READY_FILE: "/tmp/r.json" },
    })
  })
})
