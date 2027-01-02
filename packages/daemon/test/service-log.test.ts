import { expect, spyOn, test } from "bun:test"
import { transferable } from "../src/sync-blobs"

test("the service's own warnings are dated lines", () => {
  const written: string[] = []
  const stderr = spyOn(process.stderr, "write").mockImplementation((line) => { written.push(String(line)); return true })
  const console_ = spyOn(console, "warn").mockImplementation((line) => { written.push(String(line)) })
  try {
    const broken = { originalBlobBytes: () => { throw new Error("unreadable") } }
    expect(transferable(broken as never, { sha256: "a".repeat(64), bytes: 1, mime: "image/png" })).toBe(false)
  } finally { stderr.mockRestore(); console_.mockRestore() }
  expect(written.join("")).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z WARN \[STORE\]: unreadable image/)
})
