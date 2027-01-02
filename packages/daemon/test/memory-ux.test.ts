import { afterEach, expect, test } from "bun:test"
import { boot, callTool, openSession, say, stop, until, type NativeHarness } from "./native-harness"

const all: NativeHarness[] = []
afterEach(async () => { for (const h of all.splice(0).reverse()) await h.cleanup() })
const fact = { action: "upsert_fact", scope: "user", text: "The user's name is Nora.", category: "preferences" }
const saved = (h: NativeHarness) => h.store.memories.list({ directory: h.project }).filter((entry) => entry.status === "saved")
const requests = (h: NativeHarness) => h.events.filter((event) => event.type === "server.request")
const notices = (h: NativeHarness) => h.events.filter((event) => event.type === "item.completed" && event.meta?.memorySaved === true)

test("explicit Spanish consent saves once, normalized extractor duplicate writes nothing", async () => {
  let extracted = 0
  const h = await boot({ memoryTools: true, dreamEligible: () => true, steps: [callTool("memory_graph", fact), stop("done"), stop("more")], extractMemory: async () => { extracted++; return [{ scope: "user", text: "  THE USER'S name IS   Nora.  ", category: "preferences", quote: "me llamo" }] } })
  all.push(h)
  const id = await openSession(h, "ask")
  await h.client.send({ type: "settings.set", patch: { memoryGenerate: true, memoryReviewEveryTurns: 2 } })
  await say(h, id, "me llamo Nora recuerda eso")
  await say(h, id, "Also keep answers short")
  await until(() => extracted === 1 && h.store.extraction.list().length === 0)
  expect(requests(h)).toHaveLength(0)
  expect(saved(h)).toHaveLength(1)
  expect(notices(h)).toHaveLength(1)
  expect(notices(h)[0]).toMatchObject({ text: `Memory  saved · user · "The user's name is Nora."`, meta: { memoryChange: "saved", memoryScope: "user", memoryText: "The user's name is Nora." } })
  expect(h.store.memories.list().filter((memory) => memory.status === "pending")).toHaveLength(0)
})

for (const decision of ["save", "edit", "reject", "always"] as const) test(`model memory approval: ${decision}`, async () => {
  const h = await boot({ memoryTools: true, steps: [callTool("memory_graph", fact), stop("done"), callTool("memory_graph", { ...fact, text: "Use pnpm" }), stop("done")] })
  all.push(h)
  const id = await openSession(h, "ask")
  await h.client.send({ type: "user.submit", sessionId: id, text: "Hello", attachments: [] })
  await until(() => requests(h).length === 1)
  const request = requests(h)[0]!
  expect(request.title).toBe("Save to memory?")
  expect(request.detail).toBe("The user's name is Nora.\n[user] [preferences]")
  expect(request.detail).not.toContain("upsert_fact")
  const answer = decision === "reject" ? { kind: "deny" as const } : { kind: "approve" as const, scope: "once" as const, ...(decision === "edit" ? { memoryText: "My name is Alice" } : {}), ...(decision === "always" ? { memoryAlways: true } : {}) }
  expect((await h.client.send({ type: "request.resolve", sessionId: id, requestId: request.requestId, decision: answer })).ok).toBe(true)
  await until(() => h.store.turns.list(id).every((turn) => turn.status !== "running"))
  expect(saved(h)).toHaveLength(decision === "reject" ? 0 : 1)
  // The card said "user": a yes there is the user's word, and needs no other.
  if (decision !== "reject") expect(saved(h)[0]!.scope).toBe("user")
  expect(notices(h)).toHaveLength(decision === "reject" ? 0 : 1)
  if (decision === "edit") expect(saved(h)[0]?.text).toBe("My name is Alice")
  if (decision === "always") {
    expect(h.store.settings.get().memoryRequireApproval).toBe(false)
    await say(h, id, "Next")
    expect(requests(h)).toHaveLength(1)
    // Saved with no card, and nothing in the chat said it lasts: it stays in this chat instead of reaching every project.
    expect(saved(h)).toHaveLength(1)
    expect(h.store.memories.list({ directory: h.project, session: "all" }).find((entry) => entry.text === "Use pnpm")).toMatchObject({ scope: "session", status: "saved" })
  }
})

