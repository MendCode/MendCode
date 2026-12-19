import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { openStore } from "../src"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const open = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mend-store-profile-"))
  dirs.push(dir)
  return openStore({ dir })
}

test("a memory profile is one meta row per area: written, read back, replaced, and longer than a plain meta value", () => {
  const store = open()
  expect(store.memoryProfiles.read("personal")).toBeUndefined()
  const rules = Array.from({ length: 16 }, (_, i) => ({ text: `Standing rule ${i} ${"word ".repeat(16)}`.trim(), sources: [`mem_${i}a`, `mem_${i}b`] }))
  store.memoryProfiles.write("personal", { rules, at: 42 })
  expect(store.memoryProfiles.read("personal")).toEqual({ rules, at: 42 })
  expect(store.memoryProfiles.read("work")).toBeUndefined()
  store.memoryProfiles.write("personal", { rules: rules.slice(0, 1), at: 43 })
  expect(store.memoryProfiles.read("personal")).toEqual({ rules: rules.slice(0, 1), at: 43 })
  expect(store.meta.list("memory-profile:")).toHaveLength(1)
})

test("a malformed profile row reads as none, and an oversized one is refused", () => {
  const store = open()
  store.meta.set("memory-profile:user:personal", "{not json")
  expect(store.memoryProfiles.read("personal")).toBeUndefined()
  expect(() => store.memoryProfiles.write("personal", { rules: [{ text: "x".repeat(13_000), sources: ["mem_1"] }], at: 1 })).toThrow(RangeError)
})
