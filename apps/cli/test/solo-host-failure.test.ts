import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { hostDaemon, resetHostingForTests, type SoloHost } from "../src/solo"

const dirs: string[] = []
function options(start: () => Promise<SoloHost>, live: () => Promise<unknown> = async () => undefined) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "mend-host-fail-")))
  dirs.push(dir)
  return { dir, cwd: dir, localTransport: "unix", live, start }
}
afterEach(() => {
  resetHostingForTests()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("a terminal that cannot host the daemon", () => {
  test("a daemon module that failed to start never takes the terminal down: it asks for a detached daemon, and later starts do not retry the import", async () => {
    let starts = 0
    const failing = async () => { starts++; throw new ReferenceError("Cannot access 'a1' before initialization.") }
    const first = options(failing)
    expect(await hostDaemon(first)).toEqual({ detached: true })
    expect(readFileSync(path.join(first.dir, "logs", "daemon.stderr.log"), "utf8")).toContain("before initialization")
    expect(await hostDaemon(options(failing))).toEqual({ detached: true })
    expect(starts).toBe(1)
  })

  test("a store owned by another process attaches to it", async () => {
    const owned = async () => { throw new Error("[STORE]: data directory is owned by running process 3188") }
    expect(await hostDaemon(options(owned))).toEqual({ attach: true })
  })

  test("after a failed host, a daemon that is listening is attached to, not replaced", async () => {
    await hostDaemon(options(async () => { throw new Error("boom") }))
    expect(await hostDaemon(options(async () => { throw new Error("unused") }, async () => ({ up: true })))).toEqual({ attach: true })
  })
})
