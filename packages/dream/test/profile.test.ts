import { describe, expect, test } from "bun:test"
import { createIdFactory, type MemoryEntry, type MemoryProfile } from "@mendcode/protocol"
import { dreamPrompt, parseProfile, PROFILE_LIMITS, PROFILE_REASON, profileDue, profileMemories, runDream } from "../src"

const ids = createIdFactory()
const AT = 1_000_000

const userRule = (text: string, patch: Partial<MemoryEntry> = {}): MemoryEntry => ({ memoryId: ids("memory"), scope: "user", text, category: "preferences", status: "saved", source: "agent", createdAt: 0, updatedAt: AT - 10, ...patch })
const rules = (count: number) => Array.from({ length: count }, (_, i) => userRule(`Standing rule number ${i} for every project`))

describe("memory profile: when it is rewritten", () => {
  test("a first profile needs enough saved user memories; project, pending and pinned ones do not count", () => {
    expect(profileDue(undefined, rules(PROFILE_LIMITS.minMemories - 1))).toBe(false)
    expect(profileDue(undefined, rules(PROFILE_LIMITS.minMemories))).toBe(true)
    const others = [userRule("a pending rule here", { status: "pending" }), userRule("a pinned rule here", { pinned: true }), userRule("a project fact here", { scope: "project", directory: "/repo" })]
    expect(profileMemories([...rules(2), ...others]).map((m) => m.text)).toEqual(["Standing rule number 0 for every project", "Standing rule number 1 for every project"])
  })

  test("an existing profile is rewritten only when a saved user memory was added or changed after it", () => {
    const memories = rules(8)
    const profile: MemoryProfile = { rules: [{ text: "Answer in Spanish", sources: [memories[0]!.memoryId] }], at: AT }
    expect(profileDue(profile, memories)).toBe(false)
    // The profile's own archives leave the saved set: that is not a change.
    expect(profileDue(profile, memories.map((m, i) => (i === 0 ? { ...m, status: "archived" as const, updatedAt: AT + 50 } : m)))).toBe(false)
    expect(profileDue(profile, [...memories, userRule("A new standing rule after the profile", { updatedAt: AT + 1 })])).toBe(true)
    expect(profileDue(profile, memories.map((m, i) => (i === 3 ? { ...m, text: "edited", updatedAt: AT + 1 } : m)))).toBe(true)
  })
})

describe("memory profile: what is kept", () => {
  test("rules need a source that was shown, repeats are dropped, and the count and character caps hold", () => {
    const memories = rules(30)
    const task = { memories }
    const raw = [
      { text: "Answer in Spanish", sources: [memories[0]!.memoryId, "mem_unknown"] },
      { text: "answer in spanish", sources: [memories[1]!.memoryId] },
      { text: "Invented rule with no real source", sources: ["mem_unknown"] },
      { text: "x", sources: [memories[2]!.memoryId] },
      { text: `Too long ${"word ".repeat(60)}`, sources: [memories[3]!.memoryId] },
      ...memories.slice(4).map((m, i) => ({ text: `Rule ${i} ${"long words ".repeat(7)}`, sources: [m.memoryId] })),
    ]
    const profile = parseProfile(raw, task, AT)!
    // An over-long rule is left out whole (never cut), and so are the memories only it would fold.
    expect(profile.rules.some((rule) => rule.text.startsWith("Too long") || rule.sources.includes(memories[3]!.memoryId))).toBe(false)
    expect(profile.rules.length).toBeGreaterThan(8)
    expect(profile.at).toBe(AT)
    expect(profile.rules[0]).toEqual({ text: "Answer in Spanish", sources: [memories[0]!.memoryId] })
    expect(profile.rules.some((rule) => rule.text === "answer in spanish" || rule.text.startsWith("Invented"))).toBe(false)
    expect(profile.rules.length).toBeLessThanOrEqual(PROFILE_LIMITS.rules)
    expect(profile.rules.every((rule) => rule.text.length <= PROFILE_LIMITS.ruleChars)).toBe(true)
    expect(profile.rules.reduce((total, rule) => total + rule.text.length + 1, 0)).toBeLessThanOrEqual(PROFILE_LIMITS.chars)
    expect(parseProfile("not a list", task, AT)).toBeUndefined()
    // A current rule no new rule covers (left out, or rewritten too long) stays: its memories are archived and it is all that is left of them.
    const before = { rules: [{ text: "Answer in Spanish", sources: ["mem_gone_one"] }, { text: "Never force-push main", sources: ["mem_gone_two", "mem_gone_three"] }], at: 1 }
    const after = parseProfile([{ text: "Answer in Spanish, informally", sources: ["mem_gone_one"] }, { text: `Never force-push ${"main ".repeat(80)}`, sources: ["mem_gone_two", "mem_gone_three"] }], { current: before, memories: [] }, AT)!
    expect(after.rules).toEqual([before.rules[1]!, { text: "Answer in Spanish, informally", sources: ["mem_gone_one"] }])
    expect(parseProfile([{ text: "Push to a branch first", sources: ["mem_gone_two"] }], { current: before, memories: [] }, AT)!.rules.map((rule) => rule.text)).toEqual(["Answer in Spanish", "Never force-push main", "Push to a branch first"])
    expect(parseProfile([{ text: "No sources at all here", sources: [] }], task, AT)).toBeUndefined()
  })

  test("a rule kept from the current profile may cite its archived sources", () => {
    const current: MemoryProfile = { rules: [{ text: "Answer in Spanish", sources: ["mem_folded_before"] }], at: AT - 100 }
    expect(parseProfile([{ text: "Answer in Spanish", sources: ["mem_folded_before"] }], { current, memories: [] }, AT)?.rules).toEqual(current.rules)
  })

  test("the prompt asks for the profile only when there is a task, with the current rules and the user memories", () => {
    const memories = rules(6)
    const without = dreamPrompt({ directory: "/repo", evidence: [], memories })
    expect(without).not.toContain("User profile")
    const current: MemoryProfile = { rules: [{ text: "Keep replies short", sources: ["mem_old"] }], at: AT }
    const prompt = dreamPrompt({ directory: "/repo", evidence: [], memories, profile: { current, memories } })
    expect(prompt).toContain("## User profile (rewrite it)")
    expect(prompt).toContain("- Keep replies short (ids: mem_old)")
    expect(prompt).toContain(`- ${memories[5]!.memoryId} [user/preferences] ${memories[5]!.text}`)
  })
})

