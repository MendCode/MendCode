import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { commandKind, createRepoOverlap, kindOf, readHead, repositoryRoot } from "../src/repo-overlap"
import { foreignCall } from "../src/overlap-tools"

const made: string[] = []
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")))
function git(cwd: string, ...args: string[]) {
  const run = Bun.spawnSync(["git", "-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { env: clean, stdout: "pipe", stderr: "pipe" })
  if (run.exitCode !== 0) throw new Error(run.stderr.toString())
  return run.stdout.toString().trim()
}

/** A repository with two committed files. */
function repo() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "overlap-")))
  made.push(dir)
  git(dir, "init", "-q", "-b", "main")
  writeFileSync(path.join(dir, "a.ts"), "export const a = 1\n")
  writeFileSync(path.join(dir, "b.ts"), "export const b = 1\n")
  git(dir, "add", ".")
  git(dir, "commit", "-q", "-m", "init")
  return dir
}

const SESSIONS: Record<string, { title: string; parentId?: string }> = {
  ses_api: { title: "API work" },
  ses_docs: { title: "Docs" },
  ses_child: { title: "Fix tests", parentId: "ses_api" },
}

function tracker(enabled = () => true) {
  let now = 1_000_000
  const overlap = createRepoOverlap({ enabled, now: () => now, session: (id) => SESSIONS[id] })
  return { overlap, advance: (ms: number) => void (now += ms) }
}

describe("two shells at the same time in one repository", () => {
  test("both get a note naming the other and the file that changed meanwhile", async () => {
    const dir = repo()
    const { overlap } = tracker()
    const tests = await overlap.begin({ sessionId: "ses_api", cwd: dir, tool: "shell", command: "bun test" })
    const diff = await overlap.begin({ sessionId: "ses_docs", cwd: dir, tool: "shell", command: "git diff" })
    writeFileSync(path.join(dir, "a.ts"), "export const a = 2\n")
    const diffNote = await diff!.end("diff --git a/a.ts b/a.ts")
    const testNote = await tests!.end("1 pass")
    expect(diffNote?.line).toBe("[overlap] session «API work» ran `bun test` at the same time; a.ts changed meanwhile, and a change made by either may show in this result.")
    expect(testNote?.line).toBe("[overlap] session «Docs» ran `git diff` while this ran; a.ts changed meanwhile, so these results may mix both changes.")
    expect(testNote?.detail).toEqual(["session «Docs»: `git diff`", "changed meanwhile: a.ts"])
  })

  test("a write the first look already saw counts also when the file clock runs a few milliseconds behind", async () => {
    const dir = repo()
    const file = path.join(dir, "a.ts")
    // Linux stamps a file with the time of the last kernel tick: both looks see the same write, stamped just before the overlap began.
    const stamp = Date.now() - 4
    const overlap = createRepoOverlap({ enabled: () => true, now: () => 1_000_000, session: (id) => SESSIONS[id], dirty: async () => new Map([[file, ` M:19:${Math.max(stamp, Date.now() - 8)}`]]) })
    const tests = await overlap.begin({ sessionId: "ses_api", cwd: dir, tool: "shell", command: "bun test" })
    const diff = await overlap.begin({ sessionId: "ses_docs", cwd: dir, tool: "shell", command: "git diff" })
    expect((await diff!.end("diff --git a/a.ts b/a.ts"))?.line).toContain("a.ts changed meanwhile")
    await tests!.end("1 pass")
  })

  test("say nothing when no tracked file changed and HEAD stayed: there is nothing the other call could have mixed in", async () => {
    const dir = repo()
    const { overlap } = tracker()
    const one = await overlap.begin({ sessionId: "ses_api", cwd: dir, tool: "shell", command: "bun test" })
    const two = await overlap.begin({ sessionId: "ses_docs", cwd: dir, tool: "shell", command: "ls" })
    expect(await two!.end("a.ts b.ts")).toBeUndefined()
    expect(await one!.end("ok")).toBeUndefined()
  })

  test("a plain command whose output does not name the changed file gets no note", async () => {
    const dir = repo()
    const { overlap } = tracker()
    const one = await overlap.begin({ sessionId: "ses_api", cwd: dir, tool: "shell", command: "echo hi" })
    const two = await overlap.begin({ sessionId: "ses_docs", cwd: dir, tool: "shell", command: "sed -i '' s/1/2/ b.ts" })
    writeFileSync(path.join(dir, "b.ts"), "export const b = 2\n")
    expect(await one!.end("hi")).toBeUndefined()
    await two!.end("")
  })
})

