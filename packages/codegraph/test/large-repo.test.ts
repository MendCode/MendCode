import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { createIndexer, indexStatus } from "../src/indexer"
import { createCodeGraphTools } from "../src/tools"
import { walkProject } from "../src/walk"

const root = realpathSync(mkdtempSync(join(tmpdir(), "mcev-large-repo-")))
afterAll(() => rmSync(root, { recursive: true, force: true }))
let counter = 0
const signal = new AbortController().signal

function write(file: string, text: string) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}
const source = (name: string) => `export function ${name}() { return 1 }\n`
/** A repository's `.git` folder, with the origin a clone records. */
function repo(dir: string, origin?: string) {
  write(join(dir, ".git", "HEAD"), "ref: refs/heads/main\n")
  write(join(dir, ".git", "config"), origin ? `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${origin}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n` : "[core]\n\tbare = false\n")
}
/** A linked worktree of `main`, as `git worktree add` leaves it: a `.git` file naming the main repository's worktree record. */
function worktree(dir: string, main: string, name: string) {
  write(join(main, ".git", "worktrees", name, "HEAD"), "ref: refs/heads/main\n")
  write(join(dir, ".git"), `gitdir: ${join(main, ".git", "worktrees", name)}\n`)
}

/**
 * A project folder shaped like a large monorepo workspace: a small root repository that ignores `app/`, the app as a nested repository
 * of its own (with `node_modules` and a vendored copy), a folder of agent worktrees of the app each holding a full copy, and a second
 * clone of the app.
 */
function workspace() {
  const dir = join(root, `workspace${counter++}`)
  repo(dir, "git@example.com:org/workspace.git")
  write(join(dir, ".gitignore"), "/app/\nnode_modules/\n")
  write(join(dir, "tools", "release.ts"), source("release"))
  const app = join(dir, "app")
  repo(app, "git@example.com:org/app.git")
  write(join(app, ".gitignore"), "node_modules\ngen/\n")
  for (const name of ["server", "web", "shared"]) write(join(app, "src", `${name}.ts`), source(name))
  write(join(app, "node_modules", "dep", "index.js"), "module.exports = 1\n")
  write(join(app, "gen", "client.ts"), source("generatedClient"))
  for (const name of ["fix-a", "fix-b", "feature-c"]) {
    const copy = join(dir, "app-wt", name)
    worktree(copy, app, name)
    for (const file of ["server", "web", "shared", "extra"]) write(join(copy, "src", `${file}.ts`), source(`${file}Copy`))
    write(join(copy, "node_modules", "dep", "index.js"), "module.exports = 1\n")
  }
  const clone = join(dir, "app-clone")
  repo(clone, "git@example.com:org/app.git")
  write(join(clone, "src", "server.ts"), source("serverClone"))
  write(join(dir, ".claude", "worktrees", "agent", "src", "x.ts"), source("hidden"))
  return dir
}

describe("the graph counts only real source", () => {
  test("worktrees and a second clone of a repository in the folder are skipped; the nested repository is indexed under its own ignores", async () => {
    const dir = workspace()
    const walk = await walkProject({ cwd: dir, signal, maxFiles: 100 })
    expect([...walk.files.keys()].sort()).toEqual(["app/src/server.ts", "app/src/shared.ts", "app/src/web.ts", "tools/release.ts"])
    expect(walk.found).toBe(4)
  })

  test("in a folder of worktrees whose repository lives elsewhere, one copy is indexed, not each", async () => {
    const dir = join(root, `lanes${counter++}`)
    const main = join(root, `main${counter++}`)
    repo(main)
    for (const name of ["one", "two", "three"]) {
      worktree(join(dir, name), main, name)
      write(join(dir, name, "src", "a.ts"), source("a"))
    }
    const walk = await walkProject({ cwd: dir, signal, maxFiles: 100 })
    expect([...walk.files.keys()]).toEqual(["one/src/a.ts"])
  })

  test("a session inside one worktree indexes that worktree", async () => {
    const dir = workspace()
    const walk = await walkProject({ cwd: join(dir, "app-wt", "fix-a"), signal, maxFiles: 100 })
    expect([...walk.files.keys()].sort()).toEqual(["src/extra.ts", "src/server.ts", "src/shared.ts", "src/web.ts"])
  })

  test("a worktree the scope names is indexed though its main checkout is in the folder; a folder of them whose main is left out gives one copy", async () => {
    const dir = workspace()
    const files = async (...scope: string[]) => [...(await walkProject({ cwd: dir, signal, maxFiles: 100, scope })).files.keys()].sort()
    const copy = (name: string) => ["extra", "server", "shared", "web"].map((file) => `app-wt/${name}/src/${file}.ts`)
    expect(await files("app-wt/fix-a")).toEqual(copy("fix-a"))
    expect(await files("app-wt/./fix-a/src/")).toEqual(copy("fix-a"))
    expect((await files("app-wt")).map((file) => file.split("/")[1]).filter((name, at, all) => all.indexOf(name) === at)).toHaveLength(1)
    expect(await files("app", "app-wt")).toEqual(await files("app"))
  })

  test("a .graphignore leaves a nested repository out, which a .gitignore does not; its rules hold inside one too", async () => {
    const dir = workspace()
    write(join(dir, ".graphignore"), "web.ts\n")
    const keys = async () => [...(await walkProject({ cwd: dir, signal, maxFiles: 100 })).files.keys()].sort()
    expect(await keys()).toEqual(["app/src/server.ts", "app/src/shared.ts", "tools/release.ts"])
    write(join(dir, ".graphignore"), "app/\napp-clone/\n")
    expect(await keys()).toEqual(["tools/release.ts"])
  })

  test(".gitignore, .graphignore and the repository's .git/info/exclude are respected", async () => {
    const dir = join(root, `ignores${counter++}`)
    repo(dir)
    write(join(dir, ".gitignore"), "*.log.ts\nout/\n")
    write(join(dir, ".graphignore"), "fixtures/\n")
    write(join(dir, ".git", "info", "exclude"), "scratch.ts\n")
    write(join(dir, "src", "graphignore-nested", ".graphignore"), "skip.ts\n")
    for (const file of ["src/keep.ts", "src/debug.log.ts", "out/bundle.ts", "fixtures/big.ts", "scratch.ts", "src/graphignore-nested/skip.ts", "src/graphignore-nested/kept.ts"]) write(join(dir, file), source("x"))
    write(join(dir, "vendor", "lib.go"), "package lib\n")
    write(join(dir, "go.mod"), "module example.com/x\n")
    const walk = await walkProject({ cwd: dir, signal, maxFiles: 100 })
    expect([...walk.files.keys()].sort()).toEqual(["src/graphignore-nested/kept.ts", "src/keep.ts"])
  })
})

