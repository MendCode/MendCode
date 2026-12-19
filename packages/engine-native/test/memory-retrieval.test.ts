import { describe, expect, test } from "bun:test"
import { createIdFactory, type MemoryEntry, type MemoryLink } from "@mendcode/protocol"
import { createMemorySelector, createRememberTool, memoryBlock, PROFILE_BLOCK_CHARS, PROFILED_BLOCK_CHARS, selectMemories } from "../src"

const ids = createIdFactory()
const DAY = 86_400_000
const NOW = 1_000 * DAY

const saved = (text: string, patch: Partial<MemoryEntry> = {}): MemoryEntry => ({
  memoryId: ids("memory"),
  scope: "project",
  directory: "/repo",
  text,
  category: "commands",
  status: "saved",
  source: "user",
  createdAt: 0,
  updatedAt: NOW,
  ...patch,
})
const hit = (memory: MemoryEntry, rank = -1) => ({ memory, rank })
const texts = (entries: MemoryEntry[]) => entries.map((e) => e.text)
const line = (e: MemoryEntry) => `- [${e.scope}/${e.category}] ${e.text}`.length + 1

describe("relevance retrieval", () => {
  test("a memory the prompt matches beats a newer one it does not, when the budget fits only one", () => {
    const matching = saved("Deploy with fly deploy --remote-only", { updatedAt: NOW - 200 * DAY })
    const recent = saved("Unrelated note about the lunch menu today")
    const chosen = selectMemories({ entries: [recent, matching], hits: [hit(matching)], links: [], now: NOW, maxChars: line(matching) + 5 })
    expect(texts(chosen)).toEqual([matching.text])
  })

  test("the budget bounds the selection and unmatched memories cannot crowd out matches", () => {
    const matches = Array.from({ length: 10 }, (_, i) => saved(`match number ${i} about deploys and releases`))
    const filler = Array.from({ length: 50 }, (_, i) => saved(`ambient filler memory number ${i} with some words`, { category: "other" }))
    const chosen = selectMemories({ entries: [...filler, ...matches], hits: matches.map((m) => hit(m)), links: [], now: NOW, maxChars: 600 })
    expect(chosen.reduce((total, e) => total + line(e), 0)).toBeLessThanOrEqual(600)
    expect(chosen.slice(0, 5).every((e) => e.text.startsWith("match number"))).toBe(true)
    expect(chosen.length).toBeLessThan(filler.length + matches.length)
  })

  test("with no match at all, nothing unrelated is injected; with no prompt to match, only a bounded ambient share is", () => {
    const many = Array.from({ length: 100 }, (_, i) => saved(`standing memory number ${i} with some words in it`))
    expect(selectMemories({ entries: many, hits: [], links: [], now: NOW, maxChars: 6_000 })).toEqual([])
    const chosen = selectMemories({ entries: many, hits: [], links: [], now: NOW, maxChars: 6_000, ambient: true })
    expect(chosen.length).toBeGreaterThan(0)
    expect(chosen.reduce((total, e) => total + line(e), 0)).toBeLessThanOrEqual(1_500)
  })

  test("memories about Russian, locomotives and Vorlen stay out of an Autopilot prompt and come in for one that touches them", () => {
    const off = [
      saved("Responde en ruso cuando el usuario escribe en ruso", { scope: "user", category: "preferences" }),
      saved("Las locomotoras ACP usan el bus de freno del tren", { scope: "user", category: "preferences" }),
      saved("Vorlen se despliega con el script del VPS", { scope: "user", category: "commands" }),
    ]
    const autopilot = saved("Autopilot runs workflows from the .mend folder")
    const port = (hits: (prompt: string) => MemoryEntry[]) => ({ visible: () => [...off, autopilot], related: (input: { prompt: string }) => hits(input.prompt).map((m) => hit(m)), links: () => [] })
    const match = (prompt: string) => [...off, autopilot].filter((m) => prompt.toLowerCase().split(/\W+/).some((w) => w.length > 3 && m.text.toLowerCase().includes(w)))
    const selector = createMemorySelector(port(match), { now: () => NOW })
    expect(texts(selector.select({ directory: "/repo", sessionId: ids("session"), prompt: "autopilot workflows" }).memories)).toEqual([autopilot.text])
    expect(texts(selector.select({ directory: "/repo", sessionId: ids("session"), prompt: "deploy vorlen and the locomotoras ruso" }).memories).sort()).toEqual(off.map((m) => m.text).sort())
  })

  test("a user constraint comes in whatever the prompt says, within a fixed share; a Russian preference does not", () => {
    const rule = saved("Never add an AI signature to commits", { scope: "user", category: "constraints" })
    const russian = saved("Reply in Russian to Russian speakers", { scope: "user", category: "preferences" })
    const autopilot = saved("Autopilot runs workflows from the .mend folder")
    const chosen = selectMemories({ entries: [russian, rule, autopilot], hits: [hit(autopilot)], links: [], now: NOW })
    expect(texts(chosen)).toEqual(expect.arrayContaining([rule.text, autopilot.text]))
    expect(texts(chosen)).not.toContain(russian.text)
    const many = Array.from({ length: 40 }, (_, i) => saved(`Global constraint number ${i} that never changes for anyone`, { scope: "user", category: "constraints" }))
    expect(selectMemories({ entries: many, hits: [], links: [], now: NOW }).reduce((total, e) => total + line(e), 0)).toBeLessThanOrEqual(1_200)
  })

  test("a memory stays in the session for a few turns after the prompt stops matching it, then expires", () => {
    const a = saved("Alpha rule about deploys")
    const b = saved("Beta rule about tests")
    const port = { visible: () => [a, b], related: (input: { prompt: string }) => (input.prompt.includes("deploys") ? [hit(a)] : input.prompt.includes("tests") ? [hit(b)] : []), links: () => [] }
    const selector = createMemorySelector(port, { now: () => NOW })
    const sessionId = ids("session")
    expect(texts(selector.select({ directory: "/repo", sessionId, prompt: "deploys" }).memories)).toEqual([a.text])
    for (let turn = 0; turn < 3; turn++) expect(texts(selector.select({ directory: "/repo", sessionId, prompt: "tests" }).memories)).toContain(a.text)
    expect(texts(selector.select({ directory: "/repo", sessionId, prompt: "tests" }).memories)).toEqual([b.text])
  })

  test("the requests of one turn, and looking at the prompt, age nothing", () => {
    const a = saved("Alpha rule about deploys")
    const b = saved("Beta rule about tests")
    const port = { visible: () => [a, b], related: (input: { prompt: string }) => (input.prompt.includes("deploys") ? [hit(a)] : input.prompt.includes("tests") ? [hit(b)] : []), links: () => [] }
    const selector = createMemorySelector(port, { now: () => NOW })
    const sessionId = ids("session")
    const at = (turn: string, prompt = "tests") => texts(selector.select({ directory: "/repo", sessionId, prompt, turn }).memories)
    expect(at("turn_1", "deploys")).toEqual([a.text])
    for (let request = 0; request < 12; request++) expect(at("turn_2")).toContain(a.text)
    for (let look = 0; look < 12; look++) expect(at("", "something else")).toContain(a.text)
    expect(at("turn_3")).toContain(a.text)
    expect(at("turn_4")).toContain(a.text)
    expect(at("turn_5")).toEqual([b.text])
  })

  test("pinned memories are always in, first, even when irrelevant, old and the budget is tiny", () => {
    const pinned = saved("Never commit secrets to the repository", { pinned: true, updatedAt: NOW - 900 * DAY })
    const matching = saved("Deploy with fly deploy")
    // Pinned entries count against the budget but are never cut by it: with a budget smaller than the pin, only the pin is in.
    expect(selectMemories({ entries: [matching, pinned], hits: [hit(matching)], links: [], now: NOW, maxChars: 30 })).toEqual([pinned])
    const roomy = selectMemories({ entries: [matching, pinned], hits: [hit(matching)], links: [], now: NOW, maxChars: 200 })
    expect(roomy[0]).toBe(pinned)
    expect(roomy).toContain(matching)
  })

  test("a memory linked to a match rises, and one that a saved memory supersedes sinks", () => {
    const matching = saved("Package manager is pnpm")
    const related = saved("Lockfile is pnpm-lock.yaml", { updatedAt: NOW - 100 * DAY })
    const loner = saved("The office plant needs water on Fridays", { updatedAt: NOW - 100 * DAY })
    const stale = saved("Package manager is npm", { updatedAt: NOW - 100 * DAY })
    const link = (from: MemoryEntry, to: MemoryEntry, kind: MemoryLink["kind"]): MemoryLink => ({ from: from.memoryId, to: to.memoryId, kind, createdAt: 0 })
    const chosen = selectMemories({
      entries: [loner, stale, related, matching],
      hits: [hit(matching)],
      links: [link(matching, related, "related"), link(matching, stale, "supersedes")],
      now: NOW,
      maxChars: line(matching) + line(related) + 5,
    })
    expect(texts(chosen)).toEqual([matching.text, related.text])
  })

  test("the selector keeps a session's earlier selection unless clearly outranked, and a fresh session ranks from scratch", () => {
    const a = saved("Alpha rule about deploys")
    const b = saved("Beta rule about tests", { updatedAt: NOW - 10 * DAY })
    const port = {
      visible: () => [a, b],
      related: (input: { prompt: string }) => (input.prompt.includes("tests") ? [hit(b)] : input.prompt.includes("deploys") ? [hit(a)] : []),
      links: () => [],
    }
    const selector = createMemorySelector(port, { now: () => NOW, maxChars: line(a) + 4 })
    const sessionId = ids("session")
    expect(texts(selector.select({ directory: "/repo", sessionId, prompt: "how do deploys work" }).memories)).toEqual([a.text])
    // A match for the other memory wins only when it is clearly better than what the session already saw.
    expect(texts(selector.select({ directory: "/repo", sessionId, prompt: "deploys and tests" }).memories)[0]).toBe(b.text)
    expect(texts(selector.select({ directory: "/repo", sessionId: ids("session"), prompt: "how do deploys work" }).memories)).toEqual([a.text])
  })

  test("the block says how many saved memories it left out, and is empty with nothing saved", () => {
    const many = Array.from({ length: 30 }, (_, i) => saved(`memory number ${i} `.repeat(6), { scope: "user" }))
    const selector = createMemorySelector({ visible: () => many, related: () => many.map((m) => hit(m)), links: () => [] }, { now: () => NOW, maxChars: 200 })
    expect(selector.block({ directory: "/repo", prompt: "anything" })).toMatch(/\(\d+ more saved memories not shown; search them with memory_graph\)/)
    expect(createMemorySelector({ visible: () => [], related: () => [], links: () => [] }).block({ directory: "/repo", prompt: "x" })).toBe("")
  })
})

