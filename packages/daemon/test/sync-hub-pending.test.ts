import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import type { SessionId } from "@mendcode/protocol"
import { createHub } from "../src/sync/hub"

test("turning the hub off tells each chat that waits for a device's answer; the daemon's own stop tells nobody", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mend-hub-pending-"))
  try {
    for (const turnedOff of [true, false]) {
      const replies: Array<Record<string, unknown>> = []
      // Only what the roster and the messages to devices use.
      const ports = { dir, now: Date.now, leaseMs: 60_000, store: { listSessions: () => [] }, observe: () => {}, remoteReply: (reply: Record<string, unknown>) => void replies.push(reply) }
      const hub = createHub(ports as never, { leases: { list: () => [] }, sessionHead: () => undefined } as never)
      const on = "ses_device" as SessionId, from = "ses_hub" as SessionId
      await hub.handle("laptop-sync", { op: "roster", sessions: [{ sessionId: on, title: "Docs", folder: "/w", state: "idle", permission: "ask", updatedAt: 1 }] })
      expect(hub.remote.send({ from, title: "Hub chat", permission: "ask", to: on, text: "is it done?" })).toEqual({ ok: true })
      expect(hub.remote.waiting(from)).toBe(1)
      hub.close(turnedOff)
      expect(hub.remote.waiting(from)).toBe(0)
      expect(replies).toEqual(turnedOff ? [{ from, session: on, title: "Docs", device: "laptop", ended: "refused", answer: expect.stringContaining("sync was turned off") }] : [])
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
