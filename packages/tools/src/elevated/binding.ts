import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { access, constants, realpath, stat } from "node:fs/promises"
import path from "node:path"

/**
 * What one `shell_admin` call was approved for: the exact argv, the resolved program and its sha256, the folder and the fixed
 * environment. The card shows it; the run binds it again just before starting and refuses on any difference, and the root side
 * checks the program's hash once more right before it runs it.
 */
export type ElevatedBinding = {
  argv: readonly string[]
  /** The program's real path: argv[0] resolved against the folder (a path) or the fixed PATH below (a bare name). */
  program: string
  sha256: string
  /** The program or a folder above it is writable by this account: root runs a private copy, so it cannot be swapped mid-run. */
  copy: boolean
  cwd: string
  env: Readonly<Record<string, string>>
  /** Arguments that name a regular file (a script for an interpreter, a config): their bytes are part of what was approved. */
  files: ReadonlyArray<{ word: string; sha256: string }>
}

/** At most this many file arguments are bound, each at most this size; a bigger one is shown as not checked. */
const MAX_BOUND_FILES = 16
const MAX_BOUND_BYTES = 64 * 1024 * 1024

/** The arguments that are regular files as the program will open them (relative to the folder), with their sha256. */
async function boundFiles(argv: readonly string[], cwd: string): Promise<Array<{ word: string; sha256: string }>> {
  const files: Array<{ word: string; sha256: string }> = []
  for (const word of argv.slice(1)) {
    if (files.length >= MAX_BOUND_FILES || word.startsWith("-")) continue
    try {
      const info = await stat(path.resolve(cwd, word))
      if (info.isFile() && info.size <= MAX_BOUND_BYTES) files.push({ word, sha256: await sha256File(path.resolve(cwd, word)) })
    } catch { /* not a file */ }
  }
  return files
}

/**
 * The only environment an elevated command gets. No user-writable folder is on its PATH (`/opt/homebrew` and `/usr/local` belong to
 * the user on macOS), so a bare name cannot resolve to something the agent wrote.
 */
export function elevatedEnvironment(platform: NodeJS.Platform = process.platform): Readonly<Record<string, string>> {
  return platform === "darwin"
    ? { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: "/var/root", LANG: "C" }
    : { PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", HOME: "/root", LANG: "C" }
}

const writable = (file: string) => access(file, constants.W_OK).then(() => true, () => false)

/** Whether this account can change `file` or swap it by renaming something in a folder above it. */
async function swappable(file: string): Promise<boolean> {
  if (await writable(file)) return true
  for (let folder = path.dirname(file); ; folder = path.dirname(folder)) {
    if (await writable(folder)) return true
    if (path.dirname(folder) === folder) return false
  }
}

export async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
  return hash.digest("hex")
}

async function findProgram(name: string, cwd: string, searchPath: string): Promise<string | undefined> {
  const candidates = name.includes("/") ? [path.resolve(cwd, name)] : searchPath.split(":").map((folder) => path.join(folder, name))
  for (const candidate of candidates) {
    try {
      const real = await realpath(candidate)
      if (!(await stat(real)).isFile()) continue
      await access(real, constants.X_OK)
      return real
    } catch { /* not this one */ }
  }
  return undefined
}

/** Resolves and hashes what `argv` would run in `cwd`; the error says why nothing can run. */
export async function bindElevated({ argv, cwd, platform = process.platform }: { argv: readonly string[]; cwd: string; platform?: NodeJS.Platform }): Promise<{ ok: true; binding: ElevatedBinding } | { ok: false; error: string }> {
  const env = elevatedEnvironment(platform)
  let folder: string
  try {
    folder = await realpath(cwd)
    if (!(await stat(folder)).isDirectory()) return { ok: false, error: `${cwd} is not a folder` }
  } catch {
    return { ok: false, error: `the folder ${cwd} does not exist` }
  }
  const name = argv[0]!
  const program = await findProgram(name, folder, env.PATH!)
  if (!program) return { ok: false, error: name.includes("/") ? `${name} is not an executable file in ${folder}` : `${name} is not on the admin PATH (${env.PATH}); give its full path` }
  try {
    return { ok: true, binding: { argv: [...argv], program, sha256: await sha256File(program), copy: await swappable(program), cwd: folder, env, files: await boundFiles(argv, folder) } }
  } catch (error) {
    return { ok: false, error: `cannot read ${program}: ${error instanceof Error ? error.message : String(error)}` }
  }
}

/** Same argv, program bytes, folder and environment: what was approved is what runs. */
export function sameBinding(a: ElevatedBinding, b: ElevatedBinding): boolean {
  const same = (x: Readonly<Record<string, string>>, y: Readonly<Record<string, string>>) => JSON.stringify(Object.entries(x).sort()) === JSON.stringify(Object.entries(y).sort())
  return a.program === b.program && a.sha256 === b.sha256 && a.copy === b.copy && a.cwd === b.cwd && a.argv.length === b.argv.length && a.argv.every((word, index) => word === b.argv[index]) && same(a.env, b.env)
    && JSON.stringify(a.files) === JSON.stringify(b.files)
}

/** A word as a POSIX shell reads it back: plain when safe, single-quoted otherwise. */
export const shellWord = (word: string) => /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`

/** The card's text: everything the approval binds, and what happens next. */
export function describeBinding({ binding, reason, timeoutMs, dialog }: { binding: ElevatedBinding; reason: string; timeoutMs: number; dialog: string }): string {
  return [
    "Runs as administrator (root), once. Approve only a command you asked for.",
    `Why: ${reason}`,
    `Command: ${binding.argv.map(shellWord).join(" ")}`,
    `Program: ${binding.program}`,
    `sha256: ${binding.sha256}${binding.copy ? " (your account can change this file: root runs a copy it checks against this hash)" : ""}`,
    ...binding.files.map((file) => `File it names: ${file.word} · sha256 ${file.sha256} (checked again just before it runs)`),
    `Folder: ${binding.cwd}`,
    `Environment: only ${Object.entries(binding.env).map(([key, value]) => `${key}=${value}`).join(" ")}`,
    `Stops after ${Math.round(timeoutMs / 1000)} s or when the turn is cancelled; nothing stays elevated afterwards.`,
    `Next: ${dialog} asks for your password. MendCode never sees it.`,
  ].join("\n")
}
