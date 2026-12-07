import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createIdFactory } from "@mendcode/protocol"
import { openStore } from "@mendcode/store"
import { createRunLimitsStore } from "../src/run-limits"
import { createToolInheritance, mergeToolLimits } from "../src/tool-inheritance"

const cleanups: Array<() => void> = []
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup() })

const ids = createIdFactory()
function open() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "mend-inherit-")))
  const store = openStore({ dir })
  cleanups.push(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  return { store, dir, inheritance: createToolInheritance({ store, runLimits: createRunLimitsStore() }) }
}

test("limits only narrow: allow-lists intersect, exclusions and offline add up", () => {
  expect(mergeToolLimits(undefined, {})).toBeUndefined()
  expect(mergeToolLimits({ tools: ["read", "grep"] }, { tools: ["grep", "shell"], excludeTools: ["shell"] }, { excludeTools: ["web*"], offline: true })).toEqual({ tools: ["grep"], excludeTools: ["shell", "web*"], offline: true })
})

test("a child gets the limits of its parent's running turn, replaces them each generation, and keeps the daemon's own", () => {
  const { inheritance } = open()
  const parent = ids("session"), child = ids("session")
  inheritance.recordTurn(parent, ["webfetch", "memory"])
  expect(inheritance.forChild(child, parent, ["skill"])).toEqual({ excludeTools: ["webfetch", "memory"] })
  expect(inheritance.effective(child)).toEqual({ excludeTools: ["skill", "webfetch", "memory"] })
  // The turn ended: a child started or resumed outside any turn has only the daemon's own.
  inheritance.endTurn(parent)
  expect(inheritance.forChild(child, parent, ["skill"])).toBeUndefined()
  expect(inheritance.effective(child)).toEqual({ excludeTools: ["skill"] })
  expect(inheritance.forChild(child, parent, [])).toBeUndefined()
  expect(inheritance.effective(child)).toBeUndefined()
})

test("a paused turn's continuation has its exclusions again, also when the turn that paused it ended", () => {
  const { inheritance } = open()
  const session = ids("session")
  inheritance.recordTurn(session, ["webfetch"])
  inheritance.endTurn(session)
  expect(inheritance.turnExcluded(session)).toEqual([])
  expect(inheritance.pausedExcluded(session)).toEqual(["webfetch"])
  inheritance.recordTurn(session, [])
  expect(inheritance.pausedExcluded(session)).toEqual([])
})

test("a stamp is stored: after a restart (new run limits, same store) each turn applies it as limits a client asked for", () => {
  const { store, inheritance } = open()
  const origin = ids("session"), root = ids("session"), agent = ids("session")
  inheritance.recordTurn(origin, ["webfetch", "memory"])
  inheritance.stamp(root, inheritance.carried(origin))
  // A later agent of the workflow copies the root's stamp, not the origin's current turn.
  inheritance.endTurn(origin)
  inheritance.stamp(agent, inheritance.carried(root))
  expect(inheritance.stamped(agent)).toEqual({ excludeTools: ["webfetch", "memory"] })
  const restarted = createRunLimitsStore()
  const after = createToolInheritance({ store, runLimits: restarted })
  after.apply(agent)
  expect(restarted.get(agent)).toEqual({ excludeTools: ["webfetch", "memory"], requestedTools: true })
  // Applying again changes nothing; a session without a stamp is untouched.
  after.apply(agent)
  expect(restarted.get(agent)).toEqual({ excludeTools: ["webfetch", "memory"], requestedTools: true })
  after.apply(ids("session"))
})

test("a stamped allow-list never widens a narrower one the session was given since: each turn keeps the intersection", () => {
  const { store } = open()
  const runLimits = createRunLimitsStore()
  const applied = createToolInheritance({ store, runLimits })
  const child = ids("session")
  applied.stamp(child, { tools: ["read", "shell"] })
  applied.apply(child)
  expect(runLimits.get(child)?.tools).toEqual(["read", "shell"])
  // A client narrows the session to read only (`session.run.configure`): the next turn keeps it, shell does not come back.
  runLimits.configure(child, { tools: ["read"] })
  applied.apply(child)
  expect(runLimits.get(child)?.tools).toEqual(["read"])
  // A wider list asked for later is narrowed back to the stamp.
  runLimits.configure(child, { tools: ["read", "shell", "webfetch"] })
  applied.apply(child)
  expect(runLimits.get(child)?.tools).toEqual(["read", "shell"])
})

test("a loop's stamp goes to each session the loop makes, and a stamp over the column size survives", () => {
  const { inheritance } = open()
  const creator = ids("session"), run = ids("session"), clean = ids("session")
  const many = Array.from({ length: 80 }, (_, index) => `some_tool_${index}_*`)
  inheritance.recordTurn(creator, many)
  inheritance.stampLoop("loop_1", inheritance.carried(creator))
  inheritance.stampFromLoop(run, "loop_1")
  expect(inheritance.stamped(run)).toEqual({ excludeTools: many })
  inheritance.stampFromLoop(clean, "loop_other")
  expect(inheritance.stamped(clean)).toBeUndefined()
  // A loop made outside any limits clears an old stamp.
  inheritance.stampLoop("loop_1", undefined)
  const later = ids("session")
  inheritance.stampFromLoop(later, "loop_1")
  expect(inheritance.stamped(later)).toBeUndefined()
})