describe("remember tool outcomes", () => {
  test("tells the agent what became of its proposal", async () => {
    const run = async (result: string | { outcome: "pending" | "saved" | "dropped"; memoryId?: string }) => {
      const tool = createRememberTool(() => result)
      return (await tool.execute({ text: "Deploy with fly deploy", scope: "project" }, { cwd: "/repo", signal: new AbortController().signal })).output
    }
    expect(await run({ outcome: "saved", memoryId: "mem_1" })).toContain("Saved")
    expect(await run({ outcome: "dropped" })).toContain("Not kept")
    expect(await run({ outcome: "pending", memoryId: "mem_2" })).toContain("/memory")
    expect(await run("mem_3")).toContain("/memory")
  })
})

test("memory use and per-scope caps apply per call, including pinned entries and wrapper token estimates", () => {
  const entries = ["one", "two", "three", "four"].map((text) => ({ memoryId: ids("memory"), scope: "project" as const, directory: "/repo", text: text.repeat(100), category: "commands", status: "saved" as const, source: "user" as const, pinned: true, createdAt: NOW, updatedAt: NOW }))
  const settings = { memoryEnabled: true, memoryUse: false, memoryMaxEntries: 2, memoryProjectMaxEntries: 1, memoryMaxPromptTokens: 200 }
  const selector = createMemorySelector({ visible: () => entries, related: () => [], links: () => [] }, { settings: () => settings })
  expect(selector.block({ directory: "/repo", prompt: "one" })).toBe("")
  settings.memoryUse = true
  expect(selector.select({ directory: "/repo", prompt: "one" }).memories).toHaveLength(1)
  expect(selector.block({ directory: "/repo", prompt: "one" }).length).toBeLessThanOrEqual(800)
  settings.memoryMaxPromptTokens = 1
  expect(selector.block({ directory: "/repo", prompt: "one" })).toBe("")
  settings.memoryEnabled = false
  expect(selector.select({ directory: "/repo", prompt: "one" }).memories).toEqual([])
})

