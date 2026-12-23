import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, writeFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import { createFauxEngine } from "@mendcode/engine-faux"
import type { GlobalEvent, SessionEvent, SessionId } from "@mendcode/protocol"
import { startDaemon } from "../src"
import { AUTHOR_HEADER, LOCAL_KEY_FILE, LOCAL_KEY_HEADER } from "../src/http"
import { remoteTokens } from "../src/remote"
import { createQuickReplies, lastModelAt, messageState, QUICK_REPLY, quickReplyPrompt, quickReplyText } from "../src/quick-reply"

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

const S = "ses_1" as SessionId
let seq = 0
const event = (body: object) => ({ sessionId: S, seq: ++seq, at: seq * 1_000, ...body }) as unknown as SessionEvent
const queue = (...ids: string[]) => event({ type: "queue.changed", queue: ids.map((queueId) => ({ queueId, preview: "m", attachments: 0 })) })
const said = (itemId: string, kind: string, text: string, meta?: object) => [event({ type: "item.started", itemId, turnId: "t", kind, ...(meta ? { meta } : {}) }), event({ type: "item.completed", itemId, status: "ok", text })]
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const Q = { queueId: "q", text: "m" }
const shown = (text: string, id = "u") => said(id, "user_message", text)

describe("what became of a message", () => {
  test("waits, is read, is answered by the agent, or meets the end of the turn", () => {
    expect(messageState([queue("q")], Q)).toBe("waiting")
    // What the agent says before it read the message answers nothing.
    expect(messageState([queue("q"), ...said("a", "agent_message", "hm")], Q)).toBe("waiting")
    expect(messageState([queue("q"), ...shown("m"), queue()], Q)).toBe("read")
    expect(messageState([queue("q"), ...shown("m"), queue(), ...said("a", "agent_message", "sub", { agentParent: "x" })], Q)).toBe("read")
    expect(messageState([queue("q"), ...shown("m"), queue(), ...said("a", "agent_message", "yes")], Q)).toBe("settled")
    expect(messageState([queue("q"), event({ type: "turn.completed", turnId: "t" })], Q)).toBe("settled")
    // Taken back, or rewritten, while it waited.
    expect(messageState([queue("q"), queue()], Q)).toBe("settled")
    expect(messageState([queue("q"), event({ type: "queue.edited", queueId: "q", text: "other" }), queue("q")], Q)).toBe("settled")
  })
})

