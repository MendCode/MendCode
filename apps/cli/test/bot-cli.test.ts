import { describe, expect, test } from "bun:test"
import type { BotListReport } from "@mendcode/protocol"
import { helpText, parseAutomation } from "../src/automation"
import { completionScript } from "../src/support-output"
import { catalogHarness } from "./catalog-harness"

const NOW = 100_000
const report: BotListReport = {
  bots: [{
    name: "reviewer", description: "Reviews diffs", identity: { origin: "mendcode" }, model: "chatgpt:gpt-6-luna", permission: "smart", file: "/data/agents/reviewer.md", state: "waiting",
    projects: [
      { directory: "/work/a", state: "waiting", sessions: [
        { sessionId: "ses_aaaaaaaa", title: "Old chat", status: "idle", updatedAt: NOW - 7_200_000 },
        { sessionId: "ses_bbbbbbbb", title: "Needs approval", status: "waiting_for_approval", updatedAt: NOW - 30_000 },
      ] },
      { directory: "/work/b", state: "working", sessions: [{ sessionId: "ses_cccccccc", title: "Fixing tests", status: "running", updatedAt: NOW - 5_000 }] },
    ],
    schedules: [{ loopId: "loop_1", name: "morning check", trigger: "daily 09:00", directory: "/work/a", state: "active", runs: 4, nextWakeAt: NOW + 3_600_000 }],
  }],
  external: [{ origin: "hermes", id: "default", name: "hermes-default", state: "idle", model: "kimi-k3", projects: [] }],
  problems: [{ file: "connector:hermes", message: "Hermes did not answer" }],
}

