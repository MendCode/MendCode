import { expect, test } from "bun:test"
import { createPartLoader } from "../src/part-loader"

test("a part that fails to load is reported once and loaded again by the next use, never twice at a time", async () => {
  let loads = 0
  const errors: string[] = [], order: number[] = []
  const part = createPartLoader({ load: async () => { if (++loads === 1) throw new Error("no such file") }, failed: (error) => void errors.push((error as Error).message) })
  expect(part.started()).toBe(false)
  expect(await Promise.all([part.ready(), part.ready()])).toEqual([false, false])
  expect({ loads, errors, started: part.started() }).toEqual({ loads: 1, errors: ["no such file"], started: false })
  await Promise.all([1, 2, 3].map((use) => part.ready().then((there) => there && order.push(use))))
  expect({ loads, errors, order, started: part.started() }).toEqual({ loads: 2, errors: ["no such file"], order: [1, 2, 3], started: true })
})
