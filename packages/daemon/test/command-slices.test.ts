import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { routesOf } from "../src/command-routes"

test("routes go to the handler whose source holds the case, and a label two handlers hold goes to neither", () => {
  async function first(command: { type: string }) {
    switch (command.type) {
      case "a.one":
      case "shared": return "first"
      default: return undefined
    }
  }
  async function second(command: { type: string }) {
    switch (command.type) {
      case "b.two": {
        switch (command.type.length) { case 5: return "five" }
        return "second"
      }
      case "shared": return "second"
      default: return undefined
    }
  }
  const routes = routesOf([first, second])
  expect(routes.get("a.one")).toBe(first)
  expect(routes.get("b.two")).toBe(second)
  expect(routes.has("shared")).toBe(false)
  expect(routes.size).toBe(2)
})

test("a handler whose source the runtime does not give holds no route", () => {
  const native = Math.max as unknown as (...args: never[]) => unknown
  expect(routesOf([native]).size).toBe(0)
})

// Source checks only: no daemon is started.
const source = readFileSync(path.resolve(import.meta.dir, "../src/daemon.ts"), "utf8")
const slices = [...source.matchAll(/^  async function (commands\d+)\(connection: AdmittedConnection, command: Command\)/gm)]

/**
 * The runtime compiles a function that is not hot again after each full collection a few seconds on; a command pays for the
 * function that holds its case. One function held every command (280 KB of source) and a command after a pause paid about 40 ms.
 */
const SLICE_MAX_BYTES = 40_000

test("every command case lives in a command slice small enough to compile again cheaply", () => {
  expect(slices.length).toBeGreaterThan(1)
  for (let at = 0; at < slices.length; at++) {
    const start = slices[at]!.index!
    const end = at + 1 < slices.length ? slices[at + 1]!.index! : source.indexOf("\n  const releases = createReleaseControl(", start)
    expect(end).toBeGreaterThan(start)
    expect({ slice: slices[at]![1], bytes: end - start <= SLICE_MAX_BYTES }).toEqual({ slice: slices[at]![1], bytes: true })
  }
})

test("the dispatcher tries every slice, and each slice answers UNHANDLED for a command it does not hold", () => {
  const listed = /commandSlices \?\?= \[([^\]]+)\]/.exec(source)?.[1]?.split(",").map((name) => name.trim())
  expect(listed).toEqual(slices.map((slice) => slice[1]!))
  for (let at = 0; at < slices.length; at++) {
    const start = slices[at]!.index!
    const end = at + 1 < slices.length ? slices[at + 1]!.index! : source.indexOf("\n  const releases = createReleaseControl(", start)
    expect(source.slice(start, end)).toContain("      default: return UNHANDLED\n")
  }
})

test("no command case is left outside the slices", () => {
  const first = slices[0]!.index!
  const handle = source.indexOf("  async function handle(connection: Connection, command: Command, localHome = false) {")
  expect(handle).toBeGreaterThan(-1)
  // Between the start of `handle` and the first slice only the admission checks run; a top-level `case` there would be a switch the slices miss.
  expect(source.slice(handle, first)).not.toMatch(/^      case "/m)
})
