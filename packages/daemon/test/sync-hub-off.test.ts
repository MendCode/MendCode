import { afterEach, expect, test } from "bun:test"
import { realpathSync } from "node:fs"
import path from "node:path"
import { createFauxEngine } from "@mendcode/engine-faux"
import { createClient } from "@mendcode/client"
import { startDaemon } from "../src/daemon"
import { remoteTokens } from "../src/remote"
import { cleanTemps, tempDir } from "../../../apps/cli/test/session-ui-harness"

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); cleanTemps() })

test("a chat asked for on the hub is refused when sync is off, and nothing is created here", async () => {
  const dir = tempDir(), project = realpathSync(tempDir())
  const daemon = await startDaemon({ dir, defaultDirectory: project, socketPath: path.join(dir, "mendd.sock"), extensionsEnabled: false, log: () => {}, engine: ({ clock }) => createFauxEngine({ clock, deltaMs: 1 }) })
  cleanup.push(() => daemon.stop())
  const client = createClient({ socketPath: daemon.socketPath, name: "hub-off", timeoutMs: 2000 })
  cleanup.push(() => client.close())
  await client.connect()
  const refused = await client.send({ type: "session.create", directory: project, hub: true })
  expect(refused).toMatchObject({ ok: false, error: { code: "forbidden", message: expect.stringContaining("needs sync") } })
  expect(daemon.store.listSessions({ directory: project, limit: 5, roots: false, archived: true })).toEqual([])
  expect(await client.send({ type: "session.create", directory: project })).toMatchObject({ ok: true })
})

test("turning the hub off ends a device's open tail, and nothing reads the dropped sync tables afterwards", async () => {
  const dir = tempDir(), project = realpathSync(tempDir())
  const logs: string[] = []
  const daemon = await startDaemon({ dir, defaultDirectory: project, socketPath: path.join(dir, "mendd.sock"), listen: "127.0.0.1:0", sync: { leaseMs: 60_000 }, extensionsEnabled: false, log: (...message: unknown[]) => void logs.push(message.join(" ")), engine: ({ clock }) => createFauxEngine({ clock, deltaMs: 1 }) })
  cleanup.push(() => daemon.stop())
  const client = createClient({ socketPath: daemon.socketPath, name: "owner", timeoutMs: 5000 })
  cleanup.push(() => client.close())
  await client.connect()
  const created = await client.send({ type: "session.create", directory: project }) as unknown as { result: { sessionId: string } }
  const device = createClient({ name: "laptop", remote: { hostname: "127.0.0.1", port: daemon.remotePort!, token: remoteTokens(dir).create({ name: "laptop", sync: true, run: true }).token }, reconnect: false, timeoutMs: 10_000 })
  cleanup.push(() => device.close())
  await device.connect()
  expect(await device.send({ type: "sync.peer", input: { op: "hello" } } as never)).toMatchObject({ ok: true })
  // A long wait for news: with the hub on it is answered at its own deadline, far later than this test.
  const tail = device.send({ type: "sync.peer", input: { op: "tail", sessions: [{ sessionId: created.result.sessionId, after: 1_000_000 }], waitMs: 9_000 } } as never)
  await Bun.sleep(100)
  const from = performance.now()
  expect(await client.send({ type: "sync.control", input: { action: "hub-off" } } as never)).toMatchObject({ ok: true, result: { mode: "off" } })
  await tail
  expect(performance.now() - from).toBeLessThan(4_000)
  // An event after the tables are gone wakes nothing of the old hub.
  expect(await client.send({ type: "session.rename", sessionId: created.result.sessionId, title: "renamed" } as never)).toMatchObject({ ok: true })
  await Bun.sleep(300)
  expect(logs.filter((line) => /no such table|closed database|uncaught/i.test(line))).toEqual([])
  expect(await client.send({ type: "session.list", directory: project } as never)).toMatchObject({ ok: true })
})
