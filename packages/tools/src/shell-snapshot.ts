import { createHash } from "node:crypto"
import { lstatSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import path from "node:path"
import { captureOutput } from "./capture-output"
import { shellFamily } from "./platform-shell"
import type { ShellPolicy } from "./shell-policy"

/**
 * A login shell costs 25 to 140 ms per command (it reads the user's profile files every time). With `loginShell` on, the first command
 * of a session runs the login shell once and records what it set up: the environment variables it added or changed (PATH above all)
 * and, for bash and zsh, its functions (nvm, pyenv and the like). Every later command runs the same shell without `-l` and sources
 * that file first. The file is private (0600 in a 0700 folder of the temporary directory), belongs to this process, and goes
 * when it exits. A capture that fails leaves the login shell as it was.
 */

/** A snapshot is taken again after this long, whatever changed (or not) in the profile files. */
export const SNAPSHOT_TTL_MS = 10 * 60_000
/** A failed capture is not retried for this long: every command would otherwise pay the login shell twice. */
const FAILURE_BACKOFF_MS = 5 * 60_000
const CAPTURE_TIMEOUT_MS = 5_000
const CAPTURE_LIMIT_BYTES = 4 * 1024 * 1024
/** Functions beyond this size are not recorded (sourcing them would cost more than the login shell saves): such a shell keeps `-l`. */
const MAX_FUNCTION_BYTES = 96 * 1024
/** A file handed to a command stays this long after its last use, so the command has sourced it before it goes. */
const RETIRE_MS = 60_000
const SEPARATOR = "\0@@mendcode-functions@@\0"
/** Variables a shell sets for its own run; never carried over. */
const SKIPPED = new Set(["PWD", "OLDPWD", "SHLVL", "_", "PS1", "PS2", "PS4", "RANDOM", "SECONDS", "LINENO", "TERM_SESSION_ID"])
/** Per-call variables the engine adds: they change with every session and model and never come from a profile. */
const VOLATILE = /^MENDCODE_/
const PROFILE_FILES = [".zshenv", ".zprofile", ".zlogin", ".zshrc", ".profile", ".bash_profile", ".bash_login", ".bashrc", ".config/fish/config.fish"]
const SYSTEM_PROFILE_FILES = ["/etc/profile", "/etc/zprofile", "/etc/zshenv", "/etc/zlogin", "/etc/paths"]

export type Snapshot = { path: string; shell: string; variables: number; functions: number; bytes: number }

const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`

/** The shells whose functions can be dumped and sourced back. */
const functionDump = (shell: string): string | undefined => {
  const name = (shell.split(/[\\/]/).pop() ?? shell).toLowerCase().replace(/\.exe$/, "")
  if (name === "zsh") return "typeset -f"
  if (name === "bash") return "declare -f"
  return undefined
}

/** The script the login shell runs once: the environment (NUL separated, safe for any value), then the functions. */
export function captureScript(shell: string): string {
  const dump = functionDump(shell)
  return `env -0 2>/dev/null || exit 3${dump ? `; printf '\\000@@mendcode-functions@@\\000'; ${dump} 2>/dev/null` : ""}`
}

/** Whether a snapshot can be taken for `shell` on `platform`: POSIX shells off Windows. */
export const snapshotSupported = ({ shell, platform = process.platform }: { shell: string; platform?: string }) => platform !== "win32" && shellFamily(shell) === "posix" && !/(?:^|[\\/])(?:fish|nu|csh|tcsh)$/.test(shell)

/**
 * The text of a snapshot: an `export` line for each variable the login shell added or changed against `base`, an `unset` for each it removed,
 * then its functions. Undefined when the capture is not in the shape this expects, or its functions are too large to carry (the caller then
 * keeps the login shell).
 */
export function renderSnapshot({ raw, base }: { raw: string; base: Readonly<Record<string, string | undefined>> }): { text: string; variables: number; functions: number } | undefined {
  const split = raw.indexOf(SEPARATOR)
  const environment = split < 0 ? raw : raw.slice(0, split)
  const functions = split < 0 ? "" : raw.slice(split + SEPARATOR.length)
  const lines: string[] = []
  const present = new Set<string>()
  const carried = (name: string) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !SKIPPED.has(name) && !VOLATILE.test(name)
  for (const entry of environment.split("\0")) {
    const equals = entry.indexOf("=")
    if (equals <= 0) continue
    const name = entry.slice(0, equals)
    const value = entry.slice(equals + 1)
    present.add(name)
    if (!carried(name) || base[name] === value) continue
    lines.push(`export ${name}=${quote(value)}`)
  }
  // Without PATH the capture did not run a shell's environment at all.
  if (!environment.includes("\0PATH=") && !environment.startsWith("PATH=")) return undefined
  if (Buffer.byteLength(functions) > MAX_FUNCTION_BYTES) return undefined
  const keepFunctions = functions.trim() !== ""
  // What the profile removed is removed here too: the command starts from the environment the login shell started from.
  const removed = Object.keys(base).filter((name) => base[name] !== undefined && !present.has(name) && carried(name)).map((name) => `unset ${name}`)
  const text = `# mendcode shell snapshot\n${[...lines, ...removed].join("\n")}\n${keepFunctions ? `${functions.trimEnd()}\n` : ""}`
  return { text, variables: lines.length, functions: keepFunctions ? (functions.match(/^\S+ \(\)/gm) ?? []).length : 0 }
}

