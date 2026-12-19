import { afterEach, expect, test } from "bun:test"
import { hubAwayLine, hubAwayOf } from "../src/view/hub-away"
import { renderQueuePanel } from "../src/view/queue-panel"
import { b51Harness } from "./b51-harness"
import { cleanTemps, NOW } from "./session-ui-harness"

afterEach(cleanTemps)

/** The daemon's push for a copy of a hub chat; `hubAway` is when the link to the hub went down, left out while it answers. */
const activity = (h: ReturnType<typeof b51Harness>, hubAway?: number) => h.app.onGlobal({ type: "session.activity", gseq: 5, at: NOW, sessionId: h.sessionId, directory: "/work/queue", title: "Hub chat", state: "generating", updatedAt: NOW, hub: "vps", ...(hubAway ? { hubAway } : {}) } as never)
const screen = (h: ReturnType<typeof b51Harness>) => h.text().join("\n")

test("a hub chat whose hub is away says so over the prompt and in the queue box, and its working line is marked last seen", () => {
  const h = b51Harness(120, 30, "after-tools")
  activity(h)
  expect(screen(h)).not.toContain("offline")
  activity(h, new Date(2026, 11, 10, 1, 33).getTime())
  const shown = screen(h)
  expect(shown).toContain("vps offline since")
  expect(shown).toContain("retrying")
  expect(shown).toContain("hub offline · sends on reconnect")
  expect(shown).toContain("last seen working · vps offline")
  // Back: all of it goes.
  activity(h)
  expect(screen(h)).not.toContain("offline")
  expect(screen(h)).not.toContain("last seen working")
})

test("an idle hub chat whose hub is away is not shown as last seen working, and a hidden activity row stays hidden", async () => {
  const away = new Date(2026, 11, 10, 1, 33).getTime()
  const hidden = b51Harness(120, 30, "after-tools")
  await hidden.type("/activity off\r")
  activity(hidden, away)
  expect(screen(hidden)).toContain("vps offline since")
  expect(screen(hidden)).not.toContain("last seen working")

  const idle = b51Harness(120, 30, "after-tools")
  idle.chat.emit({ type: "turn.completed", turnId: idle.turnId })
  idle.chat.emit({ type: "foreground.state", state: "idle" })
  activity(idle, away)
  expect(screen(idle)).toContain("vps offline since")
  expect(screen(idle)).not.toContain("last seen working")
})

test("send now on a hub chat that is away is kept: the screen says it will go when the hub is back, once", async () => {
  const h = b51Harness(120, 30, "after-tools", false, { ok: true, result: { held: true } })
  activity(h, NOW)
  await h.app.onKey("\x13")
  expect(h.sentOf("queue.promote")).toHaveLength(1)
  expect(screen(h)).toContain("will send when it is back")
  expect(screen(h).split("will send when it is back").length - 1).toBe(1)
})

test("a failed send now on a hub chat that is away shows the hub's message", async () => {
  const h = b51Harness(120, 30, "after-tools", false, { ok: false, error: { code: "forbidden", message: "[SYNC]: vps is not connected, so this change to the queue cannot run there now" } })
  activity(h, NOW)
  await h.app.onKey("\x13")
  expect(screen(h)).toContain("vps is not connected")
})

test("the helpers name the hub only for a hub chat that is away", () => {
  const sessions = [{ sessionId: "a", hub: "vps", hubAway: 5 }, { sessionId: "b", hub: "vps" }, { sessionId: "c" }]
  expect(hubAwayOf(sessions, "a")).toEqual({ hub: "vps", since: 5 })
  expect(hubAwayOf(sessions, "b")).toBeUndefined()
  expect(hubAwayOf(sessions, "c")).toBeUndefined()
  expect(hubAwayLine({ hub: "vps", since: 0 })).toBe("vps offline · retrying · what runs there is last seen, not live")
  const panel = renderQueuePanel({ width: 100, previews: ["one"], held: false, paused: false, away: true })
  expect(panel.rows.map((row) => row.map((span) => span.text).join("")).join("\n")).toContain("hub offline · sends on reconnect")
})
