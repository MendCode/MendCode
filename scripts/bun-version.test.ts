import { expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { bunMismatch, pinnedBun } from "./bun-version"

const root = path.join(import.meta.dir, "..")

test("every workflow and the contributing guide name the pinned Bun", () => {
  const pinned = pinnedBun()
  expect(pinned).toMatch(/^\d+\.\d+\.\d+$/)
  const files = [...readdirSync(path.join(root, ".github", "workflows")).map((name) => `.github/workflows/${name}`), ".github/actions/checks/action.yml"]
  const named = files.flatMap((file) => [...readFileSync(path.join(root, file), "utf8").matchAll(/bun-version:\s*["']?([\w.]+)/g)].map((match) => `${file} ${match[1]}`))
  expect(named.length).toBeGreaterThan(5)
  expect(named.filter((entry) => !entry.endsWith(` ${pinned}`))).toEqual([])
  for (const file of ["CONTRIBUTING.md", "README.md"]) expect(readFileSync(path.join(root, file), "utf8")).toContain(pinned)
})

test("another Bun is named with the pinned one and where to get it; the pinned one says nothing", () => {
  expect(bunMismatch({ running: "1.4.5", pinned: "1.4.5", doing: "testing" })).toBeUndefined()
  const message = bunMismatch({ running: "1.3.13", pinned: "1.4.5", doing: "testing" })!
  expect(message).toContain("testing with Bun 1.3.13")
  expect(message).toContain("use Bun 1.4.5")
  expect(message).toContain("bun-v1.4.5")
})

test("the build and both test runners check the version", () => {
  for (const file of ["scripts/build.ts", "scripts/test-fast.ts"]) expect(readFileSync(path.join(root, file), "utf8")).toContain("checkBun(")
  expect(readFileSync(path.join(root, "scripts/test-shards.sh"), "utf8")).toContain(".bun-version")
})
