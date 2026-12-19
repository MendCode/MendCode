import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { holdsDataDir, waitForHandover } from "../src/handover"

const dirs: string[] = []
const tempDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mend-handover-"))
  dirs.push(dir)
  return dir
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

/** A pid no process has: one past a process that already exited. */
async function deadPid() {
  const child = Bun.spawn(["true"])
  await child.exited
  return child.pid
}

describe("a daemon that is replacing another", () => {
  test("the old one holds the data directory only while the lock names it and it is alive", async () => {
    const dir = tempDir()
    expect(holdsDataDir(dir, process.pid)).toBe(false)
    writeFileSync(path.join(dir, "mendd.lock"), String(process.pid))
    expect(holdsDataDir(dir, process.pid)).toBe(true)
    // The lock taken by someone else (the replacement itself) is a release.
    expect(holdsDataDir(dir, process.pid + 1_000_000)).toBe(false)
    const gone = await deadPid()
    writeFileSync(path.join(dir, "mendd.lock"), String(gone))
    expect(holdsDataDir(dir, gone)).toBe(false)
  })

  test("the wait ends as soon as the old one lets go, and gives up after its limit while it does not", async () => {
    const dir = tempDir()
    writeFileSync(path.join(dir, "mendd.lock"), String(process.pid))
    const started = Date.now()
    setTimeout(() => rmSync(path.join(dir, "mendd.lock")), 120)
    expect(await waitForHandover(dir, process.pid, { pollMs: 5 })).toBe(true)
    expect(Date.now() - started).toBeGreaterThanOrEqual(100)
    expect(Date.now() - started).toBeLessThan(2_000)

    writeFileSync(path.join(dir, "mendd.lock"), String(process.pid))
    expect(await waitForHandover(dir, process.pid, { timeoutMs: 60, pollMs: 5 })).toBe(false)
  })
})