test("one fact consent does not authorize another fact in the turn", async () => {
  const h = await boot({ memoryTools: true, steps: [callTool("memory_graph", fact), callTool("memory_graph", { ...fact, text: "Use npm" }), stop("done")] })
  all.push(h)
  const id = await openSession(h, "ask")
  await h.client.send({ type: "user.submit", sessionId: id, text: "My name is Nora, remember that", attachments: [] })
  await until(() => requests(h).length === 1)
  expect(saved(h)).toHaveLength(1)
  expect(requests(h)[0]?.detail).toContain("Use npm")
  await h.client.send({ type: "request.resolve", sessionId: id, requestId: requests(h)[0]!.requestId, decision: { kind: "deny" } })
})

test("repeated write is a no-op with no saved notice; saved facts can be edited and deleted", async () => {
  const h = await boot({ memoryTools: true, steps: [callTool("memory_graph", fact), stop("done"), callTool("memory_graph", fact), stop("done")] })
  all.push(h)
  const id = await openSession(h, "ask")
  await say(h, id, "Remember my name is Nora")
  await say(h, id, "Remember my name is Nora")
  expect(saved(h)).toHaveLength(1)
  expect(notices(h)).toHaveLength(1)
  const memoryId = saved(h)[0]!.memoryId
  expect((await h.client.send({ type: "memory.update", memoryId, text: "My name is Alice" })).ok).toBe(true)
  expect(saved(h)[0]?.text).toBe("My name is Alice")
  expect((await h.client.send({ type: "memory.delete", memoryId })).ok).toBe(true)
  expect(saved(h)).toHaveLength(0)
})

test("extractor announces only committed saved facts, not pending or failed proposals", async () => {
  let count = 0
  const h = await boot({ dreamEligible: () => true, steps: [stop("a"), stop("b"), stop("c"), stop("d")], extractMemory: async () => [{ scope: "user", text: `Durable rule ${++count}`, category: "commands", quote: "durable rule" }] })
  all.push(h)
  const id = await openSession(h)
  await h.client.send({ type: "settings.set", patch: { memoryGenerate: true, memoryReviewEveryTurns: 2, memoryPolicies: { commands: "auto" } } })
  await say(h, id, "A durable rule")
  await say(h, id, "A second durable rule")
  await until(() => count === 1 && h.store.extraction.list().length === 0)
  expect(notices(h)).toHaveLength(0)
  await h.client.send({ type: "settings.set", patch: { memoryRequireApproval: false } })
  await say(h, id, "From now on, another durable rule")
  await say(h, id, "Yet another durable rule")
  await until(() => notices(h).length === 1)
  expect(notices(h)[0]).toMatchObject({ text: `Memory  saved · user · "Durable rule 2"`, meta: { memoryChange: "saved", memoryText: "Durable rule 2" } })
})

test("disabled memory refuses writes even in full mode", async () => {
  const h = await boot({ memoryTools: true, steps: [callTool("memory_graph", fact), stop("done")] })
  all.push(h)
  const id = await openSession(h)
  await h.client.send({ type: "settings.set", patch: { memoryEnabled: false } })
  await say(h, id, "me llamo Nora recuerda eso")
  expect(saved(h)).toHaveLength(0)
  expect(notices(h)).toHaveLength(0)
})

test("memory approval fields cannot resolve an unrelated request", async () => {
  const h = await boot({ steps: [callTool("write", { path: "x.ts", content: "export {}" }), stop("done")] })
  all.push(h)
  const id = await openSession(h, "ask")
  await h.client.send({ type: "user.submit", sessionId: id, text: "Write x.ts", attachments: [] })
  await until(() => requests(h).length === 1)
  expect(await h.client.send({ type: "request.resolve", sessionId: id, requestId: requests(h)[0]!.requestId, decision: { kind: "approve", scope: "once", memoryAlways: true } })).toMatchObject({ ok: false, error: { code: "forbidden" } })
  expect(h.store.settings.get().memoryRequireApproval).not.toBe(false)
  await h.client.send({ type: "request.resolve", sessionId: id, requestId: requests(h)[0]!.requestId, decision: { kind: "deny" } })
})
