import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync, statfsSync } from "node:fs"
import path from "node:path"

/** Below this much free disk a new worktree is refused: a checkout, an install or a build could fill the disk. */
export const WORKTREE_MIN_FREE_BYTES = 2 * 1024 ** 3
/** Below this much free disk a worktree is still made, with a warning. */
export const WORKTREE_WARN_FREE_BYTES = 10 * 1024 ** 3
/** Dependency folders a light worktree keeps from its source checkout; every other ignored or untracked file goes. */
const SHARED_DEPENDENCIES = ["node_modules"]
/** Files that decide what `node_modules` holds: when the new worktree's differ from the source's, its dependencies are not shared. */
const NODE_MANIFESTS = new Set(["package.json", "package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "yarn.lock", "bun.lock", "bun.lockb", ".npmrc", ".yarnrc.yml"])
const GIT_TIMEOUT_MS = 10 * 60_000

type Git = { ok: boolean; out: string; err: string }

/** git without a shell; a failure to start git is a failed result, never a throw. */
async function git(cwd: string, args: string[], signal?: AbortSignal): Promise<Git> {
  try {
    const child = Bun.spawn(["git", ...args], { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, ...(signal ? { signal } : {}), timeout: GIT_TIMEOUT_MS })
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    return { ok: code === 0, out: out.replace(/\n$/, ""), err: err.trim() }
  } catch (error) {
    return { ok: false, out: "", err: error instanceof Error ? error.message : String(error) }
  }
}

async function run(argv: string[], cwd: string, signal?: AbortSignal): Promise<boolean> {
  try {
    const child = Bun.spawn(argv, { cwd, stdin: "ignore", stdout: "ignore", stderr: "ignore", ...(signal ? { signal } : {}), timeout: GIT_TIMEOUT_MS })
    return (await child.exited) === 0
  } catch { return false }
}

const GB = 1024 ** 3
const gigabytes = (bytes: number) => `${(bytes / GB).toFixed(1)} GB`

/** Free bytes on the volume that holds `target` (its nearest existing parent); undefined when the system cannot say. */
export function freeDiskBytes(target: string): number | undefined {
  let probe = path.resolve(target)
  while (!existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe)
  try {
    const stats = statfsSync(probe)
    return Number(stats.bavail) * Number(stats.bsize)
  } catch { return undefined }
}

export type DiskCheck = { ok: true; warning?: string } | { ok: false; message: string }

/** Whether there is room for one more worktree at `target`. */
export function worktreeDiskCheck(target: string, free = freeDiskBytes(target)): DiskCheck {
  if (free === undefined) return { ok: true }
  const hint = "free some space or run `mendcode worktrees gc --yes`"
  if (free < WORKTREE_MIN_FREE_BYTES) return { ok: false, message: `[WORKTREE]: only ${gigabytes(free)} free on the disk; a new worktree needs at least ${gigabytes(WORKTREE_MIN_FREE_BYTES)}: ${hint}` }
  if (free < WORKTREE_WARN_FREE_BYTES) return { ok: true, warning: `[WORKTREE]: ${gigabytes(free)} free on the disk; ${hint}` }
  return { ok: true }
}

type Clone = (sources: string[], target: string, signal?: AbortSignal) => Promise<boolean>

/**
 * Clones each argument after the first into the first (a directory), with `clonefile(2)` and CLONE_NOFOLLOW. It runs in a
 * child process: cloning a large tree takes the kernel a moment, and the daemon's event loop must not wait for it.
 */
const APPLE_CLONE_SCRIPT = `const { dlopen, FFIType } = require("bun:ffi")
const system = dlopen("/usr/lib/libSystem.B.dylib", { clonefile: { args: [FFIType.cstring, FFIType.cstring, FFIType.u32], returns: FFIType.i32 } })
const text = (value) => Buffer.from(value + "\\0")
const [target, ...sources] = process.argv.slice(-Number(process.env.MENDCODE_CLONE_COUNT))
for (const source of sources) if (system.symbols.clonefile(text(source), text(target + "/" + source.split("/").pop()), 1) !== 0) process.exit(1)`

/** macOS: one `clonefile(2)` per entry; a directory is cloned whole by the kernel in a single call. */
const appleClone: Clone = async (sources, target, signal) => {
  try {
    const child = Bun.spawn([process.execPath, "-e", APPLE_CLONE_SCRIPT, target, ...sources], { cwd: target, stdin: "ignore", stdout: "ignore", stderr: "ignore", env: { ...process.env, BUN_BE_BUN: "1", MENDCODE_CLONE_COUNT: String(sources.length + 1) }, ...(signal ? { signal } : {}), timeout: GIT_TIMEOUT_MS })
    return (await child.exited) === 0
  } catch { return false }
}

/** Linux: a reflink copy, which fails instead of copying where the file system cannot share blocks. */
const reflinkClone: Clone = (sources, target, signal) => run(["cp", "-a", "--reflink=always", ...sources, `${target}${path.sep}`], target, signal)

/** How this system makes a copy-on-write clone, or undefined where there is none. */
function cloner(): Clone | undefined {
  if (process.env.MENDCODE_LIGHT_WORKTREES === "0") return undefined
  if (process.platform === "darwin") return appleClone
  if (process.platform === "linux") return reflinkClone
  return undefined
}

export type AddWorktreeInput = {
  /** A directory inside the checkout the worktree is made from. */
  repo: string
  target: string
  /** The commit (or ref) the worktree starts at. */
  base: string
  /** A new branch at `base` for the worktree; detached when absent. */
  branch?: string
  signal?: AbortSignal
  /** Test seam: the free bytes the disk check sees. */
  freeBytes?: number
}
export type AddWorktreeResult = { ok: true; light: boolean; warning?: string } | { ok: false; message: string }

async function plainAdd(top: string, input: AddWorktreeInput): Promise<Git> {
  return git(top, ["worktree", "add", "-q", ...(input.branch ? ["-b", input.branch] : ["--detach"]), input.target, input.base], input.signal)
}

/** Drops a worktree this module started and could not finish, so the plain path can make it again. */
async function discard(top: string, target: string) {
  await git(top, ["worktree", "remove", "--force", target])
  if (existsSync(target)) rmSync(target, { recursive: true, force: true })
  await git(top, ["worktree", "prune"])
}

/** Whether the source checkout has a manifest or lockfile `base` does not (a new lockfile, a new package): its dependencies are not `base`'s. True when git cannot say. */
async function extraManifests(top: string, base: string, signal?: AbortSignal): Promise<boolean> {
  const manifests = [...NODE_MANIFESTS].map((name) => `:(glob)**/${name}`)
  const [tracked, untracked] = await Promise.all([
    git(top, ["diff", "--name-only", "--no-renames", "--diff-filter=A", "-z", base, "--", ...manifests], signal),
    git(top, ["ls-files", "--others", "--exclude-standard", "-z", "--", ...manifests], signal),
  ])
  if (!tracked.ok || !untracked.ok) return true
  return `${tracked.out}\0${untracked.out}`.split("\0").some((file) => file !== "" && !file.split("/").some((part) => SHARED_DEPENDENCIES.includes(part)))
}

/**
 * A light checkout: the source checkout's files are cloned copy-on-write (APFS clonefile, a reflink on Linux), so the
 * worktree shares their blocks, then git puts back every file that differs from `base` and removes everything untracked
 * or ignored except the dependency folders. The result is exactly `base`'s tracked files plus the shared `node_modules`,
 * which is dropped when `base`'s manifests differ from the source's. False when any step fails: the caller makes it plainly.
 */
async function lightAdd(top: string, clone: Clone, input: AddWorktreeInput): Promise<boolean> {
  const { target, base, signal } = input
  if (existsSync(path.join(top, ".gitmodules"))) return false
  const listed = await git(top, ["ls-tree", "-z", "--name-only", base], signal)
  if (!listed.ok) return false
  const names = new Set(listed.out.split("\0").filter(Boolean))
  for (const name of SHARED_DEPENDENCIES) {
    try { if (lstatSync(path.join(top, name)).isDirectory()) names.add(name) } catch { /* not installed */ }
  }
  const real = realpathSync(top)
  const sources = [...names].map((name) => path.join(real, name)).filter((source) => {
    try { lstatSync(source) } catch { return false }
    // A source that holds the target would be cloned into itself.
    return !path.resolve(target).startsWith(`${source}${path.sep}`)
  })
  if (!(await git(top, ["worktree", "add", "-q", "--no-checkout", "--detach", target, base], signal)).ok) return false
  try {
    if (sources.length && !(await clone(sources, target, signal))) return false
    // A mixed reset fills the index from HEAD and refreshes it: every cloned file equal to `base` is recorded as up to date.
    await git(target, ["reset", "-q"], signal)
    const changed = (await git(target, ["diff", "--name-only", "-z"], signal))
    if (!changed.ok) return false
    const differing = changed.out.split("\0").filter(Boolean)
    if (differing.length && !(await git(target, ["checkout", "-q", "--", "."], signal)).ok) return false
    const keepDependencies = !differing.some((file) => NODE_MANIFESTS.has(path.basename(file))) && !(await extraManifests(top, base, signal))
    if (!(await git(target, ["clean", "-ffdxq", ...(keepDependencies ? SHARED_DEPENDENCIES.flatMap((name) => ["-e", name]) : [])], signal)).ok) return false
    const status = await git(target, ["status", "--porcelain", "--untracked-files=normal"], signal)
    if (!status.ok || status.out !== "") return false
    // Last, so a failed light checkout never leaves a branch behind for the plain one to trip on.
    return !input.branch || (await git(target, ["checkout", "-q", "-b", input.branch], signal)).ok
  } catch { return false }
}

/**
 * `git worktree add` that costs close to no disk where the file system can clone: see `lightAdd`. Elsewhere, or when a
 * light checkout fails, the plain `git worktree add` runs. Refused when the disk is nearly full.
 */
export async function addWorktree(input: AddWorktreeInput): Promise<AddWorktreeResult> {
  const top = await git(input.repo, ["rev-parse", "--show-toplevel"], input.signal)
  if (!top.ok) return { ok: false, message: `${input.repo} is not a git checkout` }
  mkdirSync(path.dirname(input.target), { recursive: true })
  const disk = worktreeDiskCheck(input.target, input.freeBytes ?? freeDiskBytes(input.target))
  if (!disk.ok) return disk
  const warning = disk.warning ? { warning: disk.warning } : {}
  if (existsSync(input.target)) return { ok: false, message: `${input.target} already exists` }
  const clone = cloner()
  if (clone) {
    if (await lightAdd(top.out, clone, input)) return { ok: true, light: true, ...warning }
    if (existsSync(input.target)) await discard(top.out, input.target)
    if (input.signal?.aborted) return { ok: false, message: "cancelled" }
  }
  const added = await plainAdd(top.out, input)
  if (!added.ok) return { ok: false, message: added.err.split("\n").at(-1) || "git worktree add failed" }
  return { ok: true, light: false, ...warning }
}
