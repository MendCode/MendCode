import { afterEach, expect, test } from "bun:test"
import { appHarness, cleanTemps, conversation, ids, tempDir } from "./session-ui-harness"
import type { SessionEvent } from "@mendcode/protocol"
import { planReviewReady } from "../src/ui/lazy-pages"

afterEach(cleanTemps)

// The page's module must not be loaded yet: when an earlier file of the same process did, the test runs again in a process of its own.
test("a plan that was already waiting when its chat is opened shows the full page, and no key answers it before the page is drawn", async () => {
  if (planReviewReady()) {
    const alone = Bun.spawnSync([process.execPath, "test", import.meta.path], { env: process.env })
    expect(alone.exitCode, alone.stderr.toString()).toBe(0)
    return
  }
  const requestId = ids("request")
  const turnId = ids("turn")
  const events: SessionEvent[] = []
  let opening = true
  const h = appHarness({ width: 100, height: 30, dataDir: tempDir(), events: {
    loadWindow: async () => ({ ok: true, window: { events, firstSeq: 1, lastSeq: events.length, sessionLastSeq: events.length, more: false } }),
    loadBefore: async () => ({ ok: true, window: { events: [], firstSeq: 1, lastSeq: 0, sessionLastSeq: events.length, more: false } }),
  } as never })
  const chat = conversation(h.sessionId, (event) => { if (opening) events.push(event) })
  chat.emit({ type: "turn.started", turnId, queueId: ids("queue") })
  chat.emit({ type: "server.request", turnId, requestId, title: "Review plan", detail: "", kind: "approval", planReview: { title: "Socket recovery", markdown: "# Socket recovery\n\nKeep queued work.", phase: "implementation", destination: "build" } })
  opening = false
  await h.app.start()
  h.app.render()
  await h.app.onKey("a")
  expect(h.sentOf("request.resolve")).toHaveLength(0)
  await Bun.sleep(30)
  h.app.render()
  expect(h.text().join("\n")).toContain("Plan review")
  expect(h.text().join("\n")).toContain("Keep queued work")
  await h.app.onKey("\r")
  expect(h.sentOf("request.resolve").at(-1)).toMatchObject({ decision: { kind: "plan_review", action: "apply" } })
})
