import { expect, test } from "bun:test"
import type { Command } from "@mendcode/protocol"
import { syncRunRefusal, type SyncRunFacts } from "../src/sync/run-peer"

/** A hub with one root chat (`ses_root`), a workflow task below it (`ses_task`) and a nested sub-agent below that (`ses_nested`). */
function facts(command: Record<string, unknown>, held = false): SyncRunFacts {
  const parents: Record<string, string> = { ses_task: "ses_root", ses_nested: "ses_task" }
  const known = new Set(["ses_root", "ses_task", "ses_nested", "ses_fork"])
  return {
    command: command as unknown as Command,
    sessionDirectory: (id) => (known.has(id) ? "/hub/app" : undefined),
    isRoot: (id) => id === "ses_root" || id === "ses_fork",
    knownFolder: () => true,
    blobStored: () => true,
    workflowOrigin: () => undefined,
    held: () => held,
    taskParent: () => undefined,
    forkedFrom: (id) => (id === "ses_fork" ? "ses_root" : undefined),
    rootOf: (id) => {
      if (!known.has(id)) return undefined
      let at = id
      while (parents[at]) at = parents[at]!
      return at
    },
  }
}

test("a device may cancel a workflow task or a nested sub-agent of a chat it follows by the task's own session", () => {
  expect(syncRunRefusal(facts({ type: "turn.cancel", sessionId: "ses_task" }))).toBeUndefined()
  expect(syncRunRefusal(facts({ type: "turn.cancel", sessionId: "ses_nested" }))).toBeUndefined()
})

test("a cancel for a task below a chat a device holds, or for an unknown session, is refused", () => {
  expect(syncRunRefusal(facts({ type: "turn.cancel", sessionId: "ses_task" }, true))).toContain("no such chat")
  expect(syncRunRefusal(facts({ type: "turn.cancel", sessionId: "ses_other" }))).toContain("no such chat")
})

test("a merge needs both chats to be ones the device may follow, also when the target is the fork's own parent", () => {
  expect(syncRunRefusal(facts({ type: "session.merge", sessionId: "ses_fork" }))).toBeUndefined()
  expect(syncRunRefusal(facts({ type: "session.merge", sessionId: "ses_fork", intoSessionId: "ses_root" }))).toBeUndefined()
  expect(syncRunRefusal(facts({ type: "session.merge", sessionId: "ses_fork", intoSessionId: "ses_task" }))).toContain("no such chat")
  expect(syncRunRefusal(facts({ type: "session.merge", sessionId: "ses_fork", intoSessionId: "ses_other" }))).toContain("no such chat")
  // The parent is named by nobody here, and another device holds it.
  const parentHeld = { ...facts({ type: "session.merge", sessionId: "ses_fork" }), held: (id: string) => id === "ses_root" }
  expect(syncRunRefusal(parentHeld)).toContain("no such chat")
})
