import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import path from "node:path"
import { tmpdir } from "node:os"
import { createClient } from "@mendcode/client"
import { createFauxEngine } from "@mendcode/engine-faux"
import { AGENT_CAPPED_COMMANDS, AGENT_OPEN_COMMANDS, Command, MEMORY_CONTRIBUTIONS_PER_SESSION, agentCommandClass, createIdFactory, type MemoryEntry, type MemoryRecallResult, type SessionId } from "@mendcode/protocol"
import { startDaemon } from "../src/daemon"

const cleanup: Array<() => unknown> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
const ids = createIdFactory()
const REPO = "/repo"

async function boot() {
  const dir = mkdtempSync(path.join(tmpdir(), "mend-memory-package-"))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "mendd.sock"), engine: ({ clock }) => createFauxEngine({ clock, deltaMs: 1 }) })
  cleanup.push(() => daemon.stop())
  const client = createClient({ socketPath: daemon.socketPath, name: "memory-package" })
  await client.connect()
  cleanup.push(() => client.close())
  const session = async (directory = REPO) => ((await client.send({ type: "session.create", directory })) as { ok: true; result: { sessionId: SessionId } }).result.sessionId
  const seed = (text: string, patch: Partial<MemoryEntry> = {}) => {
    const memoryId = ids("memory")
    daemon.store.memories.add({ memoryId, scope: "project", directory: REPO, text, category: "commands", source: "user", status: "saved", ...patch })
    return memoryId
  }
  const recall = async (input: Parameters<typeof client.memoryRecall>[1], directory = REPO) => {
    const reply = await client.memoryRecall(directory, input)
    if (!reply.ok) throw new Error(reply.error.message)
    return reply.result as unknown as MemoryRecallResult
  }
  const proposal = (text: string, patch: Record<string, unknown> = {}) => ({ package: "example-package", text, evidence: "seen in two runs", confidence: 0.7, ...patch })
  return { daemon, client, session, seed, recall, proposal }
}

