import { describe, expect, test } from "bun:test"
import path from "node:path"
import { helpAnswer, printHelp, unpackHelpTable, type HelpTable } from "../src/fast-help"
import { packHelpTable } from "../src/fast-help-table"
import { HELP_GROUPS } from "../src/help-index"
import { captureHelpTable } from "../../../scripts/help-table"

const root = path.resolve(import.meta.dir, "../../..")
const table: HelpTable = { texts: ["index\n", "session help\n"], answers: { "--help": 0, help: 0, "session --help": 1 } }

describe("the binary's help answers", () => {
  test("an argument list the build captured gets that answer; any other runs the full program", () => {
    expect(helpAnswer(["--help"], table)).toBe("index\n")
    expect(helpAnswer(["session", "--help"], table)).toBe("session help\n")
    expect(helpAnswer(["session", "list", "--help"], table)).toBeUndefined()
    expect(helpAnswer(["--dir", "--help"], table)).toBeUndefined()
    expect(printHelp(["memory", "--help"], { table, write: () => { throw new Error("nothing is written") } })).toBe(false)
  })

  test("the packed table the binary carries reads back as captured; no table means every argument runs the full program", () => {
    expect(unpackHelpTable(packHelpTable(table))).toEqual(table)
    expect(helpAnswer(["--help"], unpackHelpTable(""))).toBeUndefined()
  })

  test("an answer is written whole when the descriptor takes it in pieces", () => {
    const written: number[] = []
    expect(printHelp(["session", "--help"], { table, write: (bytes) => { written.push(...bytes.subarray(0, 3)); return Math.min(3, bytes.length) } })).toBe(true)
    expect(new TextDecoder().decode(new Uint8Array(written))).toBe("session help\n")
  })

  test("a reader that closed early ends the answer quietly", () => {
    expect(printHelp(["--help"], { table, write: () => { throw Object.assign(new Error("broken pipe"), { code: "EPIPE" }) } })).toBe(true)
  })

  test("the build captures every listed command's help, the index and the version from the full program", async () => {
    const captured = await captureHelpTable({ root, jobs: 4 })
    const listed = HELP_GROUPS.flatMap((group) => group.entries.map((entry) => entry.command))
    for (const command of listed) expect([command, helpAnswer([command, "--help"], captured) !== undefined, helpAnswer(["help", command], captured) !== undefined]).toEqual([command, true, true])
    expect(helpAnswer(["--help"], captured)).toStartWith("mendcode - terminal coding harness")
    expect(helpAnswer(["--version"], captured)).toMatch(/^\S+ \(.+\)\n$/)
    expect(helpAnswer(["customize", "--help"], captured)).toBe(helpAnswer(["help", "customize"], captured))
  }, 120_000)
})
