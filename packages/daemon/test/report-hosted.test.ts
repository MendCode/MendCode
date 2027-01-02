import { afterEach, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { openStore } from "@mendcode/store"
import type { SessionId } from "@mendcode/protocol"
import { hostedReport } from "../src/report-hosted"
import { buildReport } from "../src/report-host"

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function seeded() {
  const dir = mkdtempSync(path.join(tmpdir(), "mc-report-"))
  dirs.push(dir)
  const store = openStore({ dir })
  for (let at = 0; at < 3; at++) {
    const id = `ses_01REPQRT0000000${at}` as SessionId
    store.createSession({ id, directory: dir, title: `Chat ${at}` })
    store.sessionSink.append({ type: "usage.recorded", sessionId: id, turnId: `trn_01REPQRT0000000${at}`, provider: "acme", model: "big", input: 40_000, output: 100, reasoning: 0, cacheRead: 0, cacheWrite: 0 } as never)
  }
  return { dir, store }
}
const day = new Date().toISOString().slice(0, 10)
const range = { from: "2020-01-01", to: "2099-01-01" }

test("a report from its own process says what the daemon's own reading says, while the daemon holds the database", async () => {
  const { dir, store } = seeded()
  try {
    const now = Date.now()
    const usage = { kind: "usage" as const, dir, now, defaultDirectory: dir, query: range, today: day }
    const waste = { kind: "waste" as const, dir, now, defaultDirectory: dir, query: range, features: { idle_compact: false, wait_cache: false } }
    const price = { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.25 }
    const asked: Array<[string, string]> = []
    const tariffs = (models: Array<[string, string]>) => {
      asked.push(...models)
      return { prices: models.map(([provider, model]) => [provider, model, price] as [string, string, never]), types: [["acme", "openai"]] as Array<[string, string]> }
    }
    // Asked together: different reports do not wait for each other.
    const [far, wasted, storage] = await Promise.all([hostedReport(usage), hostedReport(waste, tariffs), hostedReport({ kind: "storage", dir, now })])
    const none = async () => ({ prices: [], types: [] })
    expect(far).toEqual(JSON.parse(JSON.stringify(await buildReport(store, usage, none))))
    expect(wasted).toEqual(JSON.parse(JSON.stringify(await buildReport(store, waste, async (models) => tariffs(models)))))
    expect(storage).toMatchObject({ sessions: 3 })
    expect(asked).toContainEqual(["acme", "big"])
    // The writer still writes, and the reader left no lock behind.
    store.createSession({ id: "ses_01REPQRT00000009" as SessionId, directory: dir, title: "After" })
    expect(store.storageReport().sessions).toBe(4)
    expect(readdirSync(dir).filter((name) => name.startsWith("mendd.lock"))).toEqual(["mendd.lock"])
  } finally { store.close() }
})

test("a store opened to read changes nothing on disk", () => {
  const { dir, store } = seeded()
  store.close()
  const file = path.join(dir, "mendd.db")
  const before = [statSync(file).size, statSync(file).mtimeMs]
  const reader = openStore({ dir, reader: true })
  reader.renameSession("ses_01REPQRT00000000" as SessionId, "Changed")
  expect(reader.listSessions().map((row) => row.title).sort()).toEqual(["Chat 0", "Chat 1", "Chat 2"])
  reader.close()
  expect([statSync(file).size, statSync(file).mtimeMs]).toEqual(before)
})

test("a report that cannot be read is an error, never a wait without end", async () => {
  const missing = path.join(tmpdir(), `mc-report-missing-${process.pid}`)
  await expect(hostedReport({ kind: "storage", dir: missing, now: 0 })).rejects.toThrow()
  expect(existsSync(missing)).toBe(false)
})

test("different reports asked at once take a few processes, and a flood is refused", async () => {
  let now = 0, most = 0
  const held: Array<() => void> = []
  const read = () => new Promise<null>((resolve) => { most = Math.max(most, ++now); held.push(() => { now--; resolve(null) }) })
  const asked = Array.from({ length: 40 }, (_, n) => hostedReport({ kind: "stats", dir: "x", now: 0, sessionId: `flood-${n}` }, undefined, read).then(() => "read", (error: Error) => error.message))
  let done = false
  const all = Promise.all(asked).then((answers) => { done = true; return answers })
  while (!done) { held.shift()?.(); await Bun.sleep(0) }
  const answers = await all
  expect(most).toBe(2)
  expect(answers.filter((answer) => answer === "read")).toHaveLength(34)
  expect(answers.filter((answer) => answer.includes("too many reports"))).toHaveLength(6)
})

test("a report reads the database as it was when it started reading", () => {
  const { dir, store } = seeded()
  try {
    const reader = openStore({ dir, reader: true })
    expect(reader.listSessions()).toHaveLength(3)
    store.createSession({ id: "ses_01REPQRT00000009" as SessionId, directory: dir, title: "After" })
    expect(reader.listSessions()).toHaveLength(3)
    reader.close()
  } finally { store.close() }
})