describe("calls that do not overlap", () => {
  test("one after the other: no note", async () => {
    const dir = repo()
    const { overlap } = tracker()
    const one = await overlap.begin({ sessionId: "ses_api", cwd: dir, tool: "shell", command: "bun test" })
    writeFileSync(path.join(dir, "a.ts"), "export const a = 3\n")
    expect(await one!.end("a.ts failed")).toBeUndefined()
    const two = await overlap.begin({ sessionId: "ses_docs", cwd: dir, tool: "shell", command: "git status" })
    expect(await two!.end(" M a.ts")).toBeUndefined()
  })

  test("two worktrees of one repository are two roots: no note", async () => {
    const dir = repo()
    const other = path.join(dir, "..", `${path.basename(dir)}-wt`)
    made.push(other)
    git(dir, "worktree", "add", "-q", other, "-b", "side")
    expect(repositoryRoot(path.join(other))).toBe(other)
    const { overlap } = tracker()
    const one = await overlap.begin({ sessionId: "ses_api", cwd: dir, tool: "shell", command: "bun test" })
    const two = await overlap.begin({ sessionId: "ses_docs", cwd: other, tool: "shell", command: "git diff" })
    writeFileSync(path.join(other, "a.ts"), "export const a = 9\n")
    expect(await two!.end("diff --git a/a.ts b/a.ts")).toBeUndefined()
    expect(await one!.end("ok")).toBeUndefined()
  })

  test("a read-only tool is not tracked and never makes a shell's result carry a note", async () => {
    const dir = repo()
    const { overlap } = tracker()
    expect(kindOf("read")).toBeUndefined()
    expect(kindOf("graph_find")).toBeUndefined()
    expect(await overlap.begin({ sessionId: "ses_docs", cwd: dir, tool: "read" })).toBeUndefined()
    const shell = await overlap.begin({ sessionId: "ses_api", cwd: dir, tool: "shell", command: "bun test" })
    writeFileSync(path.join(dir, "a.ts"), "export const a = 4\n")
    expect(await shell!.end("a.ts")).toBeUndefined()
  })

  test("turned off, nothing is tracked", async () => {
    const dir = repo()
    const { overlap } = tracker(() => false)
    expect(await overlap.begin({ sessionId: "ses_api", cwd: dir, tool: "shell", command: "bun test" })).toBeUndefined()
  })
})

describe("edits", () => {
  test("a second edit of a file another edit is writing right now is refused, naming who", async () => {
    const dir = repo()
    const { overlap } = tracker()
    const first = await overlap.begin({ sessionId: "ses_docs", cwd: dir, tool: "edit", files: ["a.ts"] })
    const second = await overlap.begin({ sessionId: "ses_api", cwd: dir, tool: "edit", files: [path.join(dir, "a.ts")] })
    expect(second?.refuse).toBe("[overlap] Not applied: session «Docs» is editing a.ts right now. Wait for it, read a.ts again, then make your change on top of theirs.")
    const elsewhere = await overlap.begin({ sessionId: "ses_api", cwd: dir, tool: "edit", files: ["b.ts"] })
    expect(elsewhere?.refuse).toBeUndefined()
    await first!.end("ok")
    expect(await elsewhere!.end("ok")).toBeUndefined()
  })

  test("an edit of a file another session changed after this one read it is refused once, naming who, then goes through", async () => {
    const dir = repo()
    const { overlap, advance } = tracker()
    overlap.read({ sessionId: "ses_api", cwd: dir, files: ["a.ts"] })
    advance(1_000)
    const theirs = await overlap.begin({ sessionId: "ses_docs", cwd: dir, tool: "write", files: ["a.ts"] })
    await theirs!.end("ok")
    advance(120_000)
    const mine = await overlap.begin({ sessionId: "ses_api", cwd: dir, tool: "edit", files: ["a.ts"] })
    expect(mine?.refuse).toBe("[overlap] Not applied: a.ts changed after you last read it (session «Docs» edited it 2 min ago). Read it again and redo your change on the current text.")
    const retry = await overlap.begin({ sessionId: "ses_api", cwd: dir, tool: "edit", files: ["a.ts"] })
    expect(retry?.refuse).toBeUndefined()
    await retry!.end("ok")
  })

  test("where reads are reported, an edit from an old read stays refused until the file is read again", async () => {
    const dir = repo()
    const { overlap, advance } = tracker()
    overlap.read({ sessionId: "ses_api", cwd: dir, files: ["a.ts"] })
    advance(1_000)
    await (await overlap.begin({ sessionId: "ses_docs", cwd: dir, tool: "write", files: ["a.ts"] }))!.end("ok")
    advance(1_000)
    const edit = () => overlap.begin({ sessionId: "ses_api", cwd: dir, tool: "edit", files: ["a.ts"], reads: true })
    expect(edit()?.refuse).toContain("Read it again")
    expect(edit()?.refuse).toContain("Read it again")
    overlap.read({ sessionId: "ses_api", cwd: dir, files: ["a.ts"] })
    expect(edit()?.refuse).toBeUndefined()
  })

  test("a read told with its own time is as old as it was", async () => {
    const dir = repo()
    const { overlap } = tracker()
    await (await overlap.begin({ sessionId: "ses_docs", cwd: dir, tool: "write", files: ["a.ts"] }))!.end("ok")
    overlap.read({ sessionId: "ses_api", cwd: dir, files: ["a.ts"], at: 999_000 })
    expect(overlap.begin({ sessionId: "ses_api", cwd: dir, tool: "edit", files: ["a.ts"], reads: true })?.refuse).toContain("Read it again")
  })

  test("a file this session read after the other's write is not stale", async () => {
    const dir = repo()
    const { overlap, advance } = tracker()
    const theirs = await overlap.begin({ sessionId: "ses_docs", cwd: dir, tool: "edit", files: ["a.ts"] })
    await theirs!.end("ok")
    advance(1_000)
    overlap.read({ sessionId: "ses_api", cwd: dir, files: ["a.ts"] })
    expect((await overlap.begin({ sessionId: "ses_api", cwd: dir, tool: "edit", files: ["a.ts"] }))?.refuse).toBeUndefined()
  })

  test("a test run while another session edits a file: results may mix both changes", async () => {
    const dir = repo()
    const { overlap } = tracker()
    const run = await overlap.begin({ sessionId: "ses_api", cwd: dir, tool: "shell", command: "bun run typecheck" })
    const edit = await overlap.begin({ sessionId: "ses_docs", cwd: dir, tool: "edit", files: ["b.ts"] })
    writeFileSync(path.join(dir, "b.ts"), "export const b = 5\n")
    expect(await edit!.end("ok")).toBeUndefined()
    expect((await run!.end("0 errors"))?.line).toBe("[overlap] session «Docs» edited b.ts while this ran; b.ts changed meanwhile, so these results may mix both changes.")
  })
})

