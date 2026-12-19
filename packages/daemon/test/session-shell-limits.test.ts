import { afterEach, expect, test } from "bun:test"
import { chmodSync, writeFileSync } from "node:fs"
import path from "node:path"
import type { ModelEvent, ModelRequest } from "@mendcode/engine-native"
import type { SessionId } from "@mendcode/protocol"
import { agentProcesses, defineTool, shell } from "@mendcode/tools"
import { z } from "zod"
import { boot, openSession, stop, until } from "./native-harness"

/**
 * A session's own shell, running the real `mendcode` CLI against a real daemon, cannot be a way out of the limits of the turn that ran it:
 * the chat it creates and the prompt it sends hold those limits (the CLI's commands reach the daemon as an agent-origin client).
 */

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); agentProcesses.clear() })

const host = (name: string) => defineTool({ name, description: name, permission: "read", args: z.object({}), execute: async () => ({ output: name, truncated: false, title: name, isError: false }) })
const HOST = ["webfetch", "memory", "tell"]

test.skipIf(process.platform === "win32")("mendcode run and session send from a limited session's shell start work that holds its limits; from an unlimited session's they do not", async () => {
  const seen: Array<{ who: string; tools: string[] }> = []
  const brain = (request: ModelRequest): ModelEvent[] => {
    const text = JSON.stringify(request.messages)
    const who = ["SHELLED-NEW", "SHELLED-SENT", "CHILD-A"].find((marker) => text.includes(marker)) ?? "other"
    seen.push({ who, tools: request.tools.map((tool) => tool.name) })
    return stop(`${who} done`)
  }
  const h = await boot({ remote: true, extraTools: [host("webfetch"), host("memory"), host("tell")], provider: { id: "scripted", model: "script-1", async *stream(request) { yield* brain(request) } } })
  cleanups.push(() => h.cleanup())
  const holds = (who: string) => seen.filter((entry) => entry.who === who).map((entry) => HOST.filter((name) => entry.tools.includes(name)))
  const main = path.resolve(import.meta.dir, "../../../apps/cli/src/main.ts")
  const mendcode = path.join(h.project, "mendcode")
  writeFileSync(mendcode, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(main)} "$@"\n`)
  chmodSync(mendcode, 0o755)
  const inShellOf = (sessionId: SessionId, command: string) => shell.execute({ command, timeoutMs: 90_000 }, { cwd: h.project, signal: new AbortController().signal, environment: { ...process.env, MENDCODE_V2_DIR: h.dir, MENDCODE_SESSION_ID: sessionId } })

  // A limited session: the sub-agent a peer started.
  const parent = await openSession(h)
  const peer = await h.peer()
  expect(await peer.send({ type: "task.run", sessionId: parent, input: { description: "a", prompt: "CHILD-A look" } })).toMatchObject({ ok: true })
  await until(() => seen.some((entry) => entry.who === "CHILD-A"), 12_000)
  const [limited] = h.store.tasks.list().filter((task) => task.parentId === parent)
  const free = await openSession(h)
  const target = await openSession(h)

  const created = await inShellOf(limited!.taskId, `./mendcode run --bg --title shelled-new "SHELLED-NEW hello"`)
  expect(created.isError, created.output).toBe(false)
  await until(() => seen.some((entry) => entry.who === "SHELLED-NEW"), 30_000)
  expect(holds("SHELLED-NEW")[0]).toEqual([])
  const sent = await inShellOf(limited!.taskId, `./mendcode session send ${target} "SHELLED-SENT hello" --async`)
  expect(sent.isError, sent.output).toBe(false)
  await until(() => seen.some((entry) => entry.who === "SHELLED-SENT"), 30_000)
  expect(holds("SHELLED-SENT")[0]).toEqual([])

  // The same commands from an unlimited session's shell are free.
  const again = await inShellOf(free, `./mendcode run --bg --title shelled-free "SHELLED-NEW again"`)
  expect(again.isError, again.output).toBe(false)
  await until(() => holds("SHELLED-NEW").length === 2, 30_000)
  expect(holds("SHELLED-NEW")[1]).toEqual(HOST)
}, 180_000)

test.skipIf(process.platform === "win32")("a session limited to some tools or offline cannot send a prompt from its shell: an allow-list does not ride on one prompt", async () => {
  const h = await boot({ remote: true, provider: { id: "scripted", model: "script-1", async *stream() { yield* stop("ok") } } })
  cleanups.push(() => h.cleanup())
  const main = path.resolve(import.meta.dir, "../../../apps/cli/src/main.ts")
  const mendcode = path.join(h.project, "mendcode")
  writeFileSync(mendcode, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(main)} "$@"\n`)
  chmodSync(mendcode, 0o755)
  const inShellOf = (sessionId: SessionId, command: string) => shell.execute({ command, timeoutMs: 90_000 }, { cwd: h.project, signal: new AbortController().signal, environment: { ...process.env, MENDCODE_V2_DIR: h.dir, MENDCODE_SESSION_ID: sessionId } })
  const target = await openSession(h)
  for (const limits of [{ tools: ["read", "shell"] }, { offline: true }]) {
    const limited = await openSession(h)
    expect(await h.client.send({ type: "session.run.configure", sessionId: limited, ...limits } as never)).toMatchObject({ ok: true })
    const sent = await inShellOf(limited, `./mendcode session send ${target} "from a limited shell" --async`)
    expect(sent.output).toContain("allow-list or offline")
  }
  expect(h.store.lastTurnStatus(target)).toBeUndefined()
}, 180_000)
