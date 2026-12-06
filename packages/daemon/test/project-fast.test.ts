import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fastGitMain, projectGitRoot } from "../src/project-git"
import { usageProject } from "../src/usage"

const cleanup: Array<() => void> = []
afterEach(() => { for (const close of cleanup.splice(0)) close() })

function sandbox() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "mend-pfast-")))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const git = (cwd: string, ...args: string[]) => {
  const result = Bun.spawnSync(["git", "-C", cwd, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
}

test("the main checkout is found without Git and agrees with Git for a repository, a subfolder and a linked worktree", async () => {
  const dir = sandbox(), repo = path.join(dir, "repo"), linked = path.join(dir, "linked")
  mkdirSync(path.join(repo, "src", "deep"), { recursive: true })
  git(repo, "init", "--quiet")
  git(repo, "commit", "--allow-empty", "--quiet", "-m", "first")
  git(repo, "worktree", "add", "--quiet", "-b", "side", linked)
  for (const place of [repo, path.join(repo, "src", "deep"), linked, path.join(linked)]) {
    const fast = fastGitMain(place), slow = await projectGitRoot(place)
    expect(fast?.main).toBe(repo)
    expect(slow?.main).toBe(fast!.main)
  }
})

test("a folder outside any repository, even one that does not exist, has no main checkout", () => {
  const dir = sandbox()
  mkdirSync(path.join(dir, "plain"))
  expect(fastGitMain(path.join(dir, "plain"))).toBeNull()
  expect(fastGitMain(path.join(dir, "gone", "deeper"))).toBeNull()
})

test("a worktree whose main checkout is gone is left to Git", () => {
  const dir = sandbox(), lost = path.join(dir, "lost")
  mkdirSync(lost)
  writeFileSync(path.join(lost, ".git"), "gitdir: /nonexistent/.git/worktrees/lost\n")
  expect(fastGitMain(lost)).toBeUndefined()
})

test("project identities found with a shared walk memory equal the ones found alone", () => {
  const dir = sandbox(), repo = path.join(dir, "repo")
  mkdirSync(path.join(repo, ".git"), { recursive: true })
  mkdirSync(path.join(repo, "a", "b"), { recursive: true })
  mkdirSync(path.join(dir, "plain", "x"), { recursive: true })
  const walks = new Map()
  for (const place of [path.join(repo, "a", "b"), repo, path.join(repo, "a"), path.join(dir, "plain", "x"), path.join(dir, "plain"), path.join(dir, "missing", "y"), path.join(repo, "a", "b")]) {
    expect(usageProject(place, walks)).toEqual(usageProject(place))
  }
})
