import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { addWorktree, WORKTREE_MIN_FREE_BYTES, WORKTREE_WARN_FREE_BYTES, worktreeDiskCheck } from "../src/light-worktree"

const temporary: string[] = []
afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true })
  delete process.env.MENDCODE_LIGHT_WORKTREES
})

const ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.invalid" }
async function git(directory: string, ...argv: string[]) {
  const child = Bun.spawn(["git", "-C", directory, ...argv], { stdout: "pipe", stderr: "pipe", env: ENV })
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  if (code !== 0) throw new Error(`git ${argv.join(" ")} failed: ${stderr}`)
  return stdout.trimEnd()
}

/** A committed project with installed dependencies, then left mid-edit: a changed, a deleted and an untracked file, and build output. */
async function fixture() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "mend-light-")))
  temporary.push(root)
  const project = path.join(root, "project")
  mkdirSync(path.join(project, "src"), { recursive: true })
  writeFileSync(path.join(project, ".gitignore"), "node_modules/\ndist/\n.venv/\n")
  writeFileSync(path.join(project, "package.json"), "{\"name\":\"app\"}\n")
  writeFileSync(path.join(project, "src", "a.ts"), "export const a = 1\n")
  writeFileSync(path.join(project, "src", "b.ts"), "export const b = 2\n")
  await git(project, "init", "-q", "-b", "main")
  await git(project, "add", "-A")
  await git(project, "commit", "-q", "-m", "base")
  mkdirSync(path.join(project, "node_modules", "dep"), { recursive: true })
  writeFileSync(path.join(project, "node_modules", "dep", "index.js"), "module.exports = 1\n")
  mkdirSync(path.join(project, "dist"))
  writeFileSync(path.join(project, "dist", "out.js"), "stale build\n")
  mkdirSync(path.join(project, ".venv"))
  writeFileSync(path.join(project, ".venv", "pyvenv.cfg"), "home = /usr/bin\n")
  writeFileSync(path.join(project, "src", "a.ts"), "export const a = 'edited, not committed'\n")
  rmSync(path.join(project, "src", "b.ts"))
  writeFileSync(path.join(project, "src", "scratch.ts"), "untracked\n")
  return { root, project, target: path.join(root, "worktrees", "one") }
}

const ROOMY = 100 * 1024 ** 3

describe("light worktrees", () => {
  test("the worktree holds exactly the base commit plus the shared node_modules, never the checkout's edits or build output", async () => {
    const { project, target } = await fixture()
    const added = await addWorktree({ repo: path.join(project, "src"), target, base: "HEAD", freeBytes: ROOMY })
    expect(added).toMatchObject({ ok: true })
    expect(await git(target, "status", "--porcelain", "--untracked-files=all")).toBe("")
    expect(readFileSync(path.join(target, "src", "a.ts"), "utf8")).toBe("export const a = 1\n")
    expect(readFileSync(path.join(target, "src", "b.ts"), "utf8")).toBe("export const b = 2\n")
    expect(existsSync(path.join(target, "src", "scratch.ts"))).toBe(false)
    expect(existsSync(path.join(target, "dist"))).toBe(false)
    expect(existsSync(path.join(target, ".venv"))).toBe(false)
    // Dependencies come along only where the file system can share their blocks; a plain checkout has none.
    expect(existsSync(path.join(target, "node_modules", "dep", "index.js"))).toBe(added.ok && added.light)
    if (process.platform === "darwin") expect(added).toMatchObject({ light: true })
    // The source checkout is untouched.
    expect(readFileSync(path.join(project, "src", "a.ts"), "utf8")).toContain("edited")
    expect(existsSync(path.join(project, "src", "scratch.ts"))).toBe(true)
    expect(await git(target, "rev-parse", "HEAD")).toBe(await git(project, "rev-parse", "HEAD"))
  })

  test("a branch is made at the base, and an existing branch fails as git would", async () => {
    const { project, target } = await fixture()
    expect(await addWorktree({ repo: project, target, base: "HEAD", branch: "mend/task-1", freeBytes: ROOMY })).toMatchObject({ ok: true })
    expect(await git(target, "branch", "--show-current")).toBe("mend/task-1")
    const again = await addWorktree({ repo: project, target: `${target}-2`, base: "HEAD", branch: "mend/task-1", freeBytes: ROOMY })
    expect(again.ok).toBe(false)
    expect(existsSync(`${target}-2`)).toBe(false)
  })

  test("dependencies are not shared when the base's manifests differ from the checkout's", async () => {
    const { project, target } = await fixture()
    writeFileSync(path.join(project, "package.json"), "{\"name\":\"app\",\"dependencies\":{\"dep\":\"2\"}}\n")
    expect(await addWorktree({ repo: project, target, base: "HEAD", freeBytes: ROOMY })).toMatchObject({ ok: true })
    expect(existsSync(path.join(target, "node_modules"))).toBe(false)
    expect(readFileSync(path.join(target, "package.json"), "utf8")).toBe("{\"name\":\"app\"}\n")
  })

  test("dependencies are not shared when only the checkout has a lockfile or a package, committed or not", async () => {
    for (const { file, committed } of [{ file: "bun.lock", committed: false }, { file: "packages/new/package.json", committed: true }]) {
      const { project, target } = await fixture()
      mkdirSync(path.dirname(path.join(project, file)), { recursive: true })
      writeFileSync(path.join(project, file), "{}\n")
      if (committed) { await git(project, "add", file); await git(project, "commit", "-q", "-m", "more") }
      expect(await addWorktree({ repo: project, target, base: committed ? "HEAD~1" : "HEAD", freeBytes: ROOMY })).toMatchObject({ ok: true })
      expect(existsSync(path.join(target, "node_modules"))).toBe(false)
      expect(existsSync(path.join(target, file))).toBe(false)
    }
  })

  test("with light worktrees turned off the plain checkout runs", async () => {
    const { project, target } = await fixture()
    process.env.MENDCODE_LIGHT_WORKTREES = "0"
    expect(await addWorktree({ repo: project, target, base: "HEAD", freeBytes: ROOMY })).toEqual({ ok: true, light: false })
    expect(existsSync(path.join(target, "node_modules"))).toBe(false)
    expect(await git(target, "status", "--porcelain")).toBe("")
  })

  test("a nearly full disk refuses a new worktree and a low one warns", async () => {
    const { project, target } = await fixture()
    const refused = await addWorktree({ repo: project, target, base: "HEAD", freeBytes: WORKTREE_MIN_FREE_BYTES - 1 })
    expect(refused.ok).toBe(false)
    expect(!refused.ok && refused.message).toContain("mendcode worktrees gc")
    expect(existsSync(target)).toBe(false)
    const warned = await addWorktree({ repo: project, target, base: "HEAD", freeBytes: WORKTREE_WARN_FREE_BYTES - 1 })
    expect(warned).toMatchObject({ ok: true, warning: expect.stringContaining("free on the disk") })
    expect(worktreeDiskCheck("/", undefined)).toEqual({ ok: true })
  })
})