describe("bot CLI", () => {
  test("parses list (also bare and plural) and show, and refuses anything else before asking the daemon", () => {
    expect(parseAutomation(["bot", "list", "--json"])).toMatchObject({ ok: true, command: { kind: "agent.bots", json: true } })
    expect(parseAutomation(["bots"])).toMatchObject({ ok: true, command: { kind: "agent.bots" } })
    expect(parseAutomation(["bot", "show", "reviewer", "--dir", "/tmp/d"])).toMatchObject({ ok: true, command: { kind: "agent.bots", name: "reviewer", dir: "/tmp/d" } })
    for (const args of [["bot", "show"], ["bot", "show", "a", "b"], ["bot", "list", "extra"], ["bot", "delete", "x"], ["bot", "list", "--model", "a/b"], ["bot", "show", "a\u0007"], ["bot", "show", "x".repeat(101)]]) expect(parseAutomation(args).ok).toBe(false)
    expect(parseAutomation(["bot", "show", "Adrián"])).toMatchObject({ ok: true, command: { name: "Adrián" } })
    expect(parseAutomation(["bot", "--help"])).toMatchObject({ command: { kind: "help", topic: "bot" } })
    expect(helpText("bot")).toContain("show NAME")
    expect(completionScript("bash")).toContain("bot) words='list show send read'")
  })

  test("list prints each bot's state, chats, running and waiting counts, schedules and the connector problems", async () => {
    const h = catalogHarness({ send: () => ({ ok: true, result: report }) })
    expect(await h.run(["bot", "list"])).toBe(0)
    expect(h.sent).toEqual([{ type: "bot.list", fresh: true }])
    const text = h.out.join("")
    expect(text).toContain("reviewer        waiting for you  3 chats in 2 folders · 1 running · 1 waiting for you · last 5s ago · chatgpt:gpt-6-luna · 1 schedule")
    expect(text).toContain("hermes-default  idle             kimi-k3 · from hermes")
    expect(text).toContain("problem: connector:hermes: Hermes did not answer")
  })

  test("show lists one bot's chats per folder newest first, with ids to attach, and its schedules; --json carries the same", async () => {
    const h = catalogHarness({ send: () => ({ ok: true, result: report }) })
    expect(await h.run(["bot", "show", "Reviewer"])).toBe(0)
    const lines = h.out.join("").split("\n")
    expect(lines[0]).toBe("reviewer  waiting for you · chatgpt:gpt-6-luna · permission smart")
    const a = lines.findIndex((line) => line.startsWith("/work/a"))
    expect(lines[a]).toBe("/work/a  waiting for you · 2 chats")
    expect(lines[a + 1]).toContain("waiting_for_approval")
    expect(lines[a + 1]).toContain("ses_bbbbbbbb  Needs approval")
    expect(lines[a + 2]).toContain("2h ago  ses_aaaaaaaa  Old chat")
    expect(lines).toContain("  daily 09:00  morning check  active · 4 runs · next in 1h  /work/a")
    const j = catalogHarness({ send: () => ({ ok: true, result: report }) })
    expect(await j.run(["bot", "show", "reviewer", "--json"])).toBe(0)
    expect(JSON.parse(j.out[0]!)).toMatchObject({ kind: "result", command: "agent.bots", data: { name: "reviewer", projects: [{ directory: "/work/a" }, { directory: "/work/b" }] } })
  })

  test("an unknown bot and a daemon refusal (bots off) fail with the reason", async () => {
    const h = catalogHarness({ send: () => ({ ok: true, result: report }) })
    const app = catalogHarness({ send: () => ({ ok: true, result: report }) })
    expect(await app.run(["bot", "show", "HERMES-DEFAULT"])).toBe(0)
    expect(app.out.join("")).toBe("hermes-default  idle · kimi-k3 · from hermes\n\nNo chats yet.\n")
    expect(await h.run(["bot", "show", "nobody"])).toBe(1)
    expect(h.err.join("")).toContain("No bot named nobody")
    const off = catalogHarness({ send: () => ({ ok: false, error: { code: "forbidden", message: "bots are off here: remove `experimental.bots: false` from the settings" } }) })
    expect(await off.run(["bot", "list"])).toBe(1)
    expect(off.err.join("")).toContain("experimental.bots: false")
  })

  const cloud: BotListReport = { bots: [], problems: [], external: [
    { origin: "hermes", id: "kai", name: "Kai Ríos", state: "idle", chat: "acp:hermes-kai", place: "cloud", projects: [], recent: [{ id: "app-1", title: "Weekly report", activeAt: NOW - 60_000 }] },
    { origin: "hermes", id: "zoe", name: "Zoe", state: "idle", stale: true, chat: "acp:hermes-zoe", place: "cloud" },
    { origin: "hermes", id: "ada", name: "Ada", state: "working", chat: "acp:hermes-ada", place: "cloud", doing: { title: "Invoices of May", since: NOW - 120_000 }, projects: [
      { directory: "/work/catalog", state: "working", sessions: [
        { sessionId: "ses_busybusy", title: "Busy", status: "running", updatedAt: NOW },
        { sessionId: "ses_restrest", title: "At rest", status: "completed", updatedAt: NOW - 5_000 },
      ] },
      { directory: "/work/other", state: "idle", sessions: [{ sessionId: "ses_elsewher", title: "Elsewhere", status: "idle", updatedAt: NOW }] },
    ] },
  ] }
  const office = () => catalogHarness({ send: (command) => ({ ok: true, result: command.type === "bot.list" ? cloud : command.type === "session.create" ? { sessionId: "ses_newnewne" } : command.type === "bot.activity" ? { messages: [{ role: "user", text: "Ready?", at: NOW - 60_000 }, { role: "tool", tool: "search", text: "3 found" }, { role: "assistant", text: "Yes, sent." }], more: true } : { queueId: "q1" } }) })

  test("list puts the bots at work first with what on, and one whose app does not answer is offline, never idle", async () => {
    const h = office()
    expect(await h.run(["bot", "list"])).toBe(0)
    const lines = h.out.join("").split("\n")
    expect(lines[0]).toMatch(/^Ada +working +Invoices of May \(for 2m\) · 3 chats.* · from hermes \(cloud\)$/)
    expect(lines.find((line) => line.startsWith("Zoe"))).toContain("offline")
    expect(lines.find((line) => line.startsWith("Kai"))).toContain("last 1m ago")
  })

  test("send goes on with the bot's last chat at rest in this folder, and starts one with --new or when there is none", async () => {
    const on = office()
    expect(await on.run(["bot", "send", "ada", "How", "is it going?", "--async"])).toBe(0)
    expect(on.sent.at(-1)).toMatchObject({ type: "user.submit", sessionId: "ses_restrest", text: "How is it going?" })
    expect(on.sent.some((command) => command.type === "session.create")).toBe(false)
    for (const args of [["bot", "send", "ada", "hi", "--new", "--async"], ["bot", "send", "kai", "hi", "--async"]]) {
      const h = office()
      expect(await h.run(args)).toBe(0)
      expect(h.sent.find((command) => command.type === "session.create")).toMatchObject({ directory: "/work/catalog", choice: { model: `acp:hermes-${args[2]}` } })
      expect(h.sent.at(-1)).toMatchObject({ type: "user.submit", sessionId: "ses_newnewne", text: "hi" })
    }
    // A bot of MendCode's own takes the message as its agent.
    const own = catalogHarness({ send: (command) => ({ ok: true, result: command.type === "bot.list" ? report : command.type === "session.create" ? { sessionId: "ses_newnewne" } : { queueId: "q1" } }) })
    expect(await own.run(["bot", "send", "reviewer", "hi", "--async"])).toBe(0)
    expect(own.sent.find((command) => command.type === "session.create")).toMatchObject({ agent: "reviewer" })
    for (const args of [["bot", "send", "ada"], ["bot", "send", "ada", "hi", "--timeout", "0"], ["bot", "show", "ada", "--new"], ["bot", "read", "ada", "a", "b"], ["bot", "read", "ada", "--limit", "900"]]) expect(parseAutomation(args).ok).toBe(false)
  })

  test("read prints the newest messages of the bot's last chat in its app, asked for by its first name without the accent or by id", async () => {
    const h = office()
    expect(await h.run(["bot", "read", "kai"])).toBe(0)
    expect(h.sent.at(-1)).toEqual({ type: "bot.activity", origin: "hermes", bot: "kai", session: "app-1" })
    expect(h.out.join("")).toBe("Kai Ríos · app-1 · Weekly report\nOlder messages are in the app.\n\nAsked · 1m ago\nReady?\n  search: 3 found\n\nAnswered\nYes, sent.\n")
    expect(await office().run(["bot", "show", "KAI RIOS"])).toBe(0)
    const none = office()
    expect(await none.run(["bot", "read", "zoe"])).toBe(1)
    expect(none.err.join("")).toContain("no chats yet")
  })

  test("read takes the newest chat wherever it is: one here is read as the session it is", async () => {
    const h = catalogHarness({ send: (command) => ({ ok: true, result: command.type === "bot.list" ? cloud : { text: "# Busy", truncated: false } }) })
    expect(await h.run(["bot", "read", "ada"])).toBe(0)
    expect(h.sent.at(-1)).toMatchObject({ sessionId: "ses_busybusy" })
    expect(h.sent.some((command) => command.type === "bot.activity")).toBe(false)
  })

  test("a message waits for the whole list, goes by the id before the name shown, and a name two bots show goes to neither", async () => {
    const bot = (id: string, name: string) => ({ origin: "hermes", id, name, state: "idle" as const, chat: `acp:hermes-${id}`, place: "cloud" as const, projects: [] })
    const send = async (early: BotListReport["external"], whole: BotListReport["external"]) => {
      const h = catalogHarness({ send: (command) => ({ ok: true, result: command.type === "bot.list" ? { bots: [], problems: [], external: command.fresh ? whole : early, ...(command.fresh ? {} : { refreshing: true }) } : command.type === "session.create" ? { sessionId: "ses_newnewne" } : { queueId: "q1" } }) })
      const code = await h.run(["bot", "send", "ada", "hi", "--async"])
      return { code, err: h.err.join(""), model: (h.sent.find((command) => command.type === "session.create") as { choice?: { model: string } } | undefined)?.choice?.model }
    }
    expect((await send([bot("other", "ada")], [bot("other", "ada"), bot("ada", "Ada Prime")])).model).toBe("acp:hermes-ada")
    const both = await send([], [bot("one", "Ada"), bot("two", "ADA")])
    expect([both.code, both.model]).toEqual([1, undefined])
    expect(both.err).toContain("names 2 bots: one, two")
  })

  test("a bot kept as a file here takes the message as its agent, whatever app it came from", async () => {
    const imported = { ...report, bots: [{ ...report.bots[0]!, identity: { origin: "hermes" } }] }
    const h = catalogHarness({ send: (command) => ({ ok: true, result: command.type === "bot.list" ? imported : command.type === "session.create" ? { sessionId: "ses_newnewne" } : { queueId: "q1" } }) })
    expect(await h.run(["bot", "send", "reviewer", "hi", "--async"])).toBe(0)
    expect(h.sent.find((command) => command.type === "session.create")).toMatchObject({ agent: "reviewer" })
  })

  test("send never goes on in a chat made through an agent set up by hand: it may be with a bot of that name elsewhere", async () => {
    const external = [{ ...cloud.external[0]!, projects: [{ directory: "/work/catalog", state: "idle" as const, sessions: [{ sessionId: "ses_byhandxx", title: "By hand", status: "idle", updatedAt: NOW, byHand: true as const }] }] }]
    const h = catalogHarness({ send: (command) => ({ ok: true, result: command.type === "bot.list" ? { ...cloud, external } : command.type === "session.create" ? { sessionId: "ses_newnewne" } : { queueId: "q1" } }) })
    expect(await h.run(["bot", "send", "kai", "hi", "--async"])).toBe(0)
    expect(h.sent.at(-1)).toMatchObject({ type: "user.submit", sessionId: "ses_newnewne" })
  })

  test("a daemon that does not know a fresh list is asked the plain one", async () => {
    const h = catalogHarness({ send: (command) => command.type === "bot.list" && command.fresh ? { ok: false, error: { code: "invalid_command", message: "unrecognized key" } } : { ok: true, result: cloud } })
    expect(await h.run(["bot", "list"])).toBe(0)
    expect(h.sent.map((command) => command.type)).toEqual(["bot.list", "bot.list"])
  })
})