describe("the request", () => {
  test("holds the running turn's facts only, bounded whatever the turn did", () => {
    const old = said("u0", "user_message", "an older request")
    const events = [...old, event({ type: "turn.started", turnId: "t", queueId: "q0" }), ...said("u1", "user_message", "T".repeat(5_000)),
      ...Array.from({ length: 60 }, (_, index) => [event({ type: "item.started", itemId: `c${index}`, turnId: "t", kind: "tool_call", meta: { tool: `bash: step ${index} ${"x".repeat(400)}` } }), event({ type: "item.completed", itemId: `c${index}`, status: "ok", text: "out ".repeat(5_000) })]).flat(),
      ...said("u2", "user_message", "the sub-agent's own prompt", { agentParent: "c1" })]
    const prompt = quickReplyPrompt({ events, messages: ["how is it going?"], title: "t", afterStep: true, read: false, now: seq * 1_000 })
    expect(prompt).not.toContain("an older request")
    expect(prompt).not.toContain("out out")
    expect(prompt).toContain("step 59")
    expect(prompt).toContain("60 tool calls")
    expect(prompt).toContain("when the current step ends")
    expect(prompt).toContain("Running now, not ended:\n- your own next answer or step")
    expect(prompt).toEndWith("how is it going?\n\nAnswer now, in the same language as what the user just wrote.")
    expect(prompt.length).toBeLessThan(4_500)
  })

  test("names the step that has not ended, what the user was already told, and forbids claiming it is finished", () => {
    const at = seq * 1_000
    const events = [event({ type: "turn.started", turnId: "t", queueId: "q0" }), ...said("u1", "user_message", "fix the tests"), ...said("c1", "tool_call", "ok", { tool: "edit: a.ts" }), event({ type: "item.started", itemId: "c2", turnId: "t", kind: "tool_call", meta: { tool: "shell: bun test" } })]
    const prompt = quickReplyPrompt({ events, messages: ["is it solved?"], told: [{ message: "and?", answer: "Still testing." }], afterStep: true, read: false, now: at + 200_000 })
    expect(prompt).toMatch(/Running now, not ended:\n- shell: bun test \(for \d min\)/)
    expect(prompt).not.toContain("- edit: a.ts (for")
    expect(prompt).toContain('- to "and?": Still testing.')
    expect(prompt).toContain("Never say that something is done, fixed, tested or solved unless")
    expect(lastModelAt(events)).toBe(events.at(-1)!.at)
  })

  test("a turn longer than the events read is named by the chat's title", () => {
    expect(quickReplyPrompt({ events: said("u", "user_message", "one more thing"), messages: ["?"], title: "Homepage", afterStep: false, read: false, now: 0 })).toContain("Your task:\nHomepage")
  })

  test("the running turn's request is what the agent read, never the part of it that is only shown", () => {
    const turn = (sent: string | undefined, shown: string, request?: string) => quickReplyPrompt({ asked: (id) => (id === "u1" ? request : undefined), events: [
      ...(sent === undefined ? [] : [event({ type: "queue.added", queueId: "q0", messageId: "u1", text: sent, displayText: shown, attachments: [] })]), event({ type: "turn.started", turnId: "t", queueId: "q0" }),
      event({ type: "item.started", itemId: "u1", turnId: "t", kind: "user_message" }), event({ type: "item.completed", itemId: "u1", status: "ok", text: shown, authorityText: shown })], messages: ["?"], title: "Homepage", afterStep: false, read: false, now: 0 })
    expect(turn("fix the header", "fix the header\nSHOWN-ONLY")).toContain("Your task:\nfix the header\n\n")
    expect(turn("fix the header", "fix the header\nSHOWN-ONLY")).not.toContain("SHOWN-ONLY")
    // Files and instructions stand around it: the app said which part is the request, whatever the files repeat.
    const file = `File notes [1].md:\n${"line of the file\n".repeat(100)}`
    expect(turn(`${file}\nBe brief.\nExplain it\n${file}`, "Explain it\n[file notes  1 .md]\nline of the file", "Explain it")).toContain("Your task:\nExplain it\n\n")
    // It was not kept (the daemon restarted since): the beginning and the end of what the agent read, never what is only shown.
    expect(turn(`${file}\nfix the header`, "[file notes  1 .md]\nSHOWN-ONLY\nfix the header")).toMatch(/Your task:\nFile notes \[1\]\.md:\n[^]*\n…\n[^]*\nfix the header\n\n/)
    expect(turn(`${file}\nfix the header`, "[file notes  1 .md]\nSHOWN-ONLY\nfix the header")).not.toContain("SHOWN-ONLY")
    // Nothing of it is shown: its beginning and its end.
    expect(turn(`${file}\nsummarize it`, "/sum")).toMatch(/Your task:\nFile notes \[1\]\.md:\n[^]*\n…\n[^]*\nsummarize it\n\n/)
    // Its lines are all in what the agent read, in another order: still not what it was asked.
    expect(turn("second\nfirst", "first\nsecond")).toContain("Your task:\nsecond\nfirst\n\n")
    expect(turn("Review the diff of this branch", "/review")).toContain("Your task:\nReview the diff of this branch\n\n")
    // Its record is older than the events read: named by the chat's title.
    expect(turn(undefined, "SHOWN-ONLY")).toContain("Your task:\nHomepage")
    expect(turn("[Instructions for this turn]\nBe brief.\nfix the header", "fix the header")).toContain("Your task:\nfix the header\n\n")
  })

  test("the answer is one short paragraph", () => {
    expect(quickReplyText(" a\n\nb ")).toBe("a b")
    expect(quickReplyText("x".repeat(5_000)).length).toBe(QUICK_REPLY.answerChars)
  })
})

