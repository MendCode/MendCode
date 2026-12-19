import { existsSync, mkdirSync } from "node:fs"
import path from "node:path"
import type { SyncCodeSnapshot } from "@mendcode/protocol"
import { SyncRefusal } from "./ingest"

export type HubGit = (cwd: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>

/** Git on the hub with its own access, never asking for a password (a prompt would hang the daemon). */
export const hubGit: HubGit = async (cwd, args) => {
  const child = Bun.spawn(["git", "-C", cwd, ...args], {
    stdout: "pipe", stderr: "pipe", stdin: "ignore",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes" },
  })
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  return { code, stdout: stdout.trim(), stderr: stderr.trim() }
}

type Job = { state: "working" } | { state: "ready"; directory: string } | { state: "failed"; reason: string }
/** Snapshots asked about at once, and kept answers; a device asks again while its job works. */
const MAX_JOBS = 16
const scrub = (text: string) => text.replace(/[A-Za-z0-9_-]{32,}/g, "***").replace(/\s+/g, " ").trim().slice(0, 300)

/**
 * `mendcode move` on the hub's side: a chat handed over with its project's snapshot continues in a worktree of that snapshot. The
 * hub finds its clone of the project (or clones it into the first code folder of its home), fetches the snapshot's branch and checks
 * it out beside the clone (`<clone>-<commit>`), never touching the clone's own branch or files. Git runs in the background: the
 * device asks until the folder is ready, which a handover may then name as its folder.
 */
export function createHubCode(input: { find(id: string): Promise<string | undefined>; codeRoots(): string[]; git?: HubGit }) {
  const git = input.git ?? hubGit
  const jobs = new Map<string, Job>()
  const ready = new Set<string>()
  /** The last job of each project that is still getting ready: the next one of that project starts when it ends. */
  const queues = new Map<string, Promise<void>>()

  async function must(cwd: string, args: string[], what: string) {
    const done = await git(cwd, args)
    if (done.code !== 0) throw new SyncRefusal("invalid", `${what} on the hub failed${done.stderr || done.stdout ? ` (${scrub(done.stderr || done.stdout)})` : ""}`)
    return done.stdout
  }

  async function clone(snapshot: SyncCodeSnapshot) {
    const name = snapshot.project.id.split("/").at(-1)!
    if (!/^[A-Za-z0-9._-]+$/.test(name) || name.startsWith(".")) throw new SyncRefusal("invalid", `${snapshot.project.id} has no usable folder name for a clone`)
    const roots = input.codeRoots()
    const root = roots.find((candidate) => existsSync(candidate)) ?? roots[0]
    if (!root) throw new SyncRefusal("invalid", "the hub has no code folder to clone into")
    const target = path.join(root, name)
    if (existsSync(target)) throw new SyncRefusal("invalid", `${target} on the hub exists but is not a clone of ${snapshot.project.id}`)
    mkdirSync(root, { recursive: true })
    await must(root, ["clone", "--", snapshot.url, target], `cloning ${snapshot.project.id}`)
    return target
  }

  async function prepare(snapshot: SyncCodeSnapshot) {
    const top = await input.find(snapshot.project.id) ?? await clone(snapshot)
    await must(top, ["fetch", "--no-tags", "origin", `+refs/heads/${snapshot.branch}:refs/remotes/origin/${snapshot.branch}`], `fetching ${snapshot.branch}`)
    await must(top, ["cat-file", "-e", `${snapshot.sha}^{commit}`], `finding commit ${snapshot.sha.slice(0, 7)}`)
    const worktree = `${top}-${snapshot.sha.slice(0, 7)}`
    if (existsSync(worktree)) {
      const head = (await git(worktree, ["rev-parse", "HEAD"])).stdout
      if (head !== snapshot.sha) throw new SyncRefusal("invalid", `${worktree} on the hub exists and is not this snapshot`)
    } else {
      const known = (await git(top, ["show-ref", "--verify", "-q", `refs/heads/${snapshot.branch}`])).code === 0
      await must(top, known ? ["worktree", "add", worktree, snapshot.branch] : ["worktree", "add", "-b", snapshot.branch, worktree, snapshot.sha], "checking out the snapshot")
    }
    return snapshot.project.rel ? path.join(worktree, snapshot.project.rel) : worktree
  }

  return {
    /** Starts getting a snapshot ready, or answers how far it got. */
    start(snapshot: SyncCodeSnapshot): Job {
      // A job is one project's folder at one commit: two chats of one monorepo at the same HEAD (or two forks sharing a commit) get their own.
      const key = JSON.stringify([snapshot.project.id, snapshot.project.rel ?? "", snapshot.branch, snapshot.sha])
      const known = jobs.get(key)
      // A failure is answered once; asking again tries again.
      if (known?.state === "failed") jobs.delete(key)
      if (known) return known
      jobs.set(key, { state: "working" })
      if (jobs.size > MAX_JOBS) jobs.delete(jobs.keys().next().value!)
      // One project's snapshots are got ready one after another: two folders of a repository at one commit share a clone and a worktree, and two `git worktree add` (or clones) of one path would fail the second.
      const before = queues.get(snapshot.project.id) ?? Promise.resolve()
      const run = before.then(() => prepare(snapshot))
      const tail = run.then(() => undefined, () => undefined)
      queues.set(snapshot.project.id, tail)
      void tail.then(() => { if (queues.get(snapshot.project.id) === tail) queues.delete(snapshot.project.id) })
      void run.then(
        (directory) => { ready.add(directory); jobs.set(key, { state: "ready", directory }) },
        (error) => jobs.set(key, { state: "failed", reason: error instanceof Error ? error.message.replace(/^\[SYNC\]: /, "") : String(error) }),
      )
      return { state: "working" }
    },
    /** Whether a folder is one this hub got ready for a handover. */
    prepared: (directory: string) => ready.has(directory),
  }
}