/** What a snapshot depends on: the shell, the environment it started from, and when the profile files last changed. */
export function snapshotKey({ shell, environment, home = homedir(), files = [...SYSTEM_PROFILE_FILES, ...PROFILE_FILES.map((name) => path.join(home, name))] }: { shell: string; environment: Readonly<Record<string, string | undefined>>; home?: string; files?: readonly string[] }): string {
  const hash = createHash("sha256").update(shell).update("\0")
  for (const name of Object.keys(environment).sort()) {
    if (VOLATILE.test(name) || SKIPPED.has(name)) continue
    hash.update(`${name}=${environment[name] ?? ""}\0`)
  }
  for (const file of files) {
    try { hash.update(`${file}:${statSync(file).mtimeMs}\0`) } catch { /* not there */ }
  }
  return hash.digest("hex")
}

let directory: string | undefined
let counter = 0
const kept = new Map<string, { at: number; used: number; snapshot: Snapshot | undefined; failed?: boolean }>()
/** Files a newer capture of the same environment replaced, with when they were last handed out. */
let replaced: Array<{ path: string; used: number }> = []
const running = new Map<string, Promise<Snapshot | undefined>>()
let exitHook = false
const written = new Set<string>()

/** The private folder: owned by this user, not a link, no access for anyone else. Undefined when it cannot be made safe. */
function privateDirectory(): string | undefined {
  if (directory) return directory
  const uid = typeof process.getuid === "function" ? process.getuid() : 0
  const dir = path.join(tmpdir(), `mendcode-shell-snapshots-${uid}`)
  try {
    mkdirSync(dir, { mode: 0o700, recursive: true })
    const stat = lstatSync(dir)
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== uid || (stat.mode & 0o077) !== 0) return undefined
  } catch { return undefined }
  sweepDeadOwners(dir)
  return (directory = dir)
}

/** Files left by a process that is gone (a crash or a kill) are removed. */
function sweepDeadOwners(dir: string) {
  try {
    for (const name of readdirSync(dir)) {
      const owner = /^snapshot-(\d+)-\d+\.sh$/.exec(name)?.[1]
      if (!owner || Number(owner) === process.pid) continue
      let alive = true
      try { process.kill(Number(owner), 0) } catch (error) { alive = (error as NodeJS.ErrnoException).code === "EPERM" }
      if (!alive) try { unlinkSync(path.join(dir, name)) } catch { /* already gone */ }
    }
  } catch { /* unreadable */ }
}