describe("when it answers", () => {
  function setup(answer: () => Promise<string | undefined> = async () => "noted") {
    const log: SessionEvent[] = []
    const waiting: string[] = []
    const prompts: string[] = []
    const replies: Array<{ queueId: string; text: string }> = []
    const quick = createQuickReplies({
      now: () => 0, enabled: () => true, title: () => "t", afterStep: () => true, wait: { first: 15, second: 30 },
      queued: (_, id) => messageState(log, { queueId: id, text: "" }) === "waiting",
      events: { tail: () => log, after: (_, from) => log.filter((entry) => entry.seq > from) },
      told: () => [],
      ask: async ({ question }) => { prompts.push(question); return answer() },
      publish: (reply) => void replies.push(reply),
    })
    cleanups.push(() => quick.stop())
    const send = (queueId: string, text: string, attachments: object[] = []) => {
      const added = event({ type: "queue.added", queueId, text, attachments, origin: "tui" })
      waiting.push(queueId)
      log.push(added, queue(...waiting))
      quick.added(added as never)
    }
    return { log, prompts, replies, send, quick }
  }

  test("several messages in a row get one call, under the last one", async () => {
    const { prompts, replies, send } = setup()
    send("q1", "first"); send("q2", "second")
    await pause(60)
    expect(prompts.length).toBe(1)
    expect(prompts[0]).toContain("first\n\nsecond")
    expect(replies).toMatchObject([{ queueId: "q2", text: "noted" }])
  })

  test("one the user takes back or rewrites is not answered, and the one before it still is", async () => {
    const { log, prompts, replies, send } = setup()
    send("q1", "first"); send("q2", "second")
    log.push(queue("q1"))
    await pause(60)
    expect(prompts[0]).not.toContain("second")
    expect(replies).toMatchObject([{ queueId: "q1" }])
  })

  test("one taken back while the answer is written is in no answer: what is left is asked again", async () => {
    let calls = 0
    const { log, prompts, replies, send } = setup(async () => {
      if (++calls === 1) { log.push(queue("q2")); return "about both" }
      return "about the second"
    })
    send("q1", "delete it all"); send("q2", "second")
    await pause(60)
    expect(prompts[0]).toContain("delete it all")
    expect(prompts[1]).not.toContain("delete it all")
    expect(replies).toMatchObject([{ queueId: "q2", text: "about the second" }])
  })

  test("no call when the agent answers within the wait, read or not", async () => {
    const { log, prompts, send } = setup()
    send("q1", "hello")
    log.push(...shown("hello"), queue(), ...said("a", "agent_message", "hi"))
    await pause(70)
    expect(prompts).toEqual([])
  })

  test("a screenshot removed before the quick reply is never sent", async () => {
    const { log, prompts, send } = setup()
    send("q1", "look", [{ mime: "image/png", bytes: 4, sha256: "a".repeat(64) }])
    log.push(queue())
    await pause(90)
    expect(prompts).toEqual([])
  })

  test("a message read without a word is answered after the second wait", async () => {
    const { log, prompts, replies, send } = setup()
    send("q1", "hello")
    log.push(...shown("hello"), queue())
    await pause(80)
    expect(prompts[0]).toContain("have read the message")
    expect(replies.length).toBe(1)
  })

  test("an answer that comes after the agent's own, a failed call and a stopped daemon show nothing", async () => {
    const late = setup(async () => { late.log.push(...shown("hello"), queue(), ...said("a", "agent_message", "hi")); return "late" })
    late.send("q1", "hello")
    const failed = setup(async () => { throw new Error("offline") })
    failed.send("q1", "hello")
    const stopped = setup()
    stopped.send("q1", "hello"); stopped.quick.stop()
    await pause(60)
    expect([late.replies, failed.replies, stopped.replies, stopped.prompts]).toEqual([[], [], [], []])
  })
})

async function boot(tier: "minimalist" | "balanced", side = true, http = false, native = false, extension?: string) {
  const dir = mkdtempSync(path.join(tmpdir(), "mendd-quick-"))
  if (extension) { mkdirSync(path.join(dir, "extensions")); writeFileSync(path.join(dir, "extensions", "ask.ts"), `export default { name: "ask", daemon(api) { ${extension} } }\n`) }
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const token = http ? remoteTokens(dir).create({ name: "app" }).token : ""
  const calls: string[] = []
  const images: unknown[] = []
  /** Calls of the helper model: a quick answer never makes one. */
  const helper: string[] = []
  const taken: string[] = []
  const daemon = await startDaemon({
    dir, socketPath: path.join(dir, "mendd.sock"), ...(http ? { http: { enabled: true, port: 0 }, defaultDirectory: dir } : {}), ...(native ? { info: { engine: "native", model: "engine default" } } : {}),
    engine: ({ clock }) => {
      const faux = createFauxEngine({ clock, deltaMs: 1, ...(side ? { side: (question) => { calls.push(question.question); images.push(...question.attachments); return "Going well." } } : {}) })
      return { ...faux, runTurn: (turn) => { taken.push(turn.text); return faux.runTurn(turn.text.split("\n").includes("/hang") ? { ...turn, text: "/hang" } : turn) } }
    },
    complete: async ({ prompt }) => { if (prompt.includes("how is it going?")) helper.push(prompt); return "From another model." },
  })
  const events: SessionEvent[] = []
  const globals: GlobalEvent[] = []
  const client = createClient({ socketPath: daemon.socketPath, name: "owner", capabilities: ["extension-dialogs"], onEvent: (entry) => void events.push(entry), onGlobal: (entry) => void globals.push(entry) })
  await client.connect()
  cleanups.push(() => daemon.stop(), () => client.close())
  await client.send({ type: "settings.set", patch: { tier } })
  const created = await client.send({ type: "session.create", directory: dir, title: "t" })
  const sessionId = (created.ok ? created.result?.sessionId : undefined) as SessionId
  await client.subscribe(sessionId, 0)
  return { dir, token, client, sessionId, events, globals, calls, daemon, images, helper, taken }
}
const until = async (check: () => boolean, ms = 6_000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error("timed out"); await pause(10) } }

