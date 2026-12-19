import { expect, test } from "bun:test"
import { createHubHealth, lowDiskNote } from "../src/sync/health"

const MB = 1024 * 1024

test("a disk is called full under 20 MB or under 5 % free, and not before", () => {
  expect(lowDiskNote("/tmp", { freeBytes: 3 * MB, totalBytes: 256 * MB })).toBe("/tmp full (3 MB free of 256 MB)")
  expect(lowDiskNote("data dir", { freeBytes: 30 * MB, totalBytes: 1024 * MB })).toBe("data dir full (30 MB free of 1024 MB)")
  expect(lowDiskNote("/tmp", { freeBytes: 25 * MB, totalBytes: 256 * MB })).toBeUndefined()
  expect(lowDiskNote("/tmp", { freeBytes: 0, totalBytes: 0 })).toBeUndefined()
})

test("the hub names each nearly full folder, says nothing while both have room, and looks again only after 30 seconds", () => {
  let now = 1_000
  let tmpFree = 2 * MB
  let looks = 0
  const health = createHubHealth({
    dataDir: "/data",
    temp: "/tmp",
    now: () => now,
    free: (folder) => { looks++; return folder === "/tmp" ? { freeBytes: tmpFree, totalBytes: 256 * MB } : { freeBytes: 900 * MB, totalBytes: 1000 * MB } },
  })
  expect(health.note()).toBe("/tmp full (2 MB free of 256 MB)")
  tmpFree = 200 * MB
  now += 10_000
  expect(health.note()).toBe("/tmp full (2 MB free of 256 MB)")
  expect(looks).toBe(2)
  now += 25_000
  expect(health.note()).toBe("")
  expect(looks).toBe(4)
})

test("a folder that cannot be read is not reported as full", () => {
  const health = createHubHealth({ dataDir: "/data", temp: "/tmp", now: () => 0, free: () => undefined })
  expect(health.note()).toBe("")
})
