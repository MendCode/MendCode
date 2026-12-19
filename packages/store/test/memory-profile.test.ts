import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { MEMORY_PROFILE_REASON, createIdFactory, type MemoryEntry, type MemoryId } from "@mendcode/protocol"
import { openStore } from "../src"
import { createSyncState } from "../src/sync-state"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const open = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mend-store-profile-"))
  dirs.push(dir)
  let at = 1_000
  return openStore({ dir, now: () => at++ })
}
const ids = createIdFactory()
const WRITTEN = 5_000
const rule = (store: ReturnType<typeof open>, text: string, patch: Partial<MemoryEntry> = {}): MemoryId => {
  const memoryId = ids("memory")
  store.memories.add({ memoryId, scope: "user", text, category: "preferences", status: "saved", source: "user", ...patch })
  return memoryId
}
/** Two rules: one folds an archived repeat and a saved one, the other a memory of its own. */
const folded = () => {
  const store = open()
  const spanish = rule(store, "Answer in Spanish"), again = rule(store, "Always answer in Spanish"), tests = rule(store, "Run the focused tests only")
  store.memories.update(again, { status: "archived", reason: MEMORY_PROFILE_REASON })
  store.memoryProfiles.write("personal", { rules: [{ text: "Answer in Spanish", sources: [spanish, again] }, { text: "Run focused tests", sources: [tests] }], at: WRITTEN })
  return { store, spanish, again, tests, texts: () => store.memoryProfiles.read("personal")?.rules.map((entry) => entry.text) }
}

test("a memory profile is one meta row per area: written, read back, replaced, and longer than a plain meta value", () => {
  const store = open()
  expect(store.memoryProfiles.read("personal")).toBeUndefined()
  const rules = Array.from({ length: 16 }, (_, i) => ({ text: `Standing rule ${i} ${"word ".repeat(16)}`.trim(), sources: [rule(store, `one ${i}`), rule(store, `two ${i}`)] }))
  store.memoryProfiles.write("personal", { rules, at: WRITTEN })
  expect(store.memoryProfiles.read("personal")).toEqual({ rules, at: WRITTEN })
  expect(store.memoryProfiles.read("work")).toBeUndefined()
  store.memoryProfiles.write("personal", { rules: rules.slice(0, 1), at: WRITTEN + 1 })
  expect(store.memoryProfiles.read("personal")).toEqual({ rules: rules.slice(0, 1), at: WRITTEN + 1 })
  expect(store.meta.list("memory-profile:")).toHaveLength(1)
})

test("a malformed profile row reads as none, and an oversized one is refused", () => {
  const store = open()
  store.meta.set("memory-profile:user:personal", "{not json")
  expect(store.memoryProfiles.read("personal")).toBeUndefined()
  expect(() => store.memoryProfiles.write("personal", { rules: [{ text: "x".repeat(13_000), sources: [rule(store, "long")] }], at: WRITTEN })).toThrow(RangeError)
})

const changes: Array<[string, (h: ReturnType<typeof folded>) => unknown]> = [
  ["deleted", (h) => h.store.memories.delete(h.spanish)],
  ["edited", (h) => h.store.memories.update(h.spanish, { text: "Answer in English" })],
  ["archived by hand", (h) => h.store.memories.update(h.spanish, { status: "archived", reason: "Archived by the user" })],
  ["moved to a project", (h) => h.store.memories.move(h.spanish, { scope: "project", directory: "/repo" })],
  ["moved to another area", (h) => h.store.memories.move(h.spanish, { scope: "user", profile: "work" })],
]
test.each(changes)("a memory %s takes its rule with it, and the repeat the rule had folded away is saved again", (_how, change) => {
  const h = folded()
  expect(h.texts()).toEqual(["Answer in Spanish", "Run focused tests"])
  change(h)
  expect(h.texts()).toEqual(["Run focused tests"])
  expect(h.store.memories.get(h.again)?.status).toBe("saved")
  h.store.memories.delete(h.tests)
  expect(h.store.memoryProfiles.read("personal")).toBeUndefined()
})

