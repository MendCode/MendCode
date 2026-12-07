import { expect, test } from "bun:test"
import type { Command } from "@mendcode/protocol"
import { syncRunRefusal, type SyncRunFacts } from "../src/sync/run-peer"

/** A hub with one root chat (`ses_root`), a workflow task below it (`ses_task`) and a nested sub-agent below that (`ses_nested`). */
function facts(command: Record<string, unknown>, held = false): SyncRunFacts {
  const parents: Record<string, string> = { ses_task: "ses_root", ses_nested: "ses_task" }
  const known = new Set(["ses_root", "ses_task", "ses_nested"])
  return {
    command: command as unknown as Command,
    sessionDirectory: (id) => (known.has(id) ? "/hub/app" : undefined),
    isRoot: (id) => id === "ses_root",
    knownFolder: () => true,
    blobStored: () => true,
    workflowOrigin: () => undefined,
    held: () => held,
    taskParent: () => undefined,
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
