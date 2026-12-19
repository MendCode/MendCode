import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createHubCode } from "../src/sync/hub-code"

const made: string[] = []
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function scratch() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "hub-code-")))
  made.push(dir)
  return dir
}

function git(cwd: string, ...args: string[]) {
  const done = Bun.spawnSync(["git", "-C", cwd, "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { stdout: "pipe", stderr: "pipe" })
  if (done.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${done.stderr.toString()}`)
  return done.stdout.toString().trim()
}

/** A bare repository (the shared remote) with `main` and a pushed work branch, as `mendcode move` leaves it. */
function remoteWithWork() {
  const root = scratch()
  const origin = path.join(root, "app.git")
  const work = path.join(root, "work")
  git(root, "init", "-q", "--bare", "-b", "main", origin)
  git(root, "init", "-q", "-b", "main", work)
  writeFileSync(path.join(work, "a.txt"), "one\n")
  git(work, "add", ".")
  git(work, "commit", "-q", "-m", "first")
  git(work, "remote", "add", "origin", origin)
  git(work, "push", "-q", "origin", "main")
  writeFileSync(path.join(work, "a.txt"), "two\n")
  git(work, "commit", "-q", "-am", "work in progress")
  const sha = git(work, "rev-parse", "HEAD")
  git(work, "push", "-q", "origin", `${sha}:refs/heads/mend/wip-main-1`)
  return { origin, sha }
}

async function ready(code: ReturnType<typeof createHubCode>, snapshot: Parameters<ReturnType<typeof createHubCode>["start"]>[0]) {
  for (let i = 0; i < 200; i++) {
    const job = code.start(snapshot)
    if (job.state !== "working") return job
    await Bun.sleep(25)
  }
  throw new Error("the snapshot never got ready")
}

describe("the hub gets a moved chat's code ready", () => {
  test("a project the hub lacks is cloned into its first code folder and the work is checked out beside the clone, the clone left on its branch", async () => {
    const { origin, sha } = remoteWithWork()
    const home = scratch()
    const roots = [path.join(home, "Code"), path.join(home, "code")]
    const code = createHubCode({ find: async () => undefined, codeRoots: () => roots })
    const snapshot = { url: origin, project: { id: "example.com/org/app", rel: "" }, branch: "mend/wip-main-1", sha }
    expect(code.start(snapshot)).toEqual({ state: "working" })
    const job = await ready(code, snapshot)
    const worktree = path.join(home, "Code", `app-${sha.slice(0, 7)}`)
    expect(job).toEqual({ state: "ready", directory: worktree })
    expect(readFileSync(path.join(worktree, "a.txt"), "utf8")).toBe("two\n")
    expect(readFileSync(path.join(home, "Code", "app", "a.txt"), "utf8")).toBe("one\n")
    expect(code.prepared(worktree)).toBe(true)
    expect(code.prepared(path.join(home, "Code", "app"))).toBe(false)
  })

  test("an existing clone is used as it is, and the same snapshot asked again answers the same folder", async () => {
    const { origin, sha } = remoteWithWork()
    const home = scratch()
    const clone = path.join(home, "projects", "app")
    mkdirSync(path.dirname(clone), { recursive: true })
    git(home, "clone", "-q", origin, clone)
    const code = createHubCode({ find: async () => clone, codeRoots: () => [path.join(home, "Code")] })
    const snapshot = { url: origin, project: { id: "example.com/org/app", rel: "src" }, branch: "mend/wip-main-1", sha }
    const job = await ready(code, snapshot)
    expect(job).toEqual({ state: "ready", directory: path.join(`${clone}-${sha.slice(0, 7)}`, "src") })
    expect(existsSync(path.join(home, "Code"))).toBe(false)
    expect(code.start(snapshot)).toEqual(job)
  })

  test("two chats of one repository at the same commit, from different folders, each get their own folder", async () => {
    const { origin, sha } = remoteWithWork()
    const home = scratch()
    const clone = path.join(home, "projects", "app")
    mkdirSync(path.dirname(clone), { recursive: true })
    git(home, "clone", "-q", origin, clone)
    const code = createHubCode({ find: async () => clone, codeRoots: () => [path.join(home, "Code")] })
    const base = { url: origin, branch: "mend/wip-main-1", sha }
    const first = await ready(code, { ...base, project: { id: "example.com/org/app", rel: "packages/a" } })
    const second = await ready(code, { ...base, project: { id: "example.com/org/app", rel: "packages/b" } })
    expect(first).toEqual({ state: "ready", directory: path.join(`${clone}-${sha.slice(0, 7)}`, "packages/a") })
    expect(second).toEqual({ state: "ready", directory: path.join(`${clone}-${sha.slice(0, 7)}`, "packages/b") })
  })

  test("two folders of one repository asked for at once share the one worktree: neither fails creating it twice", async () => {
    const { origin, sha } = remoteWithWork()
    const home = scratch()
    const clone = path.join(home, "projects", "app")
    mkdirSync(path.dirname(clone), { recursive: true })
    git(home, "clone", "-q", origin, clone)
    const code = createHubCode({ find: async () => clone, codeRoots: () => [path.join(home, "Code")] })
    const base = { url: origin, branch: "mend/wip-main-1", sha }
    const a = { ...base, project: { id: "example.com/org/app", rel: "packages/a" } }
    const b = { ...base, project: { id: "example.com/org/app", rel: "packages/b" } }
    expect(code.start(a)).toEqual({ state: "working" })
    expect(code.start(b)).toEqual({ state: "working" })
    const worktree = `${clone}-${sha.slice(0, 7)}`
    expect(await ready(code, a)).toEqual({ state: "ready", directory: path.join(worktree, "packages/a") })
    expect(await ready(code, b)).toEqual({ state: "ready", directory: path.join(worktree, "packages/b") })
  })

  test("a failure is answered once with what failed, and asking again tries again", async () => {
    const home = scratch()
    const code = createHubCode({ find: async () => undefined, codeRoots: () => [path.join(home, "Code")] })
    const snapshot = { url: path.join(home, "missing.git"), project: { id: "example.com/org/app", rel: "" }, branch: "mend/wip-main-1", sha: "0".repeat(40) }
    const job = await ready(code, snapshot)
    expect(job.state).toBe("failed")
    expect((job as { reason: string }).reason).toContain("cloning example.com/org/app")
    expect(code.start(snapshot)).toEqual({ state: "working" })
    await ready(code, snapshot)
  })
})
