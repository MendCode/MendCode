import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { awaitDaemon, watchParent } from "../src/headless-guard"

const temps: string[] = []
afterEach(() => { for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true }) })

describe("a headless wait whose parent dies", () => {
  test("ends once the parent pid changes, and only then", async () => {
    let parent = 4242
    let orphaned = 0
    const stop = watchParent({ onOrphan: () => orphaned++, intervalMs: 5, parentPid: () => parent })
    await Bun.sleep(30)
    expect(orphaned).toBe(0)
    parent = 1
    await Bun.sleep(30)
    expect(orphaned).toBe(1)
    stop()
  })

  test("a process started by init or a service manager is not watched", async () => {
    let orphaned = 0
    watchParent({ onOrphan: () => orphaned++, intervalMs: 5, parentPid: () => 1 })
    await Bun.sleep(30)
    expect(orphaned).toBe(0)
  })

  // Windows does not give an orphan a new parent; there the watch never fires.
  test.skipIf(process.platform === "win32")("a real child whose shell is killed notices it and ends", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mendcode-orphan-"))
    temps.push(dir)
    const marker = path.join(dir, "orphaned")
    const script = path.join(dir, "child.ts")
    await Bun.write(script, `import { watchParent } from ${JSON.stringify(path.resolve(import.meta.dir, "../src/headless-guard.ts"))}
watchParent({ intervalMs: 20, onOrphan: async () => { await Bun.write(${JSON.stringify(marker)}, "1"); process.exit(129) } })
setInterval(() => {}, 1000)
`)
    // The shell starts the child in the background and waits; killing the shell leaves the child orphaned.
    const shell = Bun.spawn(["/bin/sh", "-c", `"${process.execPath}" "${script}" & echo $!; wait`], { stdout: "pipe", stderr: "ignore" })
    const reader = shell.stdout.getReader()
    const childPid = Number(new TextDecoder().decode((await reader.read()).value).trim())
    expect(childPid).toBeGreaterThan(1)
    const alive = () => { try { process.kill(childPid, 0); return true } catch { return false } }
    /** Set once the child is seen gone: its pid may be reused by another process, which must never be signalled. */
    let gone = false
    try {
      await Bun.sleep(200)
      expect(existsSync(marker)).toBe(false)
      // Only the shell this test spawned, through its own handle.
      shell.kill("SIGKILL")
      for (let waited = 0; !existsSync(marker) && waited < 5_000; waited += 20) await Bun.sleep(20)
      expect(existsSync(marker)).toBe(true)
      for (let waited = 0; alive() && waited < 2_000; waited += 20) await Bun.sleep(20)
      gone = !alive()
      expect(gone).toBe(true)
    } finally {
      // A child that did not end is still this test's own process (its pid was read from the shell that started it).
      if (!gone && alive()) process.kill(childPid, "SIGKILL")
    }
  }, 15_000)
})

describe("a headless wait whose daemon went away", () => {
  test("never starts one: it takes a daemon someone else started", async () => {
    let calls = 0
    const up = await awaitDaemon({ live: async () => (++calls >= 3 ? { socketPath: "s" } : undefined), pollMs: 1 })
    expect(up).toEqual({ socketPath: "s" })
    expect(calls).toBe(3)
  })

  test("gives up after its time when none comes back", async () => {
    let clock = 0
    const up = await awaitDaemon({ live: async () => undefined, timeoutMs: 100, pollMs: 40, now: () => clock, sleep: async (ms) => { clock += ms } })
    expect(up).toBeUndefined()
    expect(clock).toBeGreaterThanOrEqual(100)
  })
})
