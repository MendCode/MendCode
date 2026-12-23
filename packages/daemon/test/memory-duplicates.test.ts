import { describe, expect, test } from "bun:test"
import { createIdFactory, type MemoryEntry } from "@mendcode/protocol"
import { coveredBy, findDuplicate, normalizeMemoryText, similarFirst } from "../src/memory-duplicates"

const ids = createIdFactory()
const entry = (text: string, patch: Partial<MemoryEntry> = {}): MemoryEntry => ({ memoryId: ids("memory"), scope: "project", directory: "/repo", text, category: "commands", status: "saved", source: "agent", createdAt: 1, updatedAt: 1, ...patch })

describe("duplicate proposals", () => {
  test("case, spacing, punctuation and accents do not make a different text", () => {
    expect(normalizeMemoryText("  Use PNPM — never npm!  ")).toBe(normalizeMemoryText("use pnpm, never   NPM"))
    expect(normalizeMemoryText("Usa café")).toBe(normalizeMemoryText("usa cafe."))
  })
  test("a repeat is found in any status including archived, and across user and project scope", () => {
    const archived = entry("Run bun test before pushing", { status: "archived" })
    const user = entry("Prefers terse answers", { scope: "user" })
    expect(findDuplicate([archived, user], "run bun TEST before pushing.")).toBe(archived)
    expect(findDuplicate([archived, user], "Prefers   terse answers")).toBe(user)
    expect(findDuplicate([archived, user], "Something else entirely")).toBeUndefined()
  })
  test("revisions and assistant drafts are not memories to repeat", () => {
    expect(findDuplicate([entry("Use bun", { kind: "update", status: "pending" }), entry("Use bun here", { details: { action: { kind: "edit-memory" } as never } })], "Use bun")).toBeUndefined()
  })
})

describe("a memory that stands for another", () => {
  test("the same rule in other words is covered", () => {
    expect(coveredBy("Prefiere que le respondan en español", "Responder siempre en español, también los textos para personas")).toBe(true)
    expect(coveredBy("Run the linter before a commit", "Before each commit, run the linter and the type check")).toBe(true)
  })
  test("another subject, a number that would be lost or the opposite rule are not", () => {
    expect(coveredBy("Run the linter before a commit", "Deploys go to the staging host")).toBe(false)
    expect(coveredBy("Wait 30 minutes before the backup", "Wait some minutes before the backup")).toBe(false)
    expect(coveredBy("Never push to main without review", "Push to main without review")).toBe(false)
    expect(coveredBy("Push to main without review", "Never push to main without review")).toBe(false)
  })
})

describe("Dream's review order", () => {
  test("saved memories that say nearly the same thing come first and together, the biggest group first; others keep their order", () => {
    const newest = entry("Use pnpm for every install in this repository")
    const lint = entry("Run the linter before each commit to the repository")
    const deploy = entry("Deploys go to the staging host called blue first")
    const lintAgain = entry("Before each commit, run the linter on the repository")
    const proposal = entry("Run the linter before each commit, always", { status: "pending" })
    const deployAgain = entry("Deploys go first to the staging host called blue")
    const lintThird = entry("Always run the linter before a commit to this repository")
    expect(similarFirst([newest, lint, deploy, proposal, lintAgain, deployAgain, lintThird]).map((memory) => memory.text)).toEqual([
      lint.text, lintAgain.text, lintThird.text, deploy.text, deployAgain.text, newest.text, proposal.text,
    ])
  })

  test("with no repeats the order is unchanged", () => {
    const memories = [entry("Use pnpm for installs"), entry("Deploys go to the staging host"), entry("Answer in Spanish")]
    expect(similarFirst(memories)).toEqual(memories)
  })
})
