import { afterEach, expect, test } from "bun:test"
import { realpathSync } from "node:fs"
import path from "node:path"
import { createFauxEngine } from "@mendcode/engine-faux"
import { createClient } from "@mendcode/client"
import { startDaemon } from "../src/daemon"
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