describe("git and relations", () => {
  test("HEAD moved by another actor's commit during a call is said; the committer's own result is not", async () => {
    const dir = repo()
    const { overlap } = tracker()
    const tests = await overlap.begin({ sessionId: "ses_child", cwd: dir, tool: "shell", command: "bun test" })
    const commit = await overlap.begin({ sessionId: "ses_api", cwd: dir, tool: "shell", command: "git commit -am wip" })
    const before = readHead(dir)
    writeFileSync(path.join(dir, "a.ts"), "export const a = 7\n")
    git(dir, "commit", "-qam", "wip")
    const after = readHead(dir)
    expect(after).not.toBe(before)
    expect(await commit!.end("1 file changed")).toBeUndefined()
    const note = await tests!.end("ok")
    expect(note?.line).toBe(`[overlap] HEAD moved during this call (${before} → ${after}) while your parent session «API work» ran \`git commit -am wip\` at the same time: check the branch and status before going on.`)
  })

  test("a parent sees its sub-agent, a user's terminal command is named as the user's", async () => {
    const dir = repo()
    const { overlap } = tracker()
    const parent = await overlap.begin({ sessionId: "ses_api", cwd: dir, tool: "shell", command: "git status" })
    const child = await overlap.begin({ sessionId: "ses_child", cwd: dir, tool: "edit", files: ["a.ts"] })
    const user = await overlap.begin({ sessionId: "ses_docs", user: true, cwd: dir, tool: "shell", command: "make" })
    writeFileSync(path.join(dir, "a.ts"), "export const a = 8\n")
    await child!.end("ok")
    const note = await parent!.end(" M a.ts")
    expect(note?.line).toBe("[overlap] your sub-agent «Fix tests» edited a.ts (and 1 more) at the same time; a.ts changed meanwhile, and a change made by either may show in this result.")
    expect(note?.detail).toContain("you, in a terminal,: `make`")
    await user!.end("")
  })

  test("a session is marked as sharing while its call overlaps another, and listeners hear both changes", async () => {
    const dir = repo()
    const { overlap } = tracker()
    const heard: string[] = []
    overlap.onSharing((id) => heard.push(`${id}:${overlap.sharing(id)}`))
    const one = await overlap.begin({ sessionId: "ses_api", cwd: dir, tool: "shell", command: "ls" })
    expect(overlap.sharing("ses_api")).toBe(false)
    const two = await overlap.begin({ sessionId: "ses_docs", cwd: dir, tool: "shell", command: "ls" })
    expect(overlap.sharing("ses_api")).toBe(true)
    await one!.end("")
    expect(overlap.sharing("ses_docs")).toBe(false)
    await two!.end("")
    expect(heard).toEqual(["ses_api:true", "ses_docs:true", "ses_api:false", "ses_docs:false"])
  })
})

describe("classification", () => {
  test("commands that move HEAD, check, or show changes", () => {
    expect(commandKind("git rebase main")).toBe("git")
    expect(commandKind("cd x && git -C . stash")).toBe("git")
    expect(commandKind("bun test ./a.test.ts")).toBe("check")
    expect(commandKind("cargo build")).toBe("check")
    expect(commandKind("git status --short")).toBe("inspect")
    expect(commandKind("echo hi")).toBe("plain")
  })

  test("tool items of engines that run their own tools", () => {
    expect(foreignCall("editar src/a.ts, src/b.ts")).toEqual({ tool: "edit", files: ["src/a.ts", "src/b.ts"] })
    expect(foreignCall("bun test")).toEqual({ tool: "shell", command: "bun test" })
    expect(foreignCall("bash")).toEqual({ tool: "shell", command: "bash" })
    expect(foreignCall("read")).toBeUndefined()
    expect(foreignCall("github.search_issues")).toBeUndefined()
  })
})
