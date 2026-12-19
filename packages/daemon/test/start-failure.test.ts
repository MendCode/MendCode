import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createFauxEngine } from "@mendcode/engine-faux"
import { startDaemon, type DaemonOptions } from "../src"

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function tempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), "mendd-start-fail-"))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** Starts a daemon expected to fail; returns what it threw and every line it logged. */
async function failedStart(options: Partial<DaemonOptions> & { dir: string }) {
  const logged: string[] = []
  const error = await startDaemon({
    socketPath: path.join(options.dir, "mendd.sock"),
    engine: ({ clock }) => createFauxEngine({ clock, deltaMs: 1 }),
    idleExitMs: 60_000,
    log: (level, message) => void logged.push(`${level} ${message}`),
    ...options,
  }).then((daemon) => { cleanups.push(() => daemon.stop()); return undefined }, (thrown: unknown) => thrown as Error)
  return { error, logged }
}

/** A daemon that starts over `dir` once the failed one let go of it. */
async function startsAgain(dir: string) {
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "mendd.sock"), engine: ({ clock }) => createFauxEngine({ clock, deltaMs: 1 }), log: () => {} })
  cleanups.push(() => daemon.stop())
  return daemon
}

describe("a daemon whose start fails reports its own error", () => {
  test("a data directory the store cannot open: the store's error, and nothing about stopping", async () => {
    const parent = tempDir()
    const dir = path.join(parent, "not-a-dir")
    writeFileSync(dir, "a file where the data directory should be")
    const { error, logged } = await failedStart({ dir })
    expect(error).toBeInstanceOf(Error)
    expect(error!.message).not.toContain("before initialization")
    expect(logged.join("\n")).not.toContain("before initialization")
  })

  test("a data directory another daemon holds: the lock's error, and the running daemon keeps its socket", async () => {
    const dir = tempDir()
    const running = await startsAgain(dir)
    const { error, logged } = await failedStart({ dir, socketPath: path.join(dir, "second.sock") })
    expect(error).toBeInstanceOf(Error)
    expect(error!.message).not.toContain("before initialization")
    expect(logged.join("\n")).not.toContain("before initialization")
    expect(existsSync(running.socketPath)).toBe(true)
  })

  test("an engine that throws part-way through start: its error, and the data directory is free again", async () => {
    const dir = tempDir()
    const { error, logged } = await failedStart({ dir, engine: () => { throw new Error("engine could not load") } })
    expect(error?.message).toBe("engine could not load")
    expect(logged.join("\n")).not.toContain("before initialization")
    const again = await startsAgain(dir)
    expect(again.connections()).toBe(0)
  })

  test("a remote port in use once the socket listens: the listen error, the socket is removed and the directory is free again", async () => {
    const dir = tempDir()
    const busy = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } })
    cleanups.push(() => busy.stop(true))
    const { error, logged } = await failedStart({ dir, listen: `127.0.0.1:${busy.port}` })
    expect(error).toBeInstanceOf(Error)
    expect(error!.message).not.toContain("before initialization")
    expect(error!.message).toContain("listen")
    expect(logged.join("\n")).not.toContain("before initialization")
    expect(existsSync(path.join(dir, "mendd.sock"))).toBe(false)
    const again = await startsAgain(dir)
    expect(again.connections()).toBe(0)
  })
})
