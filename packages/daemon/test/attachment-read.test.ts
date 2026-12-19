import { afterEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import { ATTACHMENT_READ_CHUNK, Command, createIdFactory, isReadOnlyCommand } from "@mendcode/protocol"
import { createFauxEngine } from "@mendcode/engine-faux"
import { startDaemon } from "../src"
import { remoteTokens } from "../src/remote"

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** A PNG-signed blob big enough for three chunks. */
const BIG = (() => {
  const bytes = new Uint8Array(ATTACHMENT_READ_CHUNK * 2 + 1234)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  for (let i = 8; i < bytes.length; i++) bytes[i] = (i * 31) & 255
  return bytes
})()

async function boot() {
  const dir = mkdtempSync(path.join(tmpdir(), "mendd-attread-"))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "mendd.sock"), listen: "127.0.0.1:0", engine: ({ clock }) => createFauxEngine({ clock, deltaMs: 1 }), clipboard: { read: async () => ({ bytes: BIG, mime: "image/png" }) } })
  const client = createClient({ socketPath: daemon.socketPath, name: "reader" })
  await client.connect()
  cleanups.push(() => daemon.stop(), () => client.close())
  const project = path.join(dir, "project")
  mkdirSync(project)
  const session = async () => {
    const created = await client.send({ type: "session.create", directory: project })
    return created.ok ? (created.result!.sessionId as string) : ""
  }
  return { dir, daemon, client, session }
}

describe("attachment.read", () => {
  test("serves the blobs a session's own events reference, in chunks, by hash only", async () => {
    const { client, session } = await boot()
    const sessionId = await session()
    const pasted = await client.send({ type: "attachment.clipboard" })
    const attachment = pasted.ok ? (pasted.result!.attachment as { sha256: string; bytes: number; mime: string }) : undefined
    expect(attachment).toBeDefined()
    expect((await client.send({ type: "user.submit", sessionId, text: "look at this", attachments: [attachment!] } as never)).ok).toBe(true)
    const collected: Buffer[] = []
    let offset = 0
    for (let guard = 0; guard < 10; guard++) {
      const reply = await client.send({ type: "attachment.read", sessionId, sha256: attachment!.sha256, offset } as never)
      expect(reply.ok).toBe(true)
      const result = (reply.ok ? reply.result : undefined) as { sha256: string; mime: string; bytes: number; offset: number; data: string; done: boolean }
      expect(result).toMatchObject({ sha256: attachment!.sha256, mime: "image/png", bytes: BIG.length, offset })
      const part = Buffer.from(result.data, "base64")
      expect(part.length).toBeLessThanOrEqual(ATTACHMENT_READ_CHUNK)
      collected.push(part)
      offset += part.length
      if (result.done) break
    }
    expect(collected).toHaveLength(3)
    expect(createHash("sha256").update(Buffer.concat(collected)).digest("hex")).toBe(attachment!.sha256)
  })

  test("an image still in the prompt is read by the client that attached it, and by others once the session's draft holds it", async () => {
    const { daemon, client, session } = await boot()
    const sessionId = await session()
    const other = await session()
    const pasted = await client.send({ type: "attachment.clipboard" })
    const attachment = (pasted.ok ? pasted.result!.attachment : undefined) as { sha256: string; bytes: number; mime: string }
    const second = createClient({ socketPath: daemon.socketPath, name: "second" })
    await second.connect()
    cleanups.push(() => second.close())
    const read = (from: typeof client, id: string) => from.send({ type: "attachment.read", sessionId: id, sha256: attachment.sha256 } as never)
    expect(await read(client, sessionId)).toMatchObject({ ok: true, result: { mime: "image/png", bytes: BIG.length, offset: 0 } })
    expect(await read(second, sessionId)).toMatchObject({ ok: false, error: { code: "target_mismatch" } })
    await client.send({ type: "draft.set", sessionId, text: "[Image #1] ", attachments: [attachment] } as never)
    expect(await read(second, sessionId)).toMatchObject({ ok: true })
    expect(await read(second, other)).toMatchObject({ ok: false, error: { code: "target_mismatch" } })
  })

  test("an unknown hash, another session's blob and a bad offset are refused", async () => {
    const { daemon, client: attaching, session } = await boot()
    const sessionId = await session()
    const other = await session()
    const pasted = await attaching.send({ type: "attachment.clipboard" })
    const attachment = (pasted.ok ? pasted.result!.attachment : undefined) as { sha256: string; bytes: number; mime: string }
    const client = createClient({ socketPath: daemon.socketPath, name: "another" })
    await client.connect()
    cleanups.push(() => client.close())
    // Stored but never referenced by an event: nothing serves it to a client that did not attach it.
    expect(await client.send({ type: "attachment.read", sessionId, sha256: attachment.sha256 } as never)).toMatchObject({ ok: false, error: { code: "target_mismatch" } })
    await client.send({ type: "user.submit", sessionId, text: "mine", attachments: [attachment] } as never)
    expect(await client.send({ type: "attachment.read", sessionId: other, sha256: attachment.sha256 } as never)).toMatchObject({ ok: false, error: { code: "target_mismatch" } })
    expect(await client.send({ type: "attachment.read", sessionId, sha256: "0".repeat(64) } as never)).toMatchObject({ ok: false, error: { code: "target_mismatch" } })
    expect(await client.send({ type: "attachment.read", sessionId, sha256: attachment.sha256, offset: BIG.length + 1 } as never)).toMatchObject({ ok: false, error: { code: "invalid_command" } })
  })

  test("a remote client with a full or run token reads the session's attachments; read-only and sync-only tokens do not; the command is not read-only", async () => {
    const { dir, daemon, client, session } = await boot()
    const sessionId = await session()
    const pasted = await client.send({ type: "attachment.clipboard" })
    const attachment = (pasted.ok ? pasted.result!.attachment : undefined) as { sha256: string; bytes: number; mime: string }
    await client.send({ type: "user.submit", sessionId, text: "mine", attachments: [attachment] } as never)
    const tokens = remoteTokens(dir)
    const as = async (token: string) => {
      const remote = createClient({ name: "remote", remote: { hostname: "127.0.0.1", port: daemon.remotePort!, token }, reconnect: false })
      await remote.connect()
      cleanups.push(() => remote.close())
      return remote.send({ type: "attachment.read", sessionId, sha256: attachment.sha256 } as never)
    }
    expect(await as(tokens.create({ name: "full" }).token)).toMatchObject({ ok: true, result: { sha256: attachment.sha256, offset: 0 } })
    expect(await as(tokens.create({ name: "run", sync: true, run: true }).token)).toMatchObject({ ok: true })
    for (const token of [tokens.create({ name: "watch", readOnly: true }).token, tokens.create({ name: "syncer", sync: true }).token]) expect(await as(token)).toMatchObject({ ok: false, error: { code: "forbidden" } })
    expect(isReadOnlyCommand("attachment.read")).toBe(false)
  })

  test("the schema takes a session, a 64-hex hash and a non-negative offset only", () => {
    const ids = createIdFactory()
    const base = { id: ids("command"), clientId: ids("client"), type: "attachment.read", sessionId: ids("session"), sha256: "a".repeat(64) }
    expect(Command.safeParse(base).success).toBe(true)
    expect(Command.safeParse({ ...base, offset: 4096 }).success).toBe(true)
    expect(Command.safeParse({ ...base, offset: -1 }).success).toBe(false)
    expect(Command.safeParse({ ...base, sha256: "../etc/passwd" }).success).toBe(false)
    expect(Command.safeParse({ ...base, path: "/etc/passwd" }).success).toBe(false)
  })
})