describe("memory.recall", () => {
  test("ranks by the task, says why each memory was picked, and leaves out other projects and unreviewed proposals", async () => {
    const h = await boot()
    const match = h.seed("Deploy to staging with pnpm run deploy")
    h.seed("Database migrations run with drizzle")
    h.seed("Deploy with yarn on the other project", { directory: "/other" })
    h.seed("Deploy with bun when someone proposes it", { status: "pending" })
    const answer = await h.recall({ task: "how do I deploy to staging" })
    expect(answer.memories[0]).toMatchObject({ memoryId: match, scope: "project", category: "commands" })
    expect(answer.memories[0]!.reason).toContain("matches the task")
    expect(answer.memories.every((entry) => entry.reason.length > 0)).toBe(true)
    const texts = answer.memories.map((entry) => entry.text).join("\n")
    expect(texts).not.toContain("other project")
    expect(texts).not.toContain("someone proposes")
  })

  test("stays inside the budget, counting the reasons, and says how many applicable memories were left out", async () => {
    const h = await boot()
    for (let index = 0; index < 20; index++) h.seed(`Convention ${index}: ${"keep handlers small and typed ".repeat(6)}`)
    const answer = await h.recall({ task: "keep handlers small and typed", budgetTokens: 120 })
    expect(answer.memories.length).toBeGreaterThan(0)
    expect(answer.tokens).toBeLessThanOrEqual(120)
    expect(answer.memories.length + answer.omitted).toBe(20)
    expect((await h.recall({ task: "keep handlers small and typed", budgetTokens: 8_000 })).memories.length).toBeGreaterThan(answer.memories.length)
  })

  test("redacts secrets and reads the user's profile as well as the project", async () => {
    const h = await boot()
    h.seed("The staging token is sk-abcdefghijklmnopqrstuvwxyz123456 for deploys")
    h.seed("Answer in short sentences", { scope: "user", directory: undefined, category: "constraints", profile: "personal" })
    const answer = await h.recall({ task: "staging token" })
    expect(JSON.stringify(answer)).not.toContain("sk-abcdefghijklmnopqrstuvwxyz123456")
    expect(answer.memories.some((entry) => entry.scope === "user")).toBe(true)
  })

  test("starts with the rules of the user's profile and leaves out the memories they stand for", async () => {
    const h = await boot()
    const spanish = h.seed("Responde siempre en español", { scope: "user", directory: undefined, category: "preferences" })
    h.seed("Deploy to staging with pnpm run deploy")
    h.daemon.store.memoryProfiles.write("personal", { rules: [{ text: "Answer in Spanish", sources: [spanish] }], at: Date.now() + 1_000 })
    const answer = await h.recall({ task: "deploy to staging" })
    expect(answer.memories.map((entry) => entry.text)).toEqual(["Answer in Spanish", "Deploy to staging with pnpm run deploy"])
    expect(answer.memories[0]).toMatchObject({ scope: "user", reason: "standing rule of the user's profile (1 memory)" })
    expect(answer.omitted).toBe(0)
    // A rule too long for the budget stands for none of them.
    h.daemon.store.memoryProfiles.write("personal", { rules: [{ text: `Answer in Spanish ${"always ".repeat(30)}`, sources: [spanish] }], at: Date.now() + 1_000 })
    const small = await h.recall({ task: "español", budgetTokens: 40 })
    expect(small.memories.map((entry) => entry.text)).toEqual(["Responde siempre en español"])
  })

  test("is refused input outside its schema and never writes", async () => {
    const h = await boot()
    h.seed("Deploy to staging with pnpm")
    const before = h.daemon.store.memories.list({ directory: REPO })
    expect((await h.client.memoryRecall(REPO, { budgetTokens: 0 })).ok).toBe(false)
    expect((await h.client.memoryRecall(REPO, { task: "x".repeat(2_001) })).ok).toBe(false)
    await h.recall({ task: "deploy" })
    expect(h.daemon.store.memories.list({ directory: REPO })).toEqual(before)
  })
})

