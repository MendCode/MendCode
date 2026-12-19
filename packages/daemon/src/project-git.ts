import { existsSync, readFileSync, realpathSync, statSync } from "node:fs"
import path from "node:path"
import { captureOutput } from "@mendcode/tools"

export class ProjectRestError extends Error {
  constructor(public code: "invalid_command" | "unsupported" | "busy" | "target_mismatch" | "unknown_session", message: string) { super(message) }
}

/** Fixed argv, bounded output and lifetime; no Git network operations. */
export async function projectGit(directory: string, args: string[], signal?: AbortSignal, limit = 180_000, timeoutMs = 5000) {
  if (signal?.aborted) throw new ProjectRestError("busy", "Request cancelled")
  const result = await captureOutput(["git", "--no-optional-locks", "-C", directory, "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "--no-pager", ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" }, signal, limit, timeoutMs })
  if (result.stopped) throw new ProjectRestError("busy", signal?.aborted ? "Request cancelled" : "Git output or time limit exceeded")
  return { ok: result.code === 0, out: result.out.trimEnd() }
}

/**
 * The main checkout of the repository around `directory` (canonical) without running Git: the nearest `.git` that is a folder is
 * its own main worktree, and no `.git` up to the file system root means no repository. `undefined` when only Git can say
 * (a `.git` file: a linked worktree or a submodule).
 */
export function fastGitMain(directory: string): { main: string } | null | undefined {
  for (let root = directory, level = 0; level < 64; level++) {
    const dot = path.join(root, ".git")
    let isFolder: boolean
    try { isFolder = statSync(dot).isDirectory() } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== "ENOENT" && code !== "ENOTDIR") return undefined
      const parent = path.dirname(root)
      if (parent === root) return null
      root = parent
      continue
    }
    if (isFolder) return { main: root }
    // A linked worktree: its `.git` file names a folder whose `commondir` leads to the main checkout's `.git`.
    try {
      const target = /^gitdir:\s*(.+)$/m.exec(readFileSync(dot, "utf8"))?.[1]?.trim()
      if (!target) return undefined
      const commonFile = path.join(path.resolve(root, target), "commondir")
      if (!existsSync(commonFile)) return undefined
      const common = realpathSync(path.resolve(path.dirname(commonFile), readFileSync(commonFile, "utf8").trim()))
      const main = path.dirname(common)
      return path.basename(common) === ".git" && existsSync(main) ? { main: realpathSync(main) } : undefined
    } catch { return undefined }
  }
  return undefined
}

export async function projectGitRoot(directory: string, signal?: AbortSignal) {
  const root = await projectGit(directory, ["rev-parse", "--show-toplevel"], signal)
  if (!root.ok) return undefined
  const common = await projectGit(directory, ["rev-parse", "--path-format=absolute", "--git-common-dir"], signal)
  const listed = await projectGit(directory, ["worktree", "list", "--porcelain", "-z"], signal)
  const main = listed.out.split("\0").find((field) => field.startsWith("worktree "))?.slice(9)
  return { root: realpathSync(root.out), main: realpathSync(main ?? root.out), common: common.ok ? realpathSync(common.out) : realpathSync(root.out) }
}

export async function defaultBranch(directory: string, signal?: AbortSignal) {
  const remote = await projectGit(directory, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], signal)
  if (remote.ok) return { ref: remote.out, name: remote.out.replace(/^origin\//, "") }
  for (const name of ["main", "master", "trunk"]) if ((await projectGit(directory, ["show-ref", "--verify", "--quiet", `refs/heads/${name}`], signal)).ok) return { ref: name, name }
  return undefined
}
