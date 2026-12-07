import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createProjectIndex } from "../src/sync/projects"

const made: string[] = []
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function scratch() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "sync-projects-")))
  made.push(dir)
  return dir
}

function clone(folder: string, url: string) {
  mkdirSync(folder, { recursive: true })
  for (const args of [["init", "-q"], ["remote", "add", "origin", url]]) {
    const done = Bun.spawnSync(["git", "-C", folder, ...args], { stdout: "ignore", stderr: "ignore" })
    if (done.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed`)
  }
}

describe("where the hub finds a handed-over chat's project", () => {
  test("a clone in a code folder that no chat has used yet is found by its git remote, whatever the folder's letter case", async () => {
    const home = scratch()
    clone(path.join(home, "Code", "Shop"), "git@github.com:Org/shop.git")
    const index = createProjectIndex({ directories: () => [], rules: [], now: () => 0, codeRoots: () => [path.join(home, "code"), path.join(home, "Code")] })
    expect(await index.resolve({ directory: "/Users/someone/Code/Shop", project: { id: "github.com/org/shop", rel: "" } })).toEqual({ directory: path.join(home, "Code", "Shop"), mapped: true })
    expect(await index.resolve({ directory: "/Users/someone/Code/Shop/src", project: { id: "github.com/org/shop", rel: "src" } })).toEqual({ directory: path.join(home, "Code", "Shop", "src"), mapped: true })
  })

  test("a folder with the same name but another repository is not taken for the project", async () => {
    const home = scratch()
    clone(path.join(home, "Code", "shop"), "https://github.com/someone-else/shop.git")
    const index = createProjectIndex({ directories: () => [], rules: [], now: () => 0, codeRoots: () => [path.join(home, "Code")] })
    expect((await index.resolve({ directory: "/nowhere/shop", project: { id: "github.com/org/shop", rel: "" } })).mapped).toBe(false)
  })
})
