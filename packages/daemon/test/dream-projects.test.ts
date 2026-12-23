import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import path from "node:path"
import { createFauxEngine } from "@mendcode/engine-faux"
import { createVirtualClock } from "@mendcode/kernel"
import { createClient } from "@mendcode/client"
import type { SessionId } from "@mendcode/protocol"
import { startDaemon } from "../src"
import { dreamEligibleDirectory, dreamProjectSkip, hasNewMaterial } from "../src/dream-projects"

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

/** A folder outside the OS temp dir (tests live in it), so the eligibility rules themselves are exercised. */
function realFolder() {
  const root = path.join(homedir(), ".cache", "mendcode-dream-projects-test")
  mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(path.join(root, "p-"))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

describe("which folders Dream runs on by itself", () => {
  test("temporary folders, missing folders and relative paths are not projects", () => {
    expect(dreamEligibleDirectory(path.join(tmpdir(), "mend-replay-1"))).toBe(false)
    expect(dreamEligibleDirectory(path.join(realpathSync(tmpdir()), "x"))).toBe(false)
    expect(dreamEligibleDirectory("/private/tmp/mend-replay-9")).toBe(false)
    expect(dreamEligibleDirectory(path.join(homedir(), ".cache", "mendcode-no-such-folder-xyz"))).toBe(false)
    expect(dreamEligibleDirectory("relative/dir")).toBe(false)
  })
  test("a plain folder is a project; a linked worktree (its .git is a file) and the data directory are not", () => {
    const plain = realFolder()
    expect(dreamEligibleDirectory(plain)).toBe(true)
    mkdirSync(path.join(plain, ".git"))
    expect(dreamEligibleDirectory(plain)).toBe(true)
    const linked = realFolder()
    writeFileSync(path.join(linked, ".git"), "gitdir: /elsewhere/.git/worktrees/x\n")
    expect(dreamEligibleDirectory(linked)).toBe(false)
    expect(dreamEligibleDirectory(plain, { dataDir: path.dirname(plain) })).toBe(false)
  })
  test("a scheduled run needs a real project: a full git checkout, never the home folder, hidden, Library, secrets or tool-clone folders", () => {
    // A home of its own, outside the OS temp dir, so the rules run on real folders.
    const home = realFolder()
    const make = (relative: string, git?: "dir" | "file") => {
      const dir = path.join(home, relative)
      mkdirSync(dir, { recursive: true })
      if (git === "dir") mkdirSync(path.join(dir, ".git"), { recursive: true })
      if (git === "file") writeFileSync(path.join(dir, ".git"), "gitdir: /elsewhere/.git/worktrees/x\n")
      return dir
    }
    const skip = (dir: string) => dreamProjectSkip(dir, { home })
    expect(skip(make("Code/app", "dir"))).toBeUndefined()
    expect(skip(make("Code/app/packages/web"))).toBeUndefined()
    expect(skip(home)).toBe("the home folder or a folder above it")
    expect(skip(path.dirname(home))).toBe("the home folder or a folder above it")
    expect(skip(make(".ssh"))).toBe("a hidden folder")
    expect(skip(make(".config/tool", "dir"))).toBe("a hidden folder")
    expect(skip(make("Code/app/.git/hooks"))).toBe("a hidden folder")
    expect(skip(make("Library/Application Support/x", "dir"))).toBe("the Library folder")
    expect(skip(make("work/secrets", "dir"))).toBe("a keys or secrets folder")
    expect(skip(make("Code/repos/mend-autopilot-wt/feature", "dir"))).toBe("a folder of clones made by a tool")
    expect(skip(make("Code/worktrees/lane", "dir"))).toBe("a folder of clones made by a tool")
    expect(skip(make("Code/lane", "file"))).toBe("temporary, missing, data-directory or linked-worktree folder")
    // A subfolder of a linked worktree fails the base filter itself, which memory review applies too.
    expect(skip(make("Code/lane/src"))).toBe("temporary, missing, data-directory or linked-worktree folder")
    expect(skip(make("Downloads/notes"))).toBe("not inside a git repository")
    expect(skip(path.join(tmpdir(), "x"))).toBe("temporary, missing, data-directory or linked-worktree folder")
    expect(dreamProjectSkip(make("data/app", "dir"), { home, dataDir: path.join(home, "data") })).toBe("temporary, missing, data-directory or linked-worktree folder")
  })
})

describe("new material since the last run", () => {
  test("no earlier run means yes; a session after the run's start or a memory after its end means yes; the run's own proposals do not", () => {
    expect(hasNewMaterial({ sessionsUpdatedAt: [], memoriesUpdatedAt: [] })).toBe(true)
    const last = { lastStartedAt: 1_000, lastEndedAt: 2_000 }
    expect(hasNewMaterial({ ...last, sessionsUpdatedAt: [900], memoriesUpdatedAt: [1_500, 2_000] })).toBe(false)
    expect(hasNewMaterial({ ...last, sessionsUpdatedAt: [1_001], memoriesUpdatedAt: [] })).toBe(true)
    expect(hasNewMaterial({ ...last, sessionsUpdatedAt: [], memoriesUpdatedAt: [2_001] })).toBe(true)
  })
})

describe("the scheduled run in the daemon", () => {
  async function harness(project: string, eligible?: (directory: string) => boolean) {
    const dir = mkdtempSync(path.join(tmpdir(), "mendd-dream-proj-"))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const clock = createVirtualClock(new Date(2026, 8, 27, 3, 30, 0).getTime())
    const prompts: string[] = []
    const daemon = await startDaemon({
      dir, socketPath: path.join(dir, "mendd.sock"), clock,
      engine: ({ clock: c }) => createFauxEngine({ clock: c, deltaMs: 1 }),
      dream: { complete: async (p) => (prompts.push(p), '{"proposals":[],"notes":""}') },
      ...(eligible ? { dreamEligible: eligible } : {}),
    })
    cleanups.push(() => daemon.stop())
    const client = createClient({ socketPath: daemon.socketPath, name: "proj" })
    await client.connect()
    cleanups.push(() => client.close())
    const created = await client.send({ type: "session.create", directory: project, title: "" })
    const sessionId = (created.ok ? created.result?.sessionId : undefined) as SessionId
    await client.send({ type: "user.submit", sessionId, text: "remember the deploy command", attachments: [] })
    for (let i = 0; i < 50 && !daemon.store.readAfter(sessionId, 0).some((e) => e.type === "turn.completed"); i++) { clock.advance(10); await new Promise((r) => setTimeout(r, 5)) }
    clock.advance(120_000)
    return { daemon, client, clock, prompts }
  }
  const until = async (check: () => boolean) => { for (let i = 0; i < 300 && !check(); i++) await new Promise((r) => setTimeout(r, 10)) }

  test("a project in a temporary folder is not dreamt on schedule", async () => {
    const h = await harness(path.join(tmpdir(), "mend-replay-7"))
    await h.client.send({ type: "settings.set", patch: { dreamAt: "03:10" } })
    h.clock.advance(10 * 60_000)
    await new Promise((r) => setTimeout(r, 150))
    expect(h.daemon.store.dreamRuns.list()).toEqual([])
    expect(h.prompts).toEqual([])
  })

  test("with memory off no chat is read on schedule, for every project or for one", async () => {
    for (const patch of [{ memoryEnabled: false }, { memoryProjects: { "/active": { memoryEnabled: false } } }]) {
      const h = await harness("/active", () => true)
      await h.client.send({ type: "settings.set", patch: { dreamAt: "03:10", ...patch } })
      h.clock.advance(23 * 3_600_000 + 45 * 60_000)
      await new Promise((r) => setTimeout(r, 150))
      expect(h.daemon.store.dreamRuns.list()).toEqual([])
      expect(h.prompts).toEqual([])
    }
  })

  test("a scheduled window with nothing new since the last run is skipped without a model call and says why; a manual run still goes", async () => {
    const h = await harness("/active", () => true)
    await h.client.send({ type: "dream.run", directory: "/active" })
    await until(() => h.daemon.store.dreamRuns.list("/active").some((run) => run.status === "done"))
    expect(h.prompts).toHaveLength(1)
    await h.client.send({ type: "settings.set", patch: { dreamAt: "03:10" } })
    h.clock.advance(23 * 3_600_000 + 45 * 60_000)
    await until(() => h.daemon.store.dreamRuns.list("/active").length === 2 && h.daemon.store.dreamRuns.list("/active")[0]!.status !== "running")
    expect(h.prompts).toHaveLength(1)
    expect(h.daemon.store.dreamRuns.list("/active")[0]).toMatchObject({ status: "skipped", notes: "Nothing new since the last run" })
    await h.client.send({ type: "dream.run", directory: "/active" })
    await until(() => h.prompts.length === 2)
  })

  test("a scheduled run reads only the sessions that changed since the last completed run; a manual run reads them all", async () => {
    const h = await harness("/active", () => true)
    await h.client.send({ type: "dream.run", directory: "/active" })
    await until(() => h.daemon.store.dreamRuns.list("/active").some((run) => run.status === "done"))
    expect(h.prompts[0]).toContain("remember the deploy command")
    h.clock.advance(60_000)
    const created = await h.client.send({ type: "session.create", directory: "/active", title: "" })
    const later = (created.ok ? created.result?.sessionId : undefined) as SessionId
    await h.client.send({ type: "user.submit", sessionId: later, text: "the staging host is called blue", attachments: [] })
    for (let i = 0; i < 50 && !h.daemon.store.readAfter(later, 0).some((e) => e.type === "turn.completed"); i++) { h.clock.advance(10); await new Promise((r) => setTimeout(r, 5)) }
    await h.client.send({ type: "settings.set", patch: { dreamAt: "03:10" } })
    h.clock.advance(23 * 3_600_000 + 45 * 60_000)
    await until(() => h.prompts.length === 2)
    expect(h.prompts[1]).toContain("the staging host is called blue")
    expect(h.prompts[1]).not.toContain("remember the deploy command")
    await h.client.send({ type: "dream.run", directory: "/active" })
    await until(() => h.prompts.length === 3)
    expect(h.prompts[2]).toContain("remember the deploy command")
  })
})

describe("interrupted runs", () => {
  test("every interrupted project is listed once, however many other runs came after", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mendd-dream-int-"))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const daemon = await startDaemon({ dir, socketPath: path.join(dir, "mendd.sock"), engine: ({ clock }) => createFauxEngine({ clock }) })
    cleanups.push(() => daemon.stop())
    const { dreamRuns } = daemon.store
    for (const name of ["/a", "/b", "/c"]) dreamRuns.finish(dreamRuns.start(name, "scheduled").runId, { status: "failed", error: "Interrupted: the daemon stopped" })
    for (let i = 0; i < 30; i++) dreamRuns.finish(dreamRuns.start("/busy", "manual").runId, { status: "done" })
    dreamRuns.finish(dreamRuns.start("/c", "recovered").runId, { status: "done" })
    expect(dreamRuns.list().some((run) => run.directory === "/a")).toBe(false)
    expect(dreamRuns.interrupted({ since: 0, errorPrefix: "Interrupted" }).sort()).toEqual(["/a", "/b"])
  })
})
