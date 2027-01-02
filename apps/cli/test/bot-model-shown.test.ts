import { expect, test } from "bun:test"
import type { BotListReport } from "@mendcode/protocol"
import { catalogHarness } from "./catalog-harness"
import { boot, openSession, put } from "../../../packages/daemon/test/native-harness"
import path from "node:path"

const report: BotListReport = { bots: [{ name: "reviewer", description: "Review", identity: { origin: "mendcode" }, file: "/srv/app/reviewer.md", state: "idle", model: "model-a", projects: [{ directory: "/srv/app", state: "idle", sessions: [
  { sessionId: "ses_aaaaaaaa", title: "Same", status: "idle", updatedAt: 100000, configuredModel: { model: "model-a" }, usedModel: { provider: "example", model: "model-a", different: false } },
  { sessionId: "ses_bbbbbbbb", title: "Different", status: "idle", updatedAt: 100000, configuredModel: { model: "model-a" }, usedModel: { provider: "example", model: "model-b", different: true } },
] }] }], external: [], problems: [] }

test("bot show prints and returns each last model", async () => {
  const h = catalogHarness({ send: () => ({ ok: true, result: report }) })
  expect(await h.run(["bot", "show", "reviewer"])).toBe(0)
  expect(h.out.join("")).toContain("Same · last used example/model-a")
  expect(h.out.join("")).toContain("Different · ran on example/model-b instead of model-a")
  expect(h.sent).toContainEqual({ type: "bot.list", showModelFor: "reviewer" })
  const json = catalogHarness({ send: () => ({ ok: true, result: report }) })
  expect(await json.run(["bot", "show", "reviewer", "--json"])).toBe(0)
  expect(JSON.parse(json.out[0]!).data.projects[0].sessions[0].usedModel.model).toBe("model-a")
})

test("bot show reports a failed model lookup from the daemon", async () => {
  const h = await boot({})
  try {
    put(path.join(h.dir, "agents", "reviewer.md"), "---\ndescription: Review\nmode: primary\nbot:\n  shape: circle\n  color: success\n---\nReview.")
    const sessionId = await openSession(h)
    await h.client.send({ type: "session.agent.set", sessionId, agent: "reviewer" })
    h.store.usageCalls.lastModel = () => { throw new Error("storage unavailable") }
    const cli = catalogHarness({ send: (command) => h.client.send(command) })
    expect(await cli.run(["bot", "show", "reviewer"])).toBe(1)
    expect(cli.sent).toContainEqual({ type: "bot.list", showModelFor: "reviewer" })
    expect(cli.err.join("")).toContain("storage unavailable")
  } finally { await h.cleanup() }
})

test("bot show propagates permission errors", async () => {
  const denied = catalogHarness({ send: (command) => command.type === "bot.list" && command.showModelFor ? { ok: false, error: { code: "forbidden", message: "denied" } } : { ok: true, result: report } })
  expect(await denied.run(["bot", "show", "reviewer"])).toBe(1)
  expect(denied.err.join("")).toContain("denied")
})

test("session inspect prints matching and different models and includes JSON", async () => {
  for (const different of [false, true]) {
    const session = { sessionId: "ses_aaaaaaaa", title: "Review", status: "idle", queued: 0, directory: "/srv/app", updatedAt: 100000, configuredModel: { model: "model-a", variant: "high" }, usedModel: { provider: "example", model: different ? "model-b" : "model-a", different } }
    const h = catalogHarness({ send: () => ({ ok: true, result: { session } }) })
    expect(await h.run(["session", "inspect", session.sessionId])).toBe(0)
    expect(h.out.join("")).toContain(different ? "Model: model-a (high) · ran on example/model-b instead" : "Model: model-a (high) · last used example/model-a")
    const json = catalogHarness({ send: () => ({ ok: true, result: { session } }) })
    expect(await json.run(["session", "inspect", session.sessionId, "--json"])).toBe(0)
    expect(JSON.parse(json.out[0]!).data.session.usedModel).toEqual(session.usedModel)
  }
})

test("legacy presentation leaves the model suffix out", async () => {
  const old = { ...report, bots: report.bots.map((bot) => ({ ...bot, projects: bot.projects.map((project) => ({ ...project, sessions: project.sessions.map(({ configuredModel: _configured, usedModel: _used, ...session }) => session) })) })) }
  const bot = catalogHarness({ send: (command) => command.type === "bot.list" && command.showModelFor ? { ok: false, error: { code: "invalid_command", message: "unknown field showModelFor" } } : { ok: true, result: old } })
  expect(await bot.run(["bot", "show", "reviewer"])).toBe(0)
  expect(bot.sent).toContainEqual({ type: "bot.list", showModelFor: "reviewer" })
  expect(bot.out.join("")).toContain("Same")
  expect(bot.out.join("")).not.toContain("last used")
  const session = catalogHarness({ send: () => ({ ok: true, result: { session: { sessionId: "ses_aaaaaaaa", title: "", status: "idle", queued: 0, directory: "/srv/app", updatedAt: 1 } } }) })
  expect(await session.run(["session", "inspect", "ses_aaaaaaaa"])).toBe(0)
  expect(session.out.join("")).toContain("Model: runtime default\n")
})

test("external show keeps refreshed app chats while adding model details", async () => {
  const remote = { origin: "example", id: "remote", name: "Remote", state: "idle" as const, projects: report.bots[0]!.projects }
  const h = catalogHarness({ send: (command) => ({ ok: true, result: { bots: [], problems: [], external: [{ ...remote, ...(command.type === "bot.list" && command.fresh ? { recent: [{ id: "remote-chat", title: "Fresh" }] } : {}) }] } }) })
  expect(await h.run(["bot", "show", "Remote"])).toBe(0)
  expect(h.out.join("")).toContain("remote-chat  Fresh")
  expect(h.out.join("")).toContain("ran on example/model-b instead of model-a")
  expect(h.sent).toContainEqual({ type: "bot.list", fresh: true, bot: "remote" })
  expect(h.sent).toContainEqual({ type: "bot.list", showModelFor: "remote" })
})

test("show revalidates a changed selection and list does not request diagnostics", async () => {
  const gone = catalogHarness({ send: (command) => ({ ok: true, result: command.type === "bot.list" && command.showModelFor ? { bots: [], external: [], problems: [] } : report }) })
  expect(await gone.run(["bot", "show", "reviewer"])).toBe(1)
  expect(gone.err.join("")).toContain("No bot named reviewer")
  const list = catalogHarness({ send: () => ({ ok: true, result: report }) })
  expect(await list.run(["bot", "list"])).toBe(0)
  expect(list.sent).toEqual([{ type: "bot.list", fresh: true }])
  const ambiguous = { bots: [], problems: [], external: [{ origin: "example", id: "one", name: "Shared One", state: "idle" as const }, { origin: "example", id: "two", name: "Shared Two", state: "idle" as const }] }
  const changed = catalogHarness({ send: (command) => ({ ok: true, result: command.type === "bot.list" && command.showModelFor ? ambiguous : { bots: [], problems: [], external: [ambiguous.external[0]] } }) })
  expect(await changed.run(["bot", "show", "Shared"])).toBe(1)
  expect(changed.err.join("")).toContain("names 2 bots")
})
