import { afterEach, expect, test } from "bun:test"
import type { CommandReply, SessionSummary } from "@mendcode/protocol"
import { appHarness, cleanTemps, ids, NOW } from "./session-ui-harness"

afterEach(cleanTemps)
const reply = (result: unknown) => ({ ok: true, result }) as unknown as CommandReply
const LINK = "https://example.com/reports/42"
const TEXT = `The nightly import finished with three rows to look at by hand ${"and more to read ".repeat(8)}before Friday`

async function inbox(options: { width?: number } = {}) {
  const [open, owner, child] = [ids("session"), ids("session"), ids("session")]
  const chat = (sessionId: string, title: string, extra: Partial<SessionSummary> = {}) => ({ sessionId, title, directory: "/work/app", createdAt: NOW, updatedAt: NOW, lastSeq: 4, state: "idle", queued: 0, ...extra }) as SessionSummary
  const h = appHarness({ width: options.width ?? 140, height: 40, sessionId: open, directory: "/work/app", reply: (command) => {
    if (command.type === "session.list" && command.state === "waiting") return reply({ sessions: command.roots === false ? [chat(child, "Child", { parentId: owner, pending: "May I delete it?", pendingKind: "question" } as never)] : [] })
    if (command.type === "session.list") return reply({ sessions: [chat(open, "Open"), chat(owner, "Owner")] })
    if (command.type === "needs-you.list") return reply({ items: [{ id: "n1", sessionId: owner, text: TEXT, link: LINK, createdAt: NOW }] })
    if (command.type === "needs-you.dismiss") return reply({ dismissed: true })
    return undefined
  } })
  await h.type("/needs-you\r")
  await Bun.sleep(30)
  const screen = () => { h.app.render(); return h.text().join("\n") }
  return { ...h, owner, screen }
}

test("a sub-agent that waits for an answer is in Needs you", async () => {
  const h = await inbox()
  expect(h.screen()).toContain("May I delete it?")
})

for (const width of [180, 70]) test(`a notice opened at ${width} columns can still be read whole, link included`, async () => {
  const h = await inbox({ width })
  await h.app.onKey("\x1b[B")
  if (width === 180) expect(h.screen()).toContain(LINK)
  await h.app.onKey("\r")
  await Bun.sleep(5)
  expect(h.app.sessionId).toBe(h.owner)
  expect(h.sentOf("needs-you.dismiss")).toEqual([expect.objectContaining({ noticeId: "n1" })])
  await h.app.onKey("\x1bOS")
  const page = h.screen()
  expect(page).toContain(LINK)
  expect(page).toContain("before Friday")
})