describe("in the daemon", () => {
  test("a queued screenshot reaches the chat's own model, not the public reply event", async () => {
    const { client, sessionId, events, globals, daemon, images } = await boot("balanced")
    await client.send({ type: "user.submit", sessionId, text: "/hang", attachments: [] })
    await until(() => events.some(entry => entry.type === "turn.started"))
    const base64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="
    const image = daemon.store.putBlob(Buffer.from(base64, "base64"), "image/png")
    const sent = await client.send({ type: "user.submit", sessionId, text: "What is this?", attachments: [image] })
    expect(sent.ok).toBe(true)
    await until(() => globals.some(entry => entry.type === "quick.reply"))
    expect(images).toMatchObject([{ mime: "image/png", sha256: image.sha256 }])
    expect(JSON.stringify(globals)).not.toContain(base64)
  }, 15000)
  test("a message typed while a turn runs is answered, stored nowhere and counted as an auxiliary call", async () => {
    const { client, sessionId, events, globals, calls, daemon } = await boot("balanced")
    // An idle chat answers by itself: its first message gets no short answer.
    await client.send({ type: "user.submit", sessionId, text: "/hang", attachments: [] })
    await until(() => events.some((entry) => entry.type === "turn.started"))
    await client.send({ type: "user.submit", sessionId, text: "how is it going?", attachments: [] })
    await until(() => globals.some((entry) => entry.type === "quick.reply"))
    expect(globals.find((entry) => entry.type === "quick.reply")).toMatchObject({ sessionId, message: "how is it going?", text: "Going well." })
    expect(calls.length).toBe(1)
    expect(events.some((entry) => JSON.stringify(entry).includes("Going well."))).toBe(false)
    expect(daemon.store.usageAuxiliary.report({ from: "0000-01-01", to: "9999-12-31" }).some((row) => row.role === "quickReply")).toBe(true)
  }, 15_000)

  test("the agent is told once, with its next message, what the user was answered; the transcript shows only what was typed", async () => {
    const { client, sessionId, events, globals, helper, taken } = await boot("balanced")
    await client.send({ type: "user.submit", sessionId, text: "/tool 2500", attachments: [] })
    await until(() => events.some((entry) => entry.type === "turn.started"))
    await client.send({ type: "user.submit", sessionId, text: "how is it going?", attachments: [] })
    await until(() => globals.some((entry) => entry.type === "quick.reply"))
    await until(() => taken.length === 2)
    expect(taken[1]).toStartWith("[MendCode note:")
    expect(taken[1]).toContain('The user wrote "how is it going?" and was told "Going well."')
    expect(taken[1]).toEndWith("how is it going?")
    await until(() => events.filter((entry) => entry.type === "turn.completed").length === 2)
    const asked = events.filter((entry) => entry.type === "item.started" && entry.kind === "user_message").map((entry) => "itemId" in entry && entry.itemId)
    expect(asked).toHaveLength(2)
    expect(events.flatMap((entry) => (entry.type === "item.completed" && entry.itemId === asked[1] ? [entry.text] : []))).toEqual(["how is it going?"])
    await client.send({ type: "user.submit", sessionId, text: "/say next", attachments: [] })
    await until(() => taken.length === 3)
    expect(taken[2]).toBe("/say next")
    expect(helper).toEqual([])
  }, 15_000)

  test("an engine without a copy of the conversation gives no answer, and no other model stands in", async () => {
    const { client, sessionId, events, globals, helper } = await boot("balanced", false)
    await client.send({ type: "user.submit", sessionId, text: "/hang", attachments: [] })
    await until(() => events.some((entry) => entry.type === "turn.started"))
    await client.send({ type: "user.submit", sessionId, text: "how is it going?", attachments: [] })
    await pause(QUICK_REPLY.waitMs + 400)
    expect(helper).toEqual([])
    expect(globals.some((entry) => entry.type === "quick.reply")).toBe(false)
  }, 15_000)

  test("a message taken back or rewritten after its answer leaves nothing for the agent to read", async () => {
    for (const change of ["remove", "edit"] as const) {
      const { client, sessionId, events, globals, taken } = await boot("balanced")
      await client.send({ type: "user.submit", sessionId, text: "/tool 2500", attachments: [] })
      await until(() => events.some((entry) => entry.type === "turn.started"))
      const sent = await client.send({ type: "user.submit", sessionId, text: "drop the table", attachments: [] })
      const queueId = (sent.ok ? sent.result?.queueId : "") as never
      await until(() => globals.some((entry) => entry.type === "quick.reply"))
      expect(await client.send(change === "remove" ? { type: "queue.remove", sessionId, queueId } : { type: "queue.edit", sessionId, queueId, text: "/say keep it" })).toMatchObject({ ok: true })
      if (change === "remove") await client.send({ type: "user.submit", sessionId, text: "/say keep it", attachments: [] })
      await until(() => taken.length === 2)
      expect(taken[1]).toBe("/say keep it")
    }
  }, 25_000)

  test("a chat of another program asks for nothing once the budget is spent", async () => {
    const { client, sessionId, events, calls } = await boot("balanced")
    await client.send({ type: "user.submit", sessionId, text: "/hang", attachments: [] })
    await until(() => events.some((entry) => entry.type === "turn.started"))
    expect(await client.send({ type: "settings.set", patch: { budgets: { mode: "api-usage", stopUsd: 1, suppliedUsd: 2, prices: { "engine default": { input: 1, output: 1 } } } } })).toMatchObject({ ok: true })
    await client.send({ type: "user.submit", sessionId, text: "how is it going?", attachments: [] })
    await pause(QUICK_REPLY.waitMs + 400)
    expect(calls).toEqual([])
  }, 15_000)

  test("a custom command written while a turn runs is no question to answer", async () => {
    const { client, sessionId, events, calls } = await boot("balanced")
    await client.send({ type: "user.submit", sessionId, text: "/hang", attachments: [] })
    await until(() => events.some((entry) => entry.type === "turn.started"))
    await client.send({ type: "user.submit", sessionId, text: "Review the diff and report.", displayText: "/check the diff", attachments: [] })
    await pause(QUICK_REPLY.waitMs + 400)
    expect(calls).toEqual([])
  }, 15_000)

  test("over HTTP only a message the user's own app says a person typed is answered, and its answer reaches the app's event stream", async () => {
    const { dir, token: full, sessionId, events, calls, daemon } = await boot("balanced", true, true)
    const observer = remoteTokens(dir).create({ name: "observer", readOnly: true }).token
    const key = { [LOCAL_KEY_HEADER]: readFileSync(path.join(dir, LOCAL_KEY_FILE), "utf8").trim() }, person = { [AUTHOR_HEADER]: "person" }
    const post = async (text: string, headers: Record<string, string>, token = full, route = "prompt_async") => {
      const response = await fetch(new URL(`/session/${sessionId}/${route}`, daemon.httpUrl!), { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...headers }, body: JSON.stringify({ parts: [{ type: "text", text }] }) })
      return response.status
    }
    const row = (text: string) => events.findLast((entry) => entry.type === "queue.added" && entry.text === text) as Extract<SessionEvent, { type: "queue.added" }> | undefined
    const lastHuman = () => daemon.store.sessionSummary(sessionId)?.lastHumanAt
    const stream = new AbortController()
    cleanups.push(() => stream.abort())
    let received = ""
    const feed = await fetch(new URL("/global/event", daemon.httpUrl!), { headers: { authorization: `Bearer ${full}` }, signal: stream.signal })
    void (async () => { const text = new TextDecoder(); for await (const chunk of feed.body!) received += text.decode(chunk as Uint8Array) })().catch(() => {})

    expect(await post("/hang", key)).toBe(204)
    await until(() => events.some((entry) => entry.type === "turn.started"))
    // None of these is a person: no header, no local key, a tunnel, another value, a read-only token.
    expect(await post("no header", key)).toBe(204)
    expect(await post("no key", person)).toBe(204)
    expect(await post("tunnel", { ...key, ...person, "x-forwarded-for": "203.0.113.9" })).toBe(204)
    expect(await post("other value", { ...key, [AUTHOR_HEADER]: "true" })).toBe(204)
    expect(await post("read only", { ...key, ...person }, observer)).toBe(403)
    await until(() => row("other value") !== undefined)
    for (const text of ["no header", "no key", "tunnel", "other value"]) expect(row(text)).toMatchObject({ origin: "tui", program: true })
    expect(row("read only")).toBeUndefined()
    expect(lastHuman()).toBeUndefined()

    expect(await post("how is it going?", { ...key, ...person })).toBe(204)
    await until(() => received.includes('"quick.reply"'))
    expect(row("how is it going?")!.program).toBeUndefined()
    expect(lastHuman()).toBeNumber()
    const line = received.split("\n").find((entry) => entry.includes('"quick.reply"'))!
    const { payload } = JSON.parse(line.slice(line.indexOf("{")))
    expect(payload).toMatchObject({ type: "quick.reply", properties: { sessionId, queueId: row("how is it going?")!.queueId, message: "how is it going?", text: "Going well." } })
    expect(payload.properties.sentAt).toBeNumber()
    // One call, for the one message a person typed; the next message without the header is a program's again.
    expect(await post("after", key)).toBe(204)
    await until(() => row("after") !== undefined)
    expect(row("after")!.program).toBe(true)
    await pause(QUICK_REPLY.waitMs + 500)
    expect(calls.length).toBe(1)
  }, 15_000)

  test("a prompt a person types that starts with a path is no command, also with instructions only the model reads", async () => {
    const { dir, token, sessionId, events, calls, daemon } = await boot("balanced", true, true)
    const headers = { "content-type": "application/json", authorization: `Bearer ${token}`, [LOCAL_KEY_HEADER]: readFileSync(path.join(dir, LOCAL_KEY_FILE), "utf8").trim() }
    const post = async (body: unknown, extra: Record<string, string> = {}) => (await fetch(new URL(`/session/${sessionId}/prompt_async`, daemon.httpUrl!), { method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(body) })).status
    expect(await post({ parts: [{ type: "text", text: "/hang" }] })).toBe(204)
    await until(() => events.some((entry) => entry.type === "turn.started"))
    expect(await post({ system: "Be brief.", parts: [{ type: "text", text: "/tmp is full, what should I do?" }] }, { [AUTHOR_HEADER]: "person" })).toBe(204)
    await until(() => calls.length > 0)
    expect(calls).toHaveLength(1)
  }, 15_000)

  test("a prompt for another model or agent than the running turn's gets no quick answer from the running one", async () => {
    const { dir, token, sessionId, events, calls, daemon } = await boot("balanced", true, true)
    const headers = { "content-type": "application/json", authorization: `Bearer ${token}`, [LOCAL_KEY_HEADER]: readFileSync(path.join(dir, LOCAL_KEY_FILE), "utf8").trim() }
    const post = async (text: string, extra: Record<string, unknown> = {}, author: Record<string, string> = { [AUTHOR_HEADER]: "person" }) => (await fetch(new URL(`/session/${sessionId}/prompt_async`, daemon.httpUrl!), { method: "POST", headers: { ...headers, ...author }, body: JSON.stringify({ parts: [{ type: "text", text }], ...extra }) })).status
    expect(await post("/hang", {}, {})).toBe(204)
    await until(() => events.some((entry) => entry.type === "turn.started"))
    expect(await post("only for the planner", { agent: "plan" })).toBe(204)
    await until(() => events.some((entry) => entry.type === "queue.added" && entry.text === "only for the planner" && entry.selection?.agent === "plan"))
    await pause(QUICK_REPLY.waitMs + 500)
    expect(calls).toEqual([])
    // One that names what already runs is answered.
    expect(await post("and how is it going?", { agent: "build" })).toBe(204)
    await until(() => calls.length > 0)
    expect(calls[0]).not.toContain("only for the planner")
  }, 15_000)

  test("what the running agent may not read, a prompt with fewer tools, is answered and never reaches it as a note", async () => {
    const { dir, token, sessionId, events, globals, taken, daemon } = await boot("balanced", true, true, true)
    const headers = { "content-type": "application/json", authorization: `Bearer ${token}`, [LOCAL_KEY_HEADER]: readFileSync(path.join(dir, LOCAL_KEY_FILE), "utf8").trim(), [AUTHOR_HEADER]: "person" }
    const post = async (body: unknown) => (await fetch(new URL(`/session/${sessionId}/prompt_async`, daemon.httpUrl!), { method: "POST", headers, body: JSON.stringify(body) })).status
    expect(await post({ parts: [{ type: "text", text: "/tool 2500" }] })).toBe(204)
    await until(() => events.some((entry) => entry.type === "turn.started"))
    expect(await post({ tools: { shell: false }, parts: [{ type: "text", text: "how is it going?" }] })).toBe(204)
    await until(() => globals.some((entry) => entry.type === "quick.reply"))
    await until(() => taken.length === 2)
    expect(taken[1]).toBe("how is it going?")
  }, 15_000)

  test("a prompt a person records with noReply moves the chat up and calls no model", async () => {
    const { dir, token, sessionId, events, calls, daemon } = await boot("balanced", true, true, true)
    const headers = { "content-type": "application/json", authorization: `Bearer ${token}`, [LOCAL_KEY_HEADER]: readFileSync(path.join(dir, LOCAL_KEY_FILE), "utf8").trim() }
    const post = async (body: unknown, extra: Record<string, string> = {}) => (await fetch(new URL(`/session/${sessionId}/prompt_async`, daemon.httpUrl!), { method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(body) })).status
    expect(await post({ parts: [{ type: "text", text: "/hang" }] })).toBe(204)
    await until(() => events.some((entry) => entry.type === "turn.started"))
    expect(await post({ noReply: true, parts: [{ type: "text", text: "for the record" }] }, { [AUTHOR_HEADER]: "person" })).toBe(204)
    await until(() => events.some((entry) => entry.type === "queue.added" && entry.text === "for the record"))
    expect(daemon.store.sessionSummary(sessionId)?.lastHumanAt).toBeNumber()
    await pause(QUICK_REPLY.waitMs + 500)
    expect(calls).toEqual([])
  }, 15_000)

  test("a prompt with a part marked ignored gets no quick answer: that part is shown and never reaches a model", async () => {
    const { dir, token, sessionId, events, calls, daemon } = await boot("balanced", true, true, true)
    const headers = { "content-type": "application/json", authorization: `Bearer ${token}`, [LOCAL_KEY_HEADER]: readFileSync(path.join(dir, LOCAL_KEY_FILE), "utf8").trim() }
    const post = async (parts: unknown[], extra: Record<string, string> = {}) => (await fetch(new URL(`/session/${sessionId}/prompt_async`, daemon.httpUrl!), { method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify({ parts }) })).status
    expect(await post([{ type: "text", text: "/hang" }])).toBe(204)
    await until(() => events.some((entry) => entry.type === "turn.started"))
    expect(await post([{ type: "text", text: "how is it going?" }, { type: "text", text: "only for the transcript", ignored: true }], { [AUTHOR_HEADER]: "person" })).toBe(204)
    await until(() => events.some((entry) => entry.type === "queue.added" && entry.text === "how is it going?"))
    expect(daemon.store.sessionSummary(sessionId)?.lastHumanAt).toBeNumber()
    await pause(QUICK_REPLY.waitMs + 500)
    expect(calls).toEqual([])
  }, 15_000)

  test("a prompt without words the person typed gets no quick answer: the transcript only shows a stand-in for them", async () => {
    const { dir, token, sessionId, events, calls, daemon } = await boot("balanced", true, true, true)
    const headers = { "content-type": "application/json", authorization: `Bearer ${token}`, [LOCAL_KEY_HEADER]: readFileSync(path.join(dir, LOCAL_KEY_FILE), "utf8").trim() }
    const post = async (parts: unknown[], extra: Record<string, string> = {}) => (await fetch(new URL(`/session/${sessionId}/prompt_async`, daemon.httpUrl!), { method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify({ parts }) })).status
    expect(await post([{ type: "text", text: "/hang" }])).toBe(204)
    await until(() => events.some((entry) => entry.type === "turn.started"))
    expect(await post([{ type: "text", text: "how is it going?", synthetic: true }], { [AUTHOR_HEADER]: "person" })).toBe(204)
    await until(() => events.some((entry) => entry.type === "queue.added" && entry.text === "how is it going?" && entry.displayText === "(context)"))
    expect(daemon.store.sessionSummary(sessionId)?.lastHumanAt).toBeNumber()
    await pause(QUICK_REPLY.waitMs + 500)
    expect(calls).toEqual([])
    // Hidden words beside typed ones: the typed ones are the question.
    expect(await post([{ type: "text", text: "HIDDEN", synthetic: true }, { type: "text", text: "are you done?" }], { [AUTHOR_HEADER]: "person" })).toBe(204)
    await until(() => calls.length > 0)
    expect(JSON.stringify(calls)).toContain("are you done?")
    expect(JSON.stringify(calls)).not.toContain("(context)")
  }, 15_000)

  test("a part marked ignored in the prompt that runs is not in the question of a later quick answer", async () => {
    const { dir, token, sessionId, events, calls, daemon } = await boot("balanced", true, true, true)
    const headers = { "content-type": "application/json", authorization: `Bearer ${token}`, [LOCAL_KEY_HEADER]: readFileSync(path.join(dir, LOCAL_KEY_FILE), "utf8").trim(), [AUTHOR_HEADER]: "person" }
    const post = async (parts: unknown[]) => (await fetch(new URL(`/session/${sessionId}/prompt_async`, daemon.httpUrl!), { method: "POST", headers, body: JSON.stringify({ parts }) })).status
    expect(await post([{ type: "text", text: "/hang" }, { type: "text", text: "SHOWN-ONLY", ignored: true }])).toBe(204)
    await until(() => events.some((entry) => entry.type === "item.completed" && entry.text?.includes("SHOWN-ONLY")))
    expect(await post([{ type: "text", text: "how is it going?" }])).toBe(204)
    await until(() => calls.length === 1)
    expect(JSON.stringify(calls)).toContain("Your task")
    expect(JSON.stringify(calls)).not.toContain("SHOWN-ONLY")
  }, 15_000)

  test("the task of a quick answer is what the person wrote, not a line of the file sent with it or of a part only the chat shows", async () => {
    const { dir, token, sessionId, events, calls, daemon } = await boot("balanced", true, true, true)
    const headers = { "content-type": "application/json", authorization: `Bearer ${token}`, [LOCAL_KEY_HEADER]: readFileSync(path.join(dir, LOCAL_KEY_FILE), "utf8").trim(), [AUTHOR_HEADER]: "person" }
    const post = async (parts: unknown[]) => (await fetch(new URL(`/session/${sessionId}/prompt_async`, daemon.httpUrl!), { method: "POST", headers, body: JSON.stringify({ parts }) })).status
    const line = "a longer line that the file and the chat share"
    const file = { type: "file", mime: "text/plain", filename: "log.txt", url: `data:text/plain;base64,${Buffer.from(`${line}\n`.repeat(40)).toString("base64")}` }
    expect(await post([file, { type: "text", text: "/hang" }, { type: "text", text: "HIDDEN", synthetic: true }, { type: "text", text: line, ignored: true }])).toBe(204)
    await until(() => events.some((entry) => entry.type === "item.completed" && entry.text?.includes(line)))
    expect(await post([{ type: "text", text: "how is it going?" }])).toBe(204)
    await until(() => calls.length === 1)
    expect(JSON.stringify(calls)).toContain("Your task:\\n/hang\\n\\n")
    expect(JSON.stringify(calls)).not.toContain(line)
  }, 15_000)

  /** What a quick answer is asked while a message with a file runs, sent by the person's own app. */
  async function askedWhileRuns(text: string, extension?: string) {
    const { dir, token, sessionId, events, calls, daemon } = await boot("balanced", true, true, true, extension)
    const headers = { "content-type": "application/json", authorization: `Bearer ${token}`, [LOCAL_KEY_HEADER]: readFileSync(path.join(dir, LOCAL_KEY_FILE), "utf8").trim(), [AUTHOR_HEADER]: "person" }
    const post = async (parts: unknown[]) => (await fetch(new URL(`/session/${sessionId}/prompt_async`, daemon.httpUrl!), { method: "POST", headers, body: JSON.stringify({ parts }) })).status
    const file = { type: "file", mime: "text/plain", filename: "log.txt", url: `data:text/plain;base64,${Buffer.from("a line\n".repeat(300)).toString("base64")}` }
    expect(await post([file, { type: "text", text }])).toBe(204)
    await until(() => events.some((entry) => entry.type === "turn.started"))
    expect(await post([{ type: "text", text: "how is it going?" }])).toBe(204)
    await until(() => calls.length === 1)
    return calls[0]!
  }

  test("a quick answer never gets a private key of the request, also one longer than what is kept of it", async () => {
    const question = await askedWhileRuns(`/hang\nuse this\n-----BEGIN PRIVATE KEY-----\n${"MIIEvQIBADANBgkq\n".repeat(100)}-----END PRIVATE KEY-----`)
    expect(question).toContain("Your task:\n/hang\nuse this\n")
    expect(question).not.toContain("MIIEvQ")
  }, 15_000)

  test("the task of a quick answer is what an extension made of the request when it replaced it", async () => {
    const question = await askedWhileRuns("REPLACED", `api.on("input", (e) => (e.text.includes("REPLACED") ? { text: "/hang\\nanother task" } : undefined))`)
    expect(question).toContain("Your task:\n/hang\nanother task\n\n")
    expect(question).not.toContain("REPLACED")
  }, 15_000)

  test("the stream that carries every chat's text opens with a full token only, not with one made for sync", async () => {
    const { dir, token, daemon } = await boot("balanced", true, true)
    const open = async (bearer: string) => {
      const stream = new AbortController()
      const response = await fetch(new URL("/global/event", daemon.httpUrl!), { headers: { authorization: `Bearer ${bearer}` }, signal: stream.signal })
      stream.abort()
      return response.status
    }
    expect(await open(token)).toBe(200)
    for (const run of [false, true]) expect(await open(remoteTokens(dir).create({ sync: true, run }).token)).toBe(403)
  }, 15_000)

  test("a custom command run in the user's own app moves the chat up and is no question to answer", async () => {
    const { dir, token, sessionId, events, calls, daemon } = await boot("balanced", true, true)
    const headers = { "content-type": "application/json", authorization: `Bearer ${token}`, [LOCAL_KEY_HEADER]: readFileSync(path.join(dir, LOCAL_KEY_FILE), "utf8").trim() }
    const post = (route: string, body: unknown, extra: Record<string, string> = {}) => fetch(new URL(`/session/${sessionId}/${route}`, daemon.httpUrl!), { method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(body) })
    await post("prompt_async", { parts: [{ type: "text", text: "/hang" }] })
    await until(() => events.some((entry) => entry.type === "turn.started"))
    void post("command", { command: "init", arguments: "" }, { [AUTHOR_HEADER]: "person" }).catch(() => {})
    const queued = () => events.filter((entry) => entry.type === "queue.added")
    await until(() => queued().length === 2)
    expect(queued()[1]).not.toHaveProperty("program")
    expect(daemon.store.sessionSummary(sessionId)?.lastHumanAt).toBeNumber()
    await pause(QUICK_REPLY.waitMs + 500)
    expect(calls).toEqual([])
  }, 15_000)

  test("minimalist makes no call", async () => {
    const { client, sessionId, events, calls } = await boot("minimalist")
    await client.send({ type: "user.submit", sessionId, text: "/hang", attachments: [] })
    await until(() => events.some((entry) => entry.type === "turn.started"))
    await client.send({ type: "user.submit", sessionId, text: "how is it going?", attachments: [] })
    await pause(QUICK_REPLY.waitMs + 400)
    expect(calls).toEqual([])
  }, 15_000)
})