describe("memory profile: inside the Dream run", () => {
  const base = (memories: MemoryEntry[]) => ({ directory: "/repo", sessions: () => [], memories: () => memories, propose: () => "pending" as const, signal: new AbortController().signal })

  test("one call writes the profile and proposes archiving each newly folded memory for review", async () => {
    const memories = rules(8)
    const waiting = userRule("archive waiting", { status: "pending", kind: "archive", targetId: memories[2]!.memoryId })
    const current: MemoryProfile = { rules: [{ text: "Old rule", sources: [memories[1]!.memoryId] }], at: AT - 100 }
    const saved: MemoryProfile[] = []
    const revisions: Array<{ kind: string; targetId: string; reason: string }> = []
    let calls = 0
    const result = await runDream({
      ...base([...memories, waiting]),
      complete: async (prompt) => {
        calls++
        expect(prompt).toContain("## User profile (rewrite it)")
        return JSON.stringify({ proposals: [], profile: [{ text: "Answer in Spanish", sources: [memories[0]!.memoryId, memories[1]!.memoryId, memories[2]!.memoryId] }, { text: "Run focused tests only", sources: [memories[3]!.memoryId] }] })
      },
      revise: (entry) => void revisions.push(entry),
      profile: { task: { current, memories }, at: AT, save: (profile) => void saved.push(profile) },
    })
    expect(calls).toBe(1)
    expect(result).toMatchObject({ status: "done", proposed: 2 })
    expect(saved).toEqual([{ rules: [{ text: "Answer in Spanish", sources: [memories[0]!.memoryId, memories[1]!.memoryId, memories[2]!.memoryId] }, { text: "Run focused tests only", sources: [memories[3]!.memoryId] }], at: AT }])
    // memories[1] was folded by the previous profile and memories[2] already has a revision waiting: neither is proposed again.
    expect(revisions).toEqual([memories[0]!, memories[3]!].map((m) => ({ kind: "archive", targetId: m.memoryId, text: m.text, reason: PROFILE_REASON })))
    expect(result.status === "done" && result.notes).toContain("profile: 2 rules, 2 memories folded")
  })

  test("without a due profile nothing changes: no conversation means no call", async () => {
    let calls = 0
    const result = await runDream({ ...base(rules(8)), complete: async () => { calls++; return "{}" } })
    expect(result).toMatchObject({ status: "skipped" })
    expect(calls).toBe(0)
  })

  test("an answer without a usable profile keeps the old one and archives nothing", async () => {
    const saved: MemoryProfile[] = []
    const revisions: unknown[] = []
    const memories = rules(8)
    const result = await runDream({ ...base(memories), complete: async () => JSON.stringify({ proposals: [] }), revise: (entry) => void revisions.push(entry), profile: { task: { memories }, at: AT, save: (profile) => void saved.push(profile) } })
    expect(result.status === "done" && result.notes).toContain("profile not rewritten")
    expect(saved).toEqual([])
    expect(revisions).toEqual([])
  })
})
