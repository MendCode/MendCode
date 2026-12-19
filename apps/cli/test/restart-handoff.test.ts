import { afterAll, describe, expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import type { EventsWindow, SessionEvent } from "@mendcode/protocol"
import type { WindowReply } from "@mendcode/client"
import { createBuildCheck, encodeRelaunchView, readRelaunchView, type RelaunchView } from "../src/relaunch"
import { appHarness, cleanTemps, conversation, ids, plain } from "./session-ui-harness"

afterAll(cleanTemps)

const settle = () => Bun.sleep(2)
const pageUp = "\x1b[5~"
const directory = "/work/app"

function chatLog(exchanges: number) {
  const sessionId = ids("session")
  const events: SessionEvent[] = []
  const chat = conversation(sessionId, (event) => events.push(event))
  for (let n = 1; n <= exchanges; n++) chat.exchange(`question ${n}`, `answer ${n}`)
  return { sessionId, events }
}
type ChatLog = ReturnType<typeof chatLog>

const window = (events: SessionEvent[], more: boolean, sessionLastSeq: number, bounds: Partial<EventsWindow> = {}): WindowReply =>
  ({ ok: true, window: { events, firstSeq: events[0]?.seq ?? 0, lastSeq: events.at(-1)?.seq ?? 0, sessionLastSeq, more, ...bounds } })

/** A terminal on `log`, as main.ts opens one: windows of 200 events, older pages of 200. `reopened`: the view a replaced terminal handed over. */
function terminal(log: ChatLog, reopened?: RelaunchView) {
  const windows: string[] = []
  const h = appHarness({
    width: 120, height: 30, mode: "balanced", directory, sessionId: log.sessionId,
    ...(reopened ? { reopened } : {}),
    events: {
      loadWindow: async (id) => {
        windows.push(id)
        return window(log.events.slice(-200), log.events.length > 200, log.events.at(-1)!.seq)
      },
      loadBefore: async (_id, seq) => {
        const older = log.events.filter((event) => event.seq < seq)
        return window(older.slice(-200), older.length > 200, log.events.at(-1)!.seq)
      },
      loadAfter: async (_id, seq, limit) => {
        const newer = log.events.filter((event) => event.seq > seq).slice(0, limit)
        return window(newer, false, log.events.at(-1)!.seq, newer.length ? {} : { firstSeq: seq, lastSeq: seq })
      },
    },
  })
  /** The transcript's rows, without the sidebar and the prompt area. */
  const chatRows = (rows = h.text()) => rows.slice(0, 20).map((row) => row.slice(32).trimEnd())
  return { ...h, windows, chatRows }
}

/** The view a scrolled terminal hands over, through the environment as main.ts passes it. */
async function scrolledAway(log: ChatLog, pages: number) {
  const old = terminal(log)
  await old.app.start()
  await settle()
  for (let n = 0; n < pages; n++) await old.type(pageUp)
  await settle()
  old.app.render()
  const view = readRelaunchView(encodeRelaunchView(log.sessionId, old.app.relaunchView()), log.sessionId)
  return { rows: old.chatRows(), view }
}

describe("/restart hands the chat's view to the new process", () => {
  test("a reader scrolled within the opening window lands on the same rows, already in the new process's first frame", async () => {
    const log = chatLog(120)
    const { rows, view } = await scrolledAway(log, 2)
    expect(view?.scroll.follow).toBe(false)
    const next = terminal(log, view)
    await next.app.start()
    await settle()
    next.app.render()
    expect(next.chatRows()).toEqual(rows)
    // The first frame with history in it is already there: no frame at the bottom before the jump.
    const first = next.frames.find((frame) => next.chatRows(frame.map(plain)).some((row) => /question|answer/.test(row)))
    expect(next.chatRows(first!.map(plain))).toEqual(rows)
    expect(next.windows).toEqual([log.sessionId])
  })

  test("a reader far above the opening window gets the pages back to that row read, and lands there", async () => {
    const log = chatLog(200)
    const { rows, view } = await scrolledAway(log, 30)
    expect(rows.join("\n")).not.toContain("answer 200")
    const next = terminal(log, view)
    await next.app.start()
    await settle()
    next.app.render()
    expect(next.chatRows()).toEqual(rows)
  })

  test("a reader at the bottom opens at the bottom", async () => {
    const log = chatLog(60)
    const { view } = await scrolledAway(log, 0)
    expect(view).toEqual({ scroll: { follow: true }, height: expect.any(Number) })
    const next = terminal(log, view)
    await next.app.start()
    await settle()
    next.app.render()
    expect(next.text().join("\n")).toContain("answer 60")
  })
})

describe("the handed-over view as the environment carries it", () => {
  const view: RelaunchView = { scroll: { follow: false, offset: 40, unseen: 3, anchor: { itemId: "itm_1" as never, row: 2, screenRow: 5 } }, height: 31 }

  test("reads back what was written, for the same session only", () => {
    expect(readRelaunchView(encodeRelaunchView("ses_a", view), "ses_a")).toEqual(view)
    // A restart that fell back to another chat (the old one was gone) opens that chat at its bottom.
    expect(readRelaunchView(encodeRelaunchView("ses_a", view), "ses_b")).toBeUndefined()
  })

  test("anything unreadable or malformed is no view at all, never an error", () => {
    for (const raw of [undefined, "", "{", "null", "[]", JSON.stringify({ sessionId: "ses_a" }), JSON.stringify({ sessionId: "ses_a", scroll: { follow: false, offset: -1, unseen: 0 } }), JSON.stringify({ sessionId: "ses_a", scroll: { follow: "no" } })]) {
      expect(readRelaunchView(raw, "ses_a")).toBeUndefined()
    }
    // A broken anchor is dropped; the offset still places the reader.
    expect(readRelaunchView(JSON.stringify({ sessionId: "ses_a", scroll: { follow: false, offset: 9, unseen: 0, anchor: { itemId: 4 } }, height: 0 }), "ses_a")).toEqual({ scroll: { follow: false, offset: 9, unseen: 0 } })
  })
})

describe("the new build is run once before /restart tears anything down", () => {
  /** A stand-in for the `--version` run: exits with `code` when told to, or fails to spawn. */
  function fakeRun() {
    const runs: EventEmitter[] = []
    return { runs, run: () => { const child = new EventEmitter(); runs.push(child); return child as never } }
  }

  test("a build that exits cleanly is ok, once per install; another install is run again", async () => {
    let stamp = "a"
    const { runs, run } = fakeRun()
    const check = createBuildCheck({ stamp: () => stamp, run })
    const first = check()
    runs[0]!.emit("exit", 0)
    expect(await first).toBe("ok")
    expect(await check()).toBe("ok")
    expect(runs).toHaveLength(1)
    stamp = "b"
    const second = check()
    runs[1]!.emit("exit", 0)
    expect(await second).toBe("ok")
    expect(runs).toHaveLength(2)
  })

  test("a build that fails, is killed or cannot be spawned is refused; a missing file is said as such", async () => {
    const { runs, run } = fakeRun()
    let stamp: string | undefined = "a"
    const check = createBuildCheck({ stamp: () => stamp, run })
    const failed = check()
    runs[0]!.emit("exit", 1)
    expect(await failed).toBe("failed")
    stamp = "killed"
    const killed = check()
    runs[1]!.emit("exit", null)
    expect(await killed).toBe("failed")
    stamp = "c"
    const errored = check()
    runs[2]!.emit("error", new Error("EACCES"))
    expect(await errored).toBe("failed")
    expect(await createBuildCheck({ stamp: () => "d", run: () => undefined })()).toBe("failed")
    stamp = undefined
    expect(await check()).toBe("missing")
  })

  test("a first run still going is slow, and asking again waits for the same run", async () => {
    const { runs, run } = fakeRun()
    const check = createBuildCheck({ stamp: () => "a", run })
    expect(await check(5)).toBe("slow")
    const again = check(1_000)
    runs[0]!.emit("exit", 0)
    expect(await again).toBe("ok")
    expect(runs).toHaveLength(1)
  })
})
