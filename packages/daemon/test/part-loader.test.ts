import { expect, test } from "bun:test"
import { createPartLoader } from "../src/part-loader"

test("a part that fails to load is reported once and loaded again by the next use", async () => {
  let loads = 0
  const errors: string[] = [], ran: number[] = []
  const part = createPartLoader({ load: async () => { if (++loads === 1) throw new Error("no such file") }, failed: (error) => void errors.push((error as Error).message) })
  expect(part.started()).toBe(false)
  part.run(() => void ran.push(1))
  part.run(() => void ran.push(2))
  expect(part.started()).toBe(true)
  await Bun.sleep(1)
  expect({ loads, errors, ran, started: part.started() }).toEqual({ loads: 1, errors: ["no such file"], ran: [], started: false })
  part.run(() => void ran.push(3))
  await Bun.sleep(1)
  expect({ loads, errors, ran, started: part.started() }).toEqual({ loads: 2, errors: ["no such file"], ran: [3], started: true })
})

test("what comes once the part is made, but before what waited for it ran, runs after it", async () => {
  const ran: string[] = []
  const part = createPartLoader({
    load: async () => { queueMicrotask(() => part.run(() => void ran.push("resolved"))) },
    failed: (error) => { ran.push(String(error)) },
  })
  part.run(() => { ran.push("request"); part.run(() => void ran.push("brought by the request")) })
  part.run(() => { throw new Error("one use") })
  part.run(() => void ran.push("another"))
  await Bun.sleep(1)
  expect(ran.filter((entry) => entry === "request" || entry === "resolved")).toEqual(["request", "resolved"])
  expect(ran).toHaveLength(5)
  part.run(() => void ran.push("direct"))
  expect(ran.at(-1)).toBe("direct")
})