function removeWritten() {
  for (const file of written) try { unlinkSync(file) } catch { /* already gone */ }
  written.clear()
}

async function capture({ shell, environment }: { shell: string; environment: Readonly<Record<string, string | undefined>> }): Promise<Snapshot | undefined> {
  const dir = privateDirectory()
  if (!dir) return undefined
  try {
    const result = await captureOutput([shell, "-l", "-c", captureScript(shell)], { cwd: homedir(), env: environment as Record<string, string>, limit: CAPTURE_LIMIT_BYTES, timeoutMs: CAPTURE_TIMEOUT_MS })
    if (result.stopped || result.truncated || result.code !== 0) return undefined
    const rendered = renderSnapshot({ raw: result.out, base: environment })
    if (!rendered) return undefined
    const file = path.join(dir, `snapshot-${process.pid}-${counter++}.sh`)
    writeFileSync(file, rendered.text, { mode: 0o600, flag: "wx" })
    written.add(file)
    if (!exitHook) { exitHook = true; process.once("exit", removeWritten) }
    return { path: file, shell, variables: rendered.variables, functions: rendered.functions, bytes: Buffer.byteLength(rendered.text) }
  } catch { return undefined }
}

/**
 * The snapshot of `shell`'s login environment, taken on first use and kept for `SNAPSHOT_TTL_MS`; a change of the starting environment
 * or of a profile file takes a new one. Undefined when it cannot be made: run the login shell as before.
 */
export async function ensureSnapshot({ shell, environment, now = Date.now }: { shell: string; environment: Readonly<Record<string, string | undefined>>; now?: () => number }): Promise<Snapshot | undefined> {
  if (!snapshotSupported({ shell })) return undefined
  const key = snapshotKey({ shell, environment })
  const hit = kept.get(key)
  if (hit && now() - hit.at < (hit.failed ? FAILURE_BACKOFF_MS : SNAPSHOT_TTL_MS)) { hit.used = now(); return hit.snapshot }
  const pending = running.get(key)
  if (pending) return pending
  const task = capture({ shell, environment }).then((snapshot) => {
    const at = now()
    const before = kept.get(key)
    if (before?.snapshot) replaced.push({ path: before.snapshot.path, used: before.used })
    kept.set(key, { at, used: at, snapshot, ...(snapshot ? {} : { failed: true }) })
    // Another session may have been handed one of these a moment ago and not have sourced it yet: only what has rested goes.
    for (const [name, entry] of [...kept]) {
      if (name === key || at - entry.used < RETIRE_MS) continue
      if (entry.snapshot) replaced.push({ path: entry.snapshot.path, used: entry.used })
      if (entry.snapshot || at - entry.at >= FAILURE_BACKOFF_MS) kept.delete(name)
    }
    replaced = replaced.filter((file) => {
      if (at - file.used < RETIRE_MS) return true
      try { unlinkSync(file.path) } catch { /* already gone */ }
      written.delete(file.path)
      return false
    })
    return snapshot
  }).finally(() => running.delete(key))
  running.set(key, task)
  return task
}

/** Test hook: forget every snapshot and remove its file. */
export function resetSnapshots() {
  removeWritten()
  replaced = []
  kept.clear()
  running.clear()
}

/**
 * `policy` with the login shell swapped for its snapshot when `loginShell` is on and a snapshot can be had; `policy` itself otherwise
 * (login stays on, as before). The first call of a session pays the one login shell; later calls cost a file read.
 */
export async function snapshotPolicy({ shell, policy, environment }: { shell: string; policy: ShellPolicy | undefined; environment: Readonly<Record<string, string | undefined>> }): Promise<ShellPolicy | undefined> {
  if (!policy?.login) return policy
  const snapshot = await ensureSnapshot({ shell, environment: { ...environment, PAGER: "cat", GIT_PAGER: "cat", TERM: "dumb" } })
  return snapshot ? { ...policy, login: false, snapshot: snapshot.path } : policy
}
