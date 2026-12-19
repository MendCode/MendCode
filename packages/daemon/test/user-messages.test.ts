import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import { createFauxEngine } from "@mendcode/engine-faux"
import { AGENT_CALLER_CAPABILITY, createIdFactory, type SessionId } from "@mendcode/protocol"
import { startDaemon, type Daemon } from "../src"
import { remoteTokens } from "../src/remote"

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
const ids = createIdFactory()

async function boot() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "mend-usermsg-")))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const tokens = remoteTokens(dir)
  const full = tokens.create({ name: "full" }).token
  const observer = tokens.create({ name: "observer", readOnly: true }).token
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "mendd.sock"), extensionsEnabled: false, listen: "127.0.0.1:0", engine: ({ clock }) => createFauxEngine({ clock, deltaMs: 1 }) })
  cleanups.push(() => daemon.stop())
  return { daemon, full, observer }
}
async function connect(daemon: Daemon, name: string, capabilities: string[] = []) {
  const client = createClient({ socketPath: daemon.socketPath, name, capabilities })
  await client.connect()
  cleanups.push(() => client.close())
  return client
}
async function create(client: Awaited<ReturnType<typeof connect>>) {
  const reply = await client.send({ type: "session.create", directory: "/repo", title: "t" })
  if (!reply.ok) throw new Error(reply.error.message)
  return reply.result?.sessionId as SessionId
}
const send = (client: Awaited<ReturnType<typeof connect>>, sessionId: SessionId, text: string) => client.send({ type: "user.submit", sessionId, text, attachments: [] })

describe("userMessages: only what a person typed", () => {
  test("a terminal's text counts; a script, an agent shell and a bridge never do", async () => {
    const { daemon } = await boot()
    const person = await connect(daemon, "mendcode", ["extension-dialogs"])
    const script = await connect(daemon, "mendcode")
    const agent = await connect(daemon, "mendcode", [AGENT_CALLER_CAPABILITY])
    const bridge = await connect(daemon, "telegram-bridge")
    const sessionId = await create(person)
    await send(person, sessionId, "apruebo; al terminar sube el PR")
    await send(script, sessionId, "apruebo (a script)")
    await send(agent, sessionId, "apruebo (another agent via session send)")
    await send(bridge, sessionId, "apruebo (a bridge)")
    const typed = daemon.store.userMessages(sessionId)
    expect(typed.map((entry) => entry.text)).toEqual(["apruebo; al terminar sube el PR"])
    expect(typed[0]).toMatchObject({ id: expect.any(String), at: expect.any(Number) })
  })

  test("an extension's sendUserMessage path and notices carry no origin and never count", async () => {
    const { daemon } = await boot()
    const person = await connect(daemon, "mendcode", ["extension-dialogs"])
    const sessionId = await create(person)
    // The path an extension's `sendUserMessage` takes: the actor with no connection origin.
    daemon.store.sessionSink.append({ type: "queue.added", sessionId, queueId: ids("queue"), text: "apruebo (extension)", attachments: [] })
    daemon.store.sessionSink.append({ type: "queue.added", sessionId, queueId: ids("queue"), text: "apruebo (notice)", attachments: [], notice: true, origin: "tui" })
    daemon.store.sessionSink.append({ type: "queue.added", sessionId, queueId: ids("queue"), text: "ls", attachments: [], shell: true, origin: "tui" })
    await send(person, sessionId, "hola")
    expect(daemon.store.userMessages(sessionId).map((entry) => entry.text)).toEqual(["hola"])
  })

  test("since takes a time or a message id, limit keeps the newest, order is oldest first", async () => {
    const { daemon } = await boot()
    const person = await connect(daemon, "mendcode", ["extension-dialogs"])
    const sessionId = await create(person)
    for (const text of ["one", "two", "three"]) await send(person, sessionId, text)
    const all = daemon.store.userMessages(sessionId)
    expect(all.map((entry) => entry.text)).toEqual(["one", "two", "three"])
    expect(daemon.store.userMessages(sessionId, { since: all[0]!.id }).map((entry) => entry.text)).toEqual(["two", "three"])
    expect(daemon.store.userMessages(sessionId, { since: all[2]!.id })).toEqual([])
    expect(daemon.store.userMessages(sessionId, { limit: 1 }).map((entry) => entry.text)).toEqual(["three"])
    expect(daemon.store.userMessages(sessionId, { since: all[1]!.at }).every((entry) => entry.at > all[1]!.at)).toBe(true)
  })

  test("a remote client with a write token counts as a person; a read-only token cannot create a message", async () => {
    const { daemon, full, observer } = await boot()
    const person = await connect(daemon, "mendcode", ["extension-dialogs"])
    const sessionId = await create(person)
    const as = async (token: string, text: string) => {
      const remote = createClient({ name: "remote", remote: { hostname: "127.0.0.1", port: daemon.remotePort!, token }, reconnect: false })
      await remote.connect()
      cleanups.push(() => remote.close())
      return remote.send({ type: "user.submit", sessionId, text, attachments: [] })
    }
    expect(await as(observer, "apruebo (read-only)")).toMatchObject({ ok: false, error: { code: "forbidden" } })
    expect(daemon.store.userMessages(sessionId)).toEqual([])
    expect((await as(full, "apruebo (phone)")).ok).toBe(true)
    expect(daemon.store.userMessages(sessionId).map((entry) => entry.text)).toEqual(["apruebo (phone)"])
  })
})