describe("memory.contribute", () => {
  test("enters Pending with its provenance and never as a saved memory", async () => {
    const h = await boot()
    const sessionId = await h.session()
    const reply = await h.client.memoryContribute(sessionId, h.proposal("Run the linter before every commit", { category: "conventions" }))
    expect(reply).toMatchObject({ ok: true, result: { outcome: "pending", remaining: MEMORY_CONTRIBUTIONS_PER_SESSION - 1 } })
    const entry = h.daemon.store.memories.get((reply.ok ? reply.result?.memoryId : "") as MemoryEntry["memoryId"])!
    expect(entry).toMatchObject({ status: "pending", source: "agent", scope: "project", directory: REPO, category: "conventions", details: { originSource: "package", originPackage: "example-package", originSessionId: sessionId, evidence: "seen in two runs", confidence: 0.7 } })
    expect(h.daemon.store.memories.list({ directory: REPO, status: "saved" })).toEqual([])
    expect((await h.recall({ task: "linter" })).memories).toEqual([])
  })

  test("redacts secrets in the text and the evidence", async () => {
    const h = await boot()
    const sessionId = await h.session()
    const reply = await h.client.memoryContribute(sessionId, h.proposal("Deploys use sk-abcdefghijklmnopqrstuvwxyz123456 as the key", { evidence: "the log showed sk-abcdefghijklmnopqrstuvwxyz123456" }))
    expect(reply).toMatchObject({ ok: true, result: { outcome: "pending", redacted: 1 } })
    expect(JSON.stringify(h.daemon.store.memories.list({ directory: REPO }))).not.toContain("sk-abcdefghijklmnopqrstuvwxyz123456")
  })

  test("a repeat of a saved, pending or archived memory is a duplicate and adds nothing", async () => {
    const h = await boot()
    const sessionId = await h.session()
    const saved = h.seed("Always run the formatter before pushing")
    const archived = h.seed("Never edit generated files by hand", { status: "archived", reason: "replaced by a newer rule" })
    expect(await h.client.memoryContribute(sessionId, h.proposal("always run the formatter before pushing!"))).toMatchObject({ ok: true, result: { outcome: "duplicate", existing: { id: saved, status: "saved" } } })
    expect(await h.client.memoryContribute(sessionId, h.proposal("Never edit generated files by hand."))).toMatchObject({ ok: true, result: { outcome: "duplicate", existing: { id: archived, status: "archived" } } })
    const first = await h.client.memoryContribute(sessionId, h.proposal("Tests live next to the code they cover"))
    expect(first).toMatchObject({ ok: true, result: { outcome: "pending" } })
    expect(await h.client.memoryContribute(sessionId, h.proposal("Tests live next to the code they cover"))).toMatchObject({ ok: true, result: { outcome: "duplicate", existing: { status: "pending" } } })
    expect(h.daemon.store.memories.list({ directory: REPO }).filter((entry) => entry.status === "pending")).toHaveLength(1)
  })

  test("a session cannot flood the Pending list, and another session still can propose", async () => {
    const h = await boot()
    const sessionId = await h.session()
    const distinct = (index: number) => `qx${index}a qx${index}b qx${index}c is a distinct fact number ${index}z`
    for (let index = 0; index < MEMORY_CONTRIBUTIONS_PER_SESSION; index++) expect(await h.client.memoryContribute(sessionId, h.proposal(distinct(index)))).toMatchObject({ ok: true, result: { outcome: "pending" } })
    expect(await h.client.memoryContribute(sessionId, h.proposal(distinct(99)))).toMatchObject({ ok: true, result: { outcome: "refused", reason: "session-limit" } })
    expect(h.daemon.store.memories.list({ directory: REPO, status: "pending" })).toHaveLength(MEMORY_CONTRIBUTIONS_PER_SESSION)
    expect(await h.client.memoryContribute(await h.session(), h.proposal(distinct(99)))).toMatchObject({ ok: true, result: { outcome: "pending" } })
  })

  test("an unknown session is refused", async () => {
    const h = await boot()
    expect(await h.client.memoryContribute(ids("session"), h.proposal("A fact about nothing"))).toMatchObject({ ok: false })
  })

  test("Zod rejects bad input at the boundary", () => {
    const base = { id: ids("command"), clientId: ids("client"), type: "memory.contribute" as const, sessionId: ids("session") }
    const good = { package: "example-package", text: "A fact", evidence: "seen", confidence: 0.5 }
    expect(Command.safeParse({ ...base, input: good }).success).toBe(true)
    for (const bad of [{ ...good, confidence: 1.5 }, { ...good, confidence: -0.1 }, { ...good, evidence: "" }, { ...good, text: "  " }, { ...good, text: "x".repeat(2_001) }, { ...good, evidence: "x".repeat(501) }, { ...good, package: "bad name!" }, { ...good, package: undefined }, { ...good, status: "saved" }, { ...good, scope: "session" }]) {
      expect(Command.safeParse({ ...base, input: bad }).success).toBe(false)
    }
  })
})

describe("who may ask", () => {
  test("recall is open to a session's shell and contribute is capped; neither is the owner's alone, and the writes stay owner-only", () => {
    expect(agentCommandClass("memory.recall")).toBe("open")
    expect(agentCommandClass("memory.contribute")).toBe("capped")
    for (const type of ["memory.add", "memory.update", "memory.delete", "memory.control", "memory.policy"]) expect(agentCommandClass(type)).toBe("owner")
    expect(AGENT_OPEN_COMMANDS.filter((type) => (AGENT_CAPPED_COMMANDS as readonly string[]).includes(type))).toEqual([])
  })
})
