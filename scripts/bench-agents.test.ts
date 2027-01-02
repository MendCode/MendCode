import { expect, test } from "bun:test"
import { bounded, parseArgs, sameStreams, summary, workloadReady } from "./bench-agents"

test("agent counts are positive integers", () => {
  expect(parseArgs(["--agents", "20,100"])).toEqual([20, 100])
  for (const args of [[], ["--agents", "0"], ["--agents", "2,x"], ["--agents", "1", "extra"]]) expect(() => parseArgs(args)).toThrow()
})

test("summary derives memory and CPU without fabricating a per-agent value", () => {
  const input = { requested: 2, waiting: 2, idleMB: 100, waitingMB: 110, cpuMs: 50, elapsedMs: 500, stopMs: 10, errors: [] }
  expect(summary(input)).toMatchObject({ memoryPerAgentMB: 5, cpuPercent: 10 })
  expect(summary({ ...input, waiting: 0, elapsedMs: 0 })).toMatchObject({ memoryPerAgentMB: null, cpuPercent: null })
  expect(summary({ ...input, waitingMB: null, cpuMs: null })).toMatchObject({ memoryPerAgentMB: null, cpuPercent: null })
})

test("samples all admitted agents even when the requested size hits a limit", () => {
  expect(workloadReady(4, 4)).toBe(true)
  expect(workloadReady(3, 4)).toBe(false)
  expect(workloadReady(0, 0)).toBe(false)
  expect(summary({ requested: 20, waiting: 4, idleMB: 100, waitingMB: 112, cpuMs: 50, elapsedMs: 500, stopMs: 10, errors: ["child limit reached"] })).toMatchObject({ requested: 20, waiting: 4, memoryPerAgentMB: 3, cpuPercent: 10, errors: ["child limit reached"] })
})

test("safety refusal prevents starting the operation", async () => {
  let started = false
  await expect(bounded(() => { started = true; return Promise.resolve() }, () => { throw new Error("refused") })).rejects.toThrow("refused")
  expect(started).toBe(false)
})

test("sampling requires the original admitted streams", () => {
  const first = {}, second = {}
  const snapshot = new Map([["agent", first]])
  expect(sameStreams(snapshot, new Map([["agent", first]]))).toBe(true)
  expect(sameStreams(snapshot, new Map([["agent", second]]))).toBe(false)
  expect(sameStreams(snapshot, new Map())).toBe(false)
})
