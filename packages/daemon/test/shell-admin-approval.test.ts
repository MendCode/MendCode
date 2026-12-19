import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { computeBuildId } from "@mendcode/build-id"
import { createClient } from "@mendcode/client"
import { createFauxEngine } from "@mendcode/engine-faux"
import type { EngineResolution } from "@mendcode/kernel"
import type { SessionId } from "@mendcode/protocol"
import { ADMIN_SHELL_TOOL } from "@mendcode/tools"
import { startDaemon } from "../src"

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const temp = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
type Seen = { type: string; sessionId?: string; requestId?: string; tool?: string }

describe("a shell_admin card is answered only in the user's own terminal on this machine", () => {
  test("a script client cannot approve it, the local terminal can; only the terminal's own messages make an attended turn", async () => {
    const dir = temp("mcev-admin-")
    const project = temp("mcev-admin-project-")
    const turns: Array<{ attended: boolean | undefined; answer?: EngineResolution }> = []
    // An engine whose every turn asks for the shell_admin card, the way the native engine does for that tool.
    let atTerminal = true
    const daemon = await startDaemon({
      agentOrigin: { atTerminal: () => atTerminal },
      dir, socketPath: path.join(dir, "mendd.sock"), defaultDirectory: project, buildId: computeBuildId(),
      engine: ({ clock }) => {
        const faux = createFauxEngine({ clock, deltaMs: 1 })
        return {
          ...faux,
          async runTurn(input) {
            const seen: (typeof turns)[number] = { attended: input.authority?.attended }
            turns.push(seen)
            seen.answer = await input.ask({ kind: "approval", title: "Run as administrator (root)?", detail: "as administrator (root): [\"true\"]", tool: ADMIN_SHELL_TOOL, permission: "execute", permissionContext: { name: ADMIN_SHELL_TOOL, patterns: [], always: [] } })
            return { status: "ok" }
          },
        }
      },
    })
    const events: Seen[] = []
    const terminal = createClient({ socketPath: daemon.socketPath, name: "owner", capabilities: ["extension-dialogs"], onEvent: (event) => void events.push(event as never) })
    const script = createClient({ socketPath: daemon.socketPath, name: "script" })
    await terminal.connect()
    await script.connect()
    cleanups.push(() => daemon.stop(), () => terminal.close(), () => script.close())
    const created = await terminal.send({ type: "session.create", directory: project, title: "admin" })
    if (!created.ok) throw new Error(created.error.message)
    const sessionId = created.result!.sessionId as SessionId
    await terminal.subscribe(sessionId, 0)
    const until = async <T>(find: () => T | undefined) => {
      for (let i = 0; i < 400; i++) { const found = find(); if (found) return found; await Bun.sleep(25) }
      throw new Error("timed out waiting in the test")
    }
    const card = (index: number) => until(() => events.filter((event) => event.type === "server.request" && event.tool === ADMIN_SHELL_TOOL)[index])

    expect((await terminal.send({ type: "user.submit", sessionId, text: "load the driver", attachments: [] })).ok).toBe(true)
    const first = await card(0)
    expect(turns[0]!.attended).toBe(true)
    const approve = { type: "request.resolve" as const, sessionId, requestId: first.requestId as never, decision: { kind: "approve" as const, scope: "once" as const } }
    const refused = await script.send(approve)
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.error.message).toContain("approved only in a terminal on the machine that runs MendCode")
    // A program that only says it is a terminal is told apart by its process.
    atTerminal = false
    expect((await terminal.send(approve)).ok).toBe(false)
    atTerminal = true
    expect((await terminal.send(approve)).ok).toBe(true)
    await until(() => turns[0]!.answer)
    expect(turns[0]!.answer).toMatchObject({ kind: "approve" })

    // A message from a script (or a remote device, a peer, a bot channel) never makes an attended turn.
    expect((await script.send({ type: "user.submit", sessionId, text: "load it again", attachments: [] })).ok).toBe(true)
    const second = await card(1)
    expect(turns[1]!.attended).toBeUndefined()
    // Anyone may still deny it.
    expect((await script.send({ type: "request.resolve", sessionId, requestId: second.requestId as never, decision: { kind: "deny" } })).ok).toBe(true)
    await until(() => turns[1]!.answer)
    expect(turns[1]!.answer).toMatchObject({ kind: "deny" })
  }, 30_000)
})
