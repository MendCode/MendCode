import { afterAll, expect, test } from "bun:test"
import type { PrReviewDashboard, SessionEvent, SessionId, SessionSummary } from "@mendcode/protocol"
import type { WindowReply } from "@mendcode/client"
import { appHarness, cleanTemps, conversation, ids, NOW } from "./session-ui-harness"

afterAll(cleanTemps)

const directory = "/work/app"

function chatLog(title: string) {
  const sessionId = ids("session")
  const events: SessionEvent[] = []
  conversation(sessionId, (event) => events.push(event)).exchange(`${title} question`, `${title} answer`)
  return { sessionId, title, events }
}

const job = (number: number, title: string, sessionId?: SessionId) => ({
  id: `job-${number}`, provider: "github" as const, repo: "acme/shop", number, title, url: `https://github.com/acme/shop/pull/${number}`, reviewer: "global", scope: "global" as const,
  trigger: "synchronize", state: "done" as const, coverage: "full" as const, base: "a".repeat(40), head: "b".repeat(40), attempts: 1, createdAt: NOW - 60_000, updatedAt: NOW - number,
  findings: { confirmed: 0, plausible: 0, candidates: 0, resolved: 0 }, tokens: { input: 0, output: 0 }, ...(sessionId ? { sessionId } : {}),
})

async function terminal() {
  const [a, b] = [chatLog("alpha"), chatLog("beta")]
  const chats = [a, b]
  const dashboard = {
    updatedAt: NOW, watches: [], reviewers: [], jobs: [job(1, "First change"), job(2, "Second change", b.sessionId)],
    metrics: { running: 0, queued: 0, waiting: 0, done24h: 2, failed24h: 0, tokens24h: { input: 0, output: 0, cached: 0 }, concurrency: 2 },
  } as unknown as PrReviewDashboard
  const sessions = () => chats.map((chat) => ({ sessionId: chat.sessionId, title: chat.title, directory, createdAt: NOW, updatedAt: NOW, lastSeq: chat.events.at(-1)!.seq, state: "idle" })) as unknown as SessionSummary[]
  const h = appHarness({
    width: 140, height: 34, mode: "balanced", directory, tuiControl: true, sessionId: a.sessionId,
    reply: (command) => {
      if (command.type === "session.list") return { ok: true, result: { sessions: sessions() } }
      if (command.type === "session.get") return { ok: true, result: { session: sessions().find((entry) => entry.sessionId === command.sessionId), entries: [] } }
      if (command.type === "pr.review") return { ok: true, result: { dashboard } }
      return undefined
    },
    events: {
      loadWindow: async (id) => {
        const { events } = chats.find((chat) => chat.sessionId === id)!
        const last = events.at(-1)!.seq
        return { ok: true, window: { events, firstSeq: events[0]!.seq, lastSeq: last, sessionLastSeq: last, more: false } } as WindowReply
      },
    },
  })
  h.app.applySettings({ onboarded: true, reducedMotion: true, tier: "balanced", features: { pr_review: true } })
  await h.app.start()
  await Bun.sleep(20)
  const screen = () => h.frames.at(-1)!.map((line) => line.map((span) => span.text).join("")).join("\n")
  const switchTo = async (target: { sessionId: SessionId }) => {
    await h.app.onGlobal({ type: "tui.control.request", directory, requestID: ids("command"), request: { path: "/tui/publish", body: { type: "tui.session.select", properties: { sessionID: target.sessionId } } }, gseq: 0, at: NOW } as never)
    await Bun.sleep(60)
  }
  const press = async (...keys: string[]) => { for (const key of keys) await h.app.onKey(key); await Bun.sleep(30) }
  const openReviews = async () => { await press(..."/reviews", "\r"); await Bun.sleep(60) }
  return { a, b, screen, switchTo, press, openReviews }
}

test("the Reviews page is there again, on the same filter, after switching to another chat and back", async () => {
  const { a, b, screen, switchTo, press, openReviews } = await terminal()
  await openReviews()
  expect(screen()).toContain("Pull requests · 2")
  await press("/", ..."Second", "\r")
  expect(screen()).not.toContain("#1 First")
  await switchTo(b)
  expect(screen()).toContain("beta answer")
  expect(screen()).not.toContain("Pull requests")
  await switchTo(a)
  expect(screen()).toContain("Pull requests")
  expect(screen()).toContain("#2 Second")
  expect(screen()).not.toContain("#1 First")
})

test("a page that was closed stays closed, in the chat it was opened in and in the others", async () => {
  const { a, b, screen, switchTo, press, openReviews } = await terminal()
  await openReviews()
  await switchTo(b)
  await switchTo(a)
  expect(screen()).toContain("Pull requests")
  await press("q")
  if (screen().includes("Pull requests")) await press("\x1b")
  expect(screen()).toContain("alpha answer")
  await switchTo(b)
  expect(screen()).toContain("beta answer")
  await switchTo(a)
  expect(screen()).toContain("alpha answer")
  expect(screen()).not.toContain("Pull requests")
})

test("a chat opened from its row shows the chat, also when it was left with the page open, and the page waits where it was", async () => {
  const { a, b, screen, switchTo, press, openReviews } = await terminal()
  await switchTo(b)
  await openReviews()
  await switchTo(a)
  await openReviews()
  await press("/", ..."Second", "\r")
  await press("s")
  await Bun.sleep(60)
  expect(screen()).toContain("beta answer")
  expect(screen()).not.toContain("Pull requests")
  await switchTo(a)
  expect(screen()).toContain("#2 Second")
})