describe("over the cap the graph is partial and says so", () => {
  /** `count` sources under `top/` folders; file `i` was last changed `i` minutes after the first. */
  function sized(count: number) {
    const dir = join(root, `sized${counter++}`)
    repo(dir)
    for (let i = 0; i < count; i++) {
      const file = join(dir, i < 3 ? "small" : "big", `f${String(i).padStart(2, "0")}.ts`)
      write(file, source(`f${i}`))
      const at = new Date(1_700_000_000_000 + i * 60_000)
      utimesSync(file, at, at)
    }
    return dir
  }

  test("the most recently changed files are kept, in walk order, with the count found and a folder that fits", async () => {
    const dir = sized(8)
    const walk = await walkProject({ cwd: dir, signal, maxFiles: 4 })
    expect([...walk.files.keys()]).toEqual(["big/f04.ts", "big/f05.ts", "big/f06.ts", "big/f07.ts"])
    expect(walk).toMatchObject({ found: 8, foundMore: false, partial: true, suggest: "small" })
  })

  test("a newer file past the first twice-the-cap is still kept; the walk stops at ten times the cap and says the count is a lower bound", async () => {
    const dir = sized(24)
    expect([...(await walkProject({ cwd: dir, signal, maxFiles: 4 })).files.keys()]).toEqual(["big/f20.ts", "big/f21.ts", "big/f22.ts", "big/f23.ts"])
    const walk = await walkProject({ cwd: dir, signal, maxFiles: 2 })
    expect(walk.files.size).toBe(2)
    expect(walk).toMatchObject({ found: 20, foundMore: true, partial: true })
  })

  test("the index status and every lookup carry the honest count; a scope indexes only its folders", async () => {
    const dir = sized(8)
    let scope: string[] | undefined
    const indexer = createIndexer({ cacheDir: join(root, `cache${counter++}`), now: () => 1, maxFiles: 4, walkOptions: () => ({ scope }) })
    const graph = await indexer.graph({ cwd: dir, signal })
    expect(indexStatus(graph)).toMatchObject({ files: 4, found: 8, partial: true, suggest: "small" })
    const tools = createCodeGraphTools({ cacheDir: "unused", indexer })
    const find = tools.find((tool) => tool.name === "graph_find")!
    const result = await find.execute(find.args.parse({ query: "f7" }), { cwd: dir, signal } as Parameters<typeof find.execute>[1])
    expect(result.output).toContain("4 of 8 source files indexed")
    // The cut survives a reload from the cache file.
    const reloaded = await createIndexer({ cacheDir: dirname(indexer.cachePath(dir)), now: () => 1, maxFiles: 4 }).cached(dir)
    expect(reloaded).toMatchObject({ found: 8, suggest: "small" })
    scope = ["small"]
    const scoped = await indexer.graph({ cwd: dir, signal })
    expect([...scoped.files.keys()]).toEqual(["small/f00.ts", "small/f01.ts", "small/f02.ts"])
    expect(indexStatus(scoped).found).toBeUndefined()
  })
})
