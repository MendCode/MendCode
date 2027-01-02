import { describe, expect, test } from "bun:test"
import { connectPatiently, slowDaemonNote, isTransientConnectError } from "../src/connect-patiently"

function fakeClients(failures: Error[]) {
  const built: Array<{ closed: boolean }> = []
  const build = () => {
    const failure = failures[built.length]
    const client = { closed: false, connect: async () => { if (failure) throw failure }, close: () => void (client.closed = true) }
    built.push(client)
    return client
  }
  return { built, build }
}

test("a daemon that misses the handshake deadline while the computer is busy is asked again with a new client, not a crash", async () => {
  const { built, build } = fakeClients([new Error("[CLIENT]: [CLIENT]: no reply to hello within 15000 ms"), new Error("[CLIENT]: connection timeout")])
  const waits: number[] = []
  const client = await connectPatiently({ build, onWait: (attempt) => void waits.push(attempt), delayMs: () => 1 })
  expect(client).toBe(built[2]!)
  expect(waits).toEqual([1, 2])
  // The clients that failed are closed; the one that connected stays open.
  expect(built.map((entry) => entry.closed)).toEqual([true, true, false])
})

test("a refusal that waiting cannot fix (an older build, a wrong secret) fails at once", async () => {
  const refusal = new Error("[CLIENT]: daemon rejected hello: older build")
  const { built, build } = fakeClients([refusal])
  await expect(connectPatiently({ build, delayMs: () => 1 })).rejects.toBe(refusal)
  expect(built).toHaveLength(1)
  expect(isTransientConnectError(new Error("[CLIENT]: local daemon refused the endpoint secret"))).toBe(false)
})

test("a daemon that never answers still fails after the last attempt, with its own error", async () => {
  const timeout = new Error("[CLIENT]: no reply to hello within 15000 ms")
  const { built, build } = fakeClients(Array.from({ length: 10 }, () => timeout))
  await expect(connectPatiently({ build, attempts: 3, delayMs: () => 1 })).rejects.toBe(timeout)
  expect(built).toHaveLength(3)
})

test("a daemon that misses the first start deadline is waited for again; any other failure ends at once", async () => {
  const { startPatiently } = await import("../src/connect-patiently")
  let calls = 0
  const waits: number[] = []
  const up = await startPatiently({ start: async () => { if (++calls < 3) throw new Error("[CLI]: daemon did not start within 5000 ms (dir /x)"); return "up" }, onWait: (attempt) => void waits.push(attempt) })
  expect([up, calls, waits]).toEqual(["up", 3, [1, 2]])
  calls = 0
  const other = new Error("[CLI]: local daemon endpoint not published")
  await expect(startPatiently({ start: async () => { calls++; throw other } })).rejects.toBe(other)
  expect(calls).toBe(1)
  calls = 0
  await expect(startPatiently({ start: async () => { calls++; throw new Error("[CLI]: daemon did not start within 5000 ms") } })).rejects.toThrow("did not start")
  expect(calls).toBe(3)
})

test("the start failure is one readable line with where to look, without the error's source frame", async () => {
  const { startFailureMessage } = await import("../src/connect-patiently")
  const message = startFailureMessage(new Error("[CLI]: daemon did not start within 5000 ms (dir /d)"), "/d")
  expect(message).toBe("error: daemon did not start within 5000 ms (dir /d)\nThe daemon's own output is in /d/logs (mendcode daemon logs); run mendcode again to retry.\n")
  expect(startFailureMessage(new Error("[CLIENT]: nope"), "/d")).toBe("error: nope\n")
})

describe("what the start says while it waits", () => {
  const sink = (isTTY: boolean) => {
    const written: string[] = []
    return { written, stream: { isTTY, rows: 40, write: (text: string) => void written.push(text) } }
  }

  test("after /restart the previous frame is still on screen: the note goes on its last row with the cursor put back, never as a raw stderr line", async () => {
    const { startNoteWriter } = await import("../src/connect-patiently")
    const out = sink(true)
    const err = sink(true)
    const note = startNoteWriter({ handingOver: true, out: out.stream, err: err.stream })
    note.say("the daemon is slow to start; still waiting…")
    expect(err.written).toEqual([])
    expect(out.written).toHaveLength(1)
    const written = out.written[0]!
    // Saved cursor, row 40 column 1, line cleared, text, cursor restored: nothing scrolls and no newline lands in the frame.
    expect(written.startsWith("\x1b7\x1b[40;1H\x1b[2K")).toBe(true)
    expect(written.endsWith("\x1b8")).toBe(true)
    expect(written).toContain("the daemon is slow to start; still waiting…")
    expect(written).not.toContain("\n")
    expect(written).not.toContain("mendcode:")
    // An error after that is read on the shell's screen: the frame is left first, once, and later lines go to stderr.
    note.leave()
    note.leave()
    expect(out.written.slice(1)).toEqual(["\x1b[?25h\x1b[?1049l"])
    note.say("late")
    expect(err.written).toEqual(["mendcode: late\n"])
  })

  test("a normal start, or output that is not a terminal, keeps the plain stderr line and leaves the screen alone", async () => {
    const { startNoteWriter } = await import("../src/connect-patiently")
    for (const [handingOver, isTTY] of [[false, true], [true, false]] as const) {
      const out = sink(isTTY)
      const err = sink(isTTY)
      const note = startNoteWriter({ handingOver, out: out.stream, err: err.stream })
      note.say("the daemon is slow to start; still waiting…")
      note.leave()
      expect(out.written).toEqual([])
      expect(err.written).toEqual(["mendcode: the daemon is slow to start; still waiting…\n"])
    }
  })

  test("the terminal's start writes no raw line while a restarted terminal's frame is on screen: every wait goes through the note", async () => {
    const source = await Bun.file(new URL("../src/main.ts", import.meta.url)).text()
    const start = source.indexOf("async function connect(")
    const end = source.indexOf("let { client, socketPath } = await connectOrExit()")
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const connecting = source.slice(start, end)
    expect(connecting).toContain("startNote.say(")
    // The only stderr writes are the fatal ones, after the frame was left.
    const leaveAt = connecting.indexOf("startNote.leave()")
    expect(leaveAt).toBeGreaterThan(0)
    expect(connecting.slice(0, leaveAt)).not.toContain("process.stderr.write(")
  })
})

test("a note longer than the terminal is cut to its row, so it never wraps and scrolls the frame that is on screen", async () => {
  const { startNoteWriter } = await import("../src/connect-patiently")
  const written: string[] = []
  const stream = { isTTY: true, rows: 10, columns: 30, write: (text: string) => void written.push(text) }
  startNoteWriter({ handingOver: true, out: stream, err: stream }).say("the daemon did not answer (no reply to hello within 15 s);\ntrying again")
  const text = written[0]!.replace(/\x1b(?:[78]|\[[\d;]*[A-Za-z])/g, "")
  expect(text.length).toBeLessThan(30)
  expect(text).toStartWith(" the daemon did not answer")
  expect(text).not.toContain("\n")
})

test("a daemon that does not answer is named with what was read of it, never with a guess about the computer's memory", () => {
  expect(slowDaemonNote({ pid: 42, nice: 15 })).toBe("the daemon (process 42) runs at low priority (nice 15) and is slow to answer; still trying…")
  expect(slowDaemonNote({ pid: 42, nice: 0 })).toBe("the daemon (process 42) is busy and has not answered yet; still trying…")
  expect(slowDaemonNote(undefined)).not.toContain("memory")
})