test("daemon prompt retrieval requires explicit use opt-in even when saved facts exist", () => {
  const selector = createMemorySelector({ visible: () => [saved("manual fact")], related: () => [], links: () => [] }, { settings: () => ({}) })
  expect(selector.block({ directory: "/repo", prompt: "manual" })).toBe("")
})

describe("the user profile in the memory block", () => {
  const rule = (text: string) => saved(text, { scope: "user", category: "preferences" })
  const spanish = rule("Responde siempre en español")
  const spanishAgain = rule("Responder siempre en español")
  const pinned = saved("Pinned rule that always enters", { scope: "user", category: "preferences", pinned: true })
  const deploy = saved("Deploy with fly deploy --remote-only")
  const profile = { rules: [{ text: "Answer in Spanish", sources: [spanish.memoryId, spanishAgain.memoryId, pinned.memoryId] }, { text: "Run focused tests only", sources: ["mem_archived_source"] }], at: NOW }
  const entries = [spanish, spanishAgain, pinned, deploy]
  const port = (withProfile: boolean) => ({
    visible: () => entries,
    related: (input: { prompt: string }) => entries.filter((m) => input.prompt.split(" ").some((w) => m.text.toLowerCase().includes(w))).map((m) => hit(m)),
    links: () => [],
    ...(withProfile ? { profile: () => profile } : {}),
  })

  test("the profile comes first, then the relevant memories; memories it folds are not injected twice (pinned ones still are)", () => {
    const block = createMemorySelector(port(true), { now: () => NOW }).block({ directory: "/repo", sessionId: ids("session"), prompt: "español deploy" })
    const lines = block.split("\n").filter((line) => line.startsWith("- "))
    expect(lines.slice(0, 2)).toEqual(["- [user/profile] Answer in Spanish", "- [user/profile] Run focused tests only"])
    expect(lines.slice(2)).toEqual([`- [user/preferences] ${pinned.text}`, `- [project/commands] ${deploy.text}`])
    expect(block).not.toContain("Responde")
  })

  test("without a profile the block is what it was", () => {
    const block = createMemorySelector(port(false), { now: () => NOW }).block({ directory: "/repo", sessionId: ids("session"), prompt: "español deploy" })
    expect(block).toContain(spanish.text)
    expect(block).not.toContain("[user/profile]")
  })

  test("a budget too small for the whole profile keeps the rules that fit, and the memories of the others on their own", () => {
    const long = rule("Write every commit message with its scope")
    const wide = { rules: [{ text: "Answer in Spanish", sources: [spanish.memoryId] }, { text: "word ".repeat(200), sources: [long.memoryId] }], at: NOW }
    const entries = [spanish, long]
    const selector = createMemorySelector({ ...port(true), visible: () => entries, related: () => entries.map((m) => hit(m)), profile: () => wide }, { now: () => NOW, settings: () => ({ memoryUse: true, memoryMaxPromptTokens: 200 }) })
    const block = selector.block({ directory: "/repo", prompt: "commit" })
    expect(block).toContain("- [user/profile] Answer in Spanish")
    expect(block).toContain(long.text)
    expect(block).not.toContain(spanish.text)
    expect(block.length).toBeLessThanOrEqual(800)
  })

  test("without a prompt a global constraint is chosen once", () => {
    const constraint = saved("Never commit secrets", { scope: "user", category: "constraints" })
    const chosen = selectMemories({ entries: [constraint, deploy], hits: [], links: [], now: NOW, ambient: true })
    expect(chosen.filter((memory) => memory === constraint)).toHaveLength(1)
    expect(chosen).toContain(deploy)
  })

  test("the profile has its own cap of whole rules and its size comes out of the memories' budget", () => {
    const long = { rules: Array.from({ length: 30 }, (_, i) => ({ text: `Standing rule ${i} ${"word ".repeat(15)}`, sources: [`mem_${i}`] })), at: NOW }
    const shown = memoryBlock([], 6_000, { ordered: true, profile: long }).split("\n").filter((line) => line.startsWith("- [user/profile]"))
    expect(shown.length).toBeLessThan(30)
    expect(shown.reduce((total, line) => total + line.length + 1, 0)).toBeLessThanOrEqual(PROFILE_BLOCK_CHARS)
    const filler = Array.from({ length: 150 }, (_, i) => saved(`deploy note number ${i} with a few more words`))
    const port = { visible: () => filler, related: () => filler.map((m) => hit(m)), links: () => [] }
    const head = 300
    // Without a profile the memories fill the usual budget; with one the whole block keeps to the smaller profiled cap.
    const settings = () => ({ memoryUse: true, memoryMaxEntries: 200, memoryProjectMaxEntries: 200 })
    expect(createMemorySelector(port, { now: () => NOW, settings }).block({ directory: "/repo", prompt: "deploy" }).length).toBeGreaterThan(PROFILED_BLOCK_CHARS + head)
    const block = createMemorySelector({ ...port, profile: () => long }, { now: () => NOW, settings }).block({ directory: "/repo", prompt: "deploy" })
    expect(block.length).toBeLessThanOrEqual(PROFILED_BLOCK_CHARS + head)
    expect(block).toContain("deploy note number 0")
  })
})
