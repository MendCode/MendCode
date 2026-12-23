import { expect, test } from "bun:test"
import type { SessionId } from "@mendcode/protocol"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import { createFauxEngine } from "@mendcode/engine-faux"
import { PROTOCOL_VERSION } from "@mendcode/protocol/wire"
import { startDaemon } from "../src"
import { inbox } from "../src/needs-you"
import { createNeedsYouTool } from "../src/needs-you-tool"
import { hubRefusal } from "../src/sync/device"

test("attention notices are bounded, persistent, sanitized and dismissed once", () => {
  const rows = new Map<string, string>()
  const meta = { list: () => [...rows].map(([key, value]) => ({ key, value })), set: (key: string, value: string) => rows.set(key, value.slice(0, 500)), delete: (key: string) => rows.delete(key) }
  const changed: string[] = []
  const open = () => inbox(meta, (id) => changed.push(id))
  const id = "chat" as SessionId
  for (const link of ["../other", "/etc/file", "file:///test", "https://a:b@example.org", "https://example.org/?key=x", "a/%2e%2e/b", "C:\\folder"]) expect(open().add(id, "test", link, 1)).toBeTruthy()
  expect(open().add(id, "Read\n this", "docs/index.md", 2)).toBeUndefined()
  open().add(id, "Read this", "docs/index.md", 3)
  expect(changed).toEqual([id])
  const first = open().list()[0]!
  expect(first).toMatchObject({ text: "Read this", createdAt: 2, sessionId: id })
  for (let i = 1; i < 5; i++) open().add(id, `Read ${i}`, undefined, i)
  expect(open().add(id, "overflow", undefined, 8)).toBeTruthy()
  expect(open().dismiss(first.id)).toBe(true)
  expect(open().dismiss(first.id)).toBe(false)
  expect(open().list()).toHaveLength(4)
})

test("a notice the tool leaves is listed and dismissed over a real socket", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mend-needs-"))
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "d.sock"), engine: ({ clock }) => createFauxEngine({ clock, deltaMs: 1 }) })
  const client = createClient({ socketPath: daemon.socketPath, name: "needs-you-test" })
  try {
    await client.connect()
    const created = await client.send({ type: "session.create", directory: dir, title: "Owner" })
    const sessionId = (created.ok ? created.result?.sessionId : undefined) as SessionId
    const tool = createNeedsYouTool({ store: daemon.store, mask: (_, text) => text, now: () => 5, changed: () => {} })
    expect(await tool.execute({ text: "Ready to look at", link: "docs/index.md" }, { sessionId } as never)).toMatchObject({ isError: false })
    const listed = await client.send({ type: "needs-you.list" })
    expect(listed).toMatchObject({ ok: true, result: { items: [{ sessionId, text: "Ready to look at", link: "docs/index.md", createdAt: 5 }] } })
    const [{ id }] = (listed.ok ? listed.result?.items : []) as [{ id: string }]
    expect(await client.send({ type: "needs-you.dismiss", noticeId: id })).toMatchObject({ ok: true, result: { dismissed: true } })
    expect(await client.send({ type: "needs-you.list" })).toMatchObject({ ok: true, result: { items: [] } })
  } finally {
    client.close()
    await daemon.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a hub too old to describe itself is used as before; one that says it cannot is refused by name", () => {
  const ask = (hello: Record<string, unknown>) => hubRefusal({ hub: "studio", required: "prompt", hello })
  expect(ask({ hub: true, leaseMs: 1, now: 1 })).toBeUndefined()
  expect(ask({ version: "1.0.0", protocolVersion: PROTOCOL_VERSION, features: ["prompt"] })).toBeUndefined()
  expect(ask({ version: "1.0.0", protocolVersion: PROTOCOL_VERSION, features: [] })).toMatch(/studio \(1\.0\.0\).*--sync --run/)
  expect(ask({ version: "1.0.0", protocolVersion: -1, features: ["prompt"] })).toMatch(/Update MendCode on the hub/)
})
