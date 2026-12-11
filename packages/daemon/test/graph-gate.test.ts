import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { AUTO_INDEX_MAX_FILES, createIndexGate } from "@mendcode/codegraph"
import { createCodegraphStatus } from "../src/codegraph-status"
import { GRAPH_TOOL_PATTERNS, hiddenGraphTools } from "../src/graph-gate"

const temps: string[] = []
afterEach(() => { for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function folders() {
  const root = mkdtempSync(path.join(tmpdir(), "mendcode-graph-gate-"))
  temps.push(root)
  const home = path.join(root, "home")
  mkdirSync(home)
  return { root, home }
}

describe("which sessions list the code graph tools", () => {
  test("a repository over the automatic cap keeps them listed, with no skipped state: its graph is partial, not absent", async () => {
    const { root, home } = folders()
    const repo = path.join(root, "big")
    mkdirSync(path.join(repo, ".git"), { recursive: true })
    mkdirSync(path.join(repo, "src"))
    for (let index = 0; index <= AUTO_INDEX_MAX_FILES; index++) writeFileSync(path.join(repo, "src", `m${index}.ts`), "")
    const status = createCodegraphStatus()
    const gate = createIndexGate({ home })
    // The full verdict first: a gate that measured the size would now know the folder is large.
    expect(await gate.check({ cwd: repo, mode: "auto" })).toEqual({ index: true })
    expect(hiddenGraphTools({ gate, mode: "auto", status, directory: repo })).toEqual([])
    expect(hiddenGraphTools({ gate, mode: "auto", status, directory: path.join(repo, "src") })).toEqual([])
    expect(status.snapshot()).toEqual([])
  })

  test("a folder the gate skips hides them and tells the footer why, once", () => {
    const { root, home } = folders()
    const loose = path.join(root, "notes")
    mkdirSync(loose)
    const status = createCodegraphStatus()
    const published: unknown[] = []
    status.subscribe((event) => void published.push(event))
    const gate = createIndexGate({ home })
    expect(hiddenGraphTools({ gate, mode: "auto", status, directory: loose })).toEqual(GRAPH_TOOL_PATTERNS)
    expect(hiddenGraphTools({ gate, mode: "auto", status, directory: loose })).toEqual(GRAPH_TOOL_PATTERNS)
    expect(published).toEqual([{ directory: loose, state: "skipped", reason: "no git repo" }])
    // `/graph on` lists them there too.
    expect(hiddenGraphTools({ gate, mode: "on", status, directory: loose })).toEqual([])
  })
})