test("the same change arriving from another machine does it too; a pin, a category or the profile's own archive does not", () => {
  const h = folded()
  const sync = h.store.openSyncState(createSyncState, () => undefined)
  h.store.memories.update(h.spanish, { pinned: true, category: "constraints" })
  h.store.memories.update(h.tests, { status: "archived", reason: MEMORY_PROFILE_REASON })
  expect(h.texts()).toEqual(["Answer in Spanish", "Run focused tests"])
  sync.memories.put({ ...sync.memories.get(h.spanish)!, text: "Answer in English" })
  expect(h.texts()).toEqual(["Run focused tests"])
  sync.memories.delete(h.tests)
  expect(h.texts()).toBeUndefined()
})

test("a memory changed while the profile was being written leaves its rule out, and an archive proposed for it is dropped", () => {
  const store = open()
  const kept = rule(store, "Run the focused tests only"), removed = rule(store, "Answer in Spanish")
  store.memoryProfiles.write("personal", { rules: [{ text: "Answer in Spanish", sources: [removed] }, { text: "Run focused tests", sources: [kept] }], at: WRITTEN })
  const proposal = rule(store, "Answer in Spanish", { status: "pending", source: "agent", kind: "archive", targetId: removed, reason: MEMORY_PROFILE_REASON })
  store.memories.delete(kept)
  store.memoryProfiles.write("personal", { rules: [{ text: "Answer in Spanish", sources: [removed] }, { text: "Run focused tests", sources: [kept] }], at: WRITTEN })
  expect(store.memoryProfiles.read("personal")?.rules.map((entry) => entry.text)).toEqual(["Answer in Spanish"])
  // The rule goes with an edit; putting the text back makes the archive match its memory again, but there is no rule to carry it.
  store.memories.update(removed, { text: "Answer in English" })
  store.memories.update(removed, { text: "Answer in Spanish" })
  expect(store.memories.resolveRevision(proposal, true).result).toBe("stale")
  expect(store.memories.get(removed)?.status).toBe("saved")
})

test("a folded memory edited while the profile was being written does not get its old rule back; one only archived meanwhile keeps it", () => {
  const store = open()
  const edited = rule(store, "Always answer in Spanish"), archived = rule(store, "Run the focused tests only")
  const rules = [{ text: "Answer in Spanish", sources: [edited] }, { text: "Run focused tests", sources: [archived] }]
  store.memoryProfiles.write("personal", { rules, at: 1_500 })
  store.memories.update(edited, { status: "archived", reason: MEMORY_PROFILE_REASON })
  // The next profile is written from what is there at 1: both changes below land after it.
  store.memories.update(edited, { text: "Always answer in English" })
  store.memories.update(archived, { status: "archived", reason: MEMORY_PROFILE_REASON })
  store.memoryProfiles.write("personal", { rules, at: 1 })
  expect(store.memoryProfiles.read("personal")?.rules.map((entry) => entry.text)).toEqual(["Run focused tests"])
  expect(store.memories.get(edited)).toMatchObject({ status: "saved", text: "Always answer in English" })
  expect(store.memories.get(archived)?.status).toBe("archived")
})

test("a new profile that leaves a rule out, or an empty one, saves the memories that rule had folded away", () => {
  const h = folded()
  h.store.memoryProfiles.write("personal", { rules: [{ text: "Run focused tests", sources: [h.tests] }], at: WRITTEN + 1 })
  expect(h.texts()).toEqual(["Run focused tests"])
  expect(h.store.memories.get(h.again)?.status).toBe("saved")
  const other = folded()
  other.store.memoryProfiles.write("personal", { rules: [], at: WRITTEN + 1 })
  expect(other.texts()).toBeUndefined()
  expect(other.store.memories.get(other.again)?.status).toBe("saved")
})
