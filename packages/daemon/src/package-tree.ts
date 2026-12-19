import { createHash } from "node:crypto"
import { lstatSync, readdirSync } from "node:fs"
import { open } from "node:fs/promises"
import path from "node:path"
import { MAX_PACKAGE_BYTES, MAX_PACKAGE_FILES, PackageError } from "@mendcode/packages"

/**
 * What the chat approval of a profile covers. The fingerprint hashes EVERY byte of EVERY file (so a change after the preview voids
 * the approval); the summary is what the approval shows of the tree: counts, size, the biggest files, and the files that can run
 * or configure something (all of them up to `runnable`, then that many plus how many more). The file and byte limits are the installer's own, reported by its audit (`profile install` refuses the same trees everywhere).
 */
export const TREE_LIMITS = { files: MAX_PACKAGE_FILES, bytes: MAX_PACKAGE_BYTES, runnable: 150, largest: 5, folders: 12 } as const
/** The scan stops counting here: past it the fingerprint could not cover every file, so the tree cannot be approved. */
const COUNT_STOP = 20_000
/** More than this is never hashed: a profile is settings and scripts, and a file this big is there by mistake. */
const BYTES_STOP = 1024 * 1024 * 1024
const SKIPPED = new Set([".git", "node_modules"])
const SCRIPT_EXTENSIONS = new Set([".sh", ".bash", ".zsh", ".fish", ".py", ".rb", ".pl", ".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".ps1", ".bat", ".cmd", ".command", ".exe", ".dll", ".so", ".dylib", ".node", ".wasm"])
/** Files that configure hooks, servers, tools or the status line wherever they sit. */
const CONFIG_NAMES = new Set(["hooks.json", "mcp.json", ".mcp.json", "statusline.json"])
/** Folders whose files MendCode loads or runs: a file below one is listed whatever its name. */
const RUNNABLE_FOLDERS = new Set(["hooks", "bin", "scripts", "tools", "extensions"])

export type TreeSummary = {
  files: number
  bytes: number
  /** Files and bytes per top-level folder (files at the root under `(root)`), the biggest first. */
  folders: Array<{ name: string; files: number; bytes: number }>
  omittedFolders?: number
  largest: Array<{ path: string; bytes: number }>
  /** Every executable, script, hook, tool definition and configuration file, by path; the first `TREE_LIMITS.runnable` when there are more. */
  runnable: Array<{ path: string; bytes: number; why: "executable bit" | "script or binary" | "hook or configuration" | "loaded from a code folder" }>
  /** How many runnable files the capped list leaves out; the fingerprint still covers them. */
  moreRunnable?: number
}

type Entry = { file: string; relative: string; size: number; executable: boolean }

const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`

function why(entry: Entry): TreeSummary["runnable"][number]["why"] | undefined {
  const name = path.basename(entry.relative), extension = path.extname(name).toLowerCase()
  if (CONFIG_NAMES.has(name)) return "hook or configuration"
  if (entry.executable) return "executable bit"
  if (SCRIPT_EXTENSIONS.has(extension)) return "script or binary"
  if (entry.relative.split(path.sep).slice(0, -1).some((folder) => RUNNABLE_FOLDERS.has(folder))) return "loaded from a code folder"
  return undefined
}

/**
 * Fingerprints and summarises a profile folder, whatever its size or depth.
 * The files are read in pieces without holding the daemon up. Throws a PackageError for a link, an unsupported file or a tree too big to fingerprint.
 */
export async function readPackageTree(directory: string): Promise<{ fingerprint: string; summary: TreeSummary }> {
  const entries: Entry[] = []
  let counted = 0, bytes = 0, stopped = false
  const scan = (folder: string) => {
    const root = lstatSync(folder)
    if (!root.isDirectory() || root.isSymbolicLink()) throw new PackageError("Profile directory must not be linked")
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((first, second) => first.name.localeCompare(second.name))) {
      if (SKIPPED.has(entry.name)) continue
      const file = path.join(folder, entry.name), stat = lstatSync(file)
      if (stat.isSymbolicLink()) throw new PackageError("Linked profile resources cannot be approved")
      if (stat.isDirectory()) scan(file)
      else if (stat.isFile()) {
        if (counted >= COUNT_STOP) { stopped = true; return }
        counted++
        bytes += stat.size
        entries.push({ file, relative: path.relative(directory, file), size: stat.size, executable: (stat.mode & 0o111) !== 0 })
      } else throw new PackageError("Unsupported profile resource")
      if (stopped) return
    }
  }
  scan(directory)
  if (stopped) throw new PackageError(`Profile tree has more than ${COUNT_STOP} files (${megabytes(bytes)} read so far), too many to fingerprint for an approval; a profile holds at most ${TREE_LIMITS.files}. Nothing was changed.`)
  if (bytes > BYTES_STOP) throw new PackageError(`Profile tree holds ${megabytes(bytes)}, too much to fingerprint for an approval (at most ${megabytes(BYTES_STOP)}); the biggest file is ${entries.reduce((most, entry) => entry.size > most.size ? entry : most).relative}. Nothing was changed.`)
  const runnable = entries.flatMap((entry) => {
    const reason = why(entry)
    return reason ? [{ path: entry.relative.split(path.sep).join("/").slice(0, 160), bytes: entry.size, why: reason }] : []
  }).sort((first, second) => (first.path < second.path ? -1 : first.path > second.path ? 1 : 0))
  const hash = createHash("sha256")
  // In chunks: a file of any size is hashed without being held whole (the same digest as hashing it in one piece).
  const chunk = Buffer.allocUnsafe(256 * 1024)
  for (const entry of entries) {
    hash.update(entry.file)
    const handle = await open(entry.file, "r")
    try { for (let read; (read = (await handle.read(chunk, 0, chunk.length, null)).bytesRead) > 0;) hash.update(chunk.subarray(0, read)) } finally { await handle.close() }
  }
  const groups = new Map<string, { files: number; bytes: number }>()
  for (const entry of entries) {
    const top = entry.relative.includes(path.sep) ? entry.relative.split(path.sep)[0]! : "(root)"
    const group = groups.get(top) ?? { files: 0, bytes: 0 }
    group.files++
    group.bytes += entry.size
    groups.set(top, group)
  }
  const folders = [...groups].map(([name, group]) => ({ name, ...group })).sort((first, second) => second.bytes - first.bytes || first.name.localeCompare(second.name))
  const largest = [...entries].sort((first, second) => second.size - first.size || first.relative.localeCompare(second.relative)).slice(0, TREE_LIMITS.largest).map((entry) => ({ path: entry.relative.split(path.sep).join("/").slice(0, 160), bytes: entry.size }))
  return {
    fingerprint: hash.digest("hex"),
    summary: { files: counted, bytes, folders: folders.slice(0, TREE_LIMITS.folders), ...(folders.length > TREE_LIMITS.folders ? { omittedFolders: folders.length - TREE_LIMITS.folders } : {}), largest, runnable: runnable.slice(0, TREE_LIMITS.runnable), ...(runnable.length > TREE_LIMITS.runnable ? { moreRunnable: runnable.length - TREE_LIMITS.runnable } : {}) },
  }
}
