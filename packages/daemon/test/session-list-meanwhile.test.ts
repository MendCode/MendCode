import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import { createFauxEngine } from "@mendcode/engine-faux"
import type { SessionId, SessionSummary } from "@mendcode/protocol"
import { openStore } from "@mendcode/store"
import { startDaemon } from "../src"

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const sid = (n: number) => `ses_01MEANWHZ000${String(n).padStart(4, "0")}` as SessionId

test("a list put together in turns does not carry what was deleted, set aside or renamed meanwhile", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mendd-list-meanwhile-"))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  let at = Date.now() - 1_000_000
  const seed = openStore({ dir, now: () => at++ })
  for (let n = 0; n < 500; n++) seed.createSession({ id: sid(n), directory: dir, title: `Chat ${n}` })
  seed.close()
  const socketPath = path.join(dir, "mendd.sock")
  const daemon = await startDaemon({ dir, socketPath, engine: ({ clock }) => createFauxEngine({ clock, deltaMs: 1 }) })
  cleanups.push(() => daemon.stop())
  const open = async () => {
    const client = createClient({ socketPath, name: "test", reconnect: false })
    cleanups.push(() => client.close())
    await client.connect()
    return client
  }
  const client = await open()
  // The newest chats are the first the list reads: what is sent right behind it reaches them once they are already in it.
  let listed = false
  const list = client.send({ type: "session.list", limit: 500 }).then((reply) => { listed = true; return reply })
  const changes = await Promise.all([
    client.send({ type: "session.delete", sessionId: sid(499) }),
    client.send({ type: "session.archive", sessionId: sid(498) }),
    client.send({ type: "session.rename", sessionId: sid(497), title: "Renamed" }),
  ])
  // Only a change answered before the list proves anything.
  expect(listed).toBe(false)
  expect(changes.map((reply) => reply.ok)).toEqual([true, true, true])
  const reply = await list
  if (!reply.ok) throw new Error(reply.error.message)
  const rows = reply.result?.sessions as SessionSummary[]
  const row = (n: number) => rows.find((session) => session.sessionId === sid(n))
  expect(row(499)).toBeUndefined()
  expect(row(498)).toBeUndefined()
  expect(row(497)?.title).toBe("Renamed")
  // The page was full before the two rows left it: it is not the last one.
  expect(reply.result?.more).toBe(true)
})
