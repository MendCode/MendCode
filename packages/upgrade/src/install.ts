import path from "node:path"
import { realpathSync } from "node:fs"
import { sha256Hex } from "./checksum"
import { UpgradeError } from "./errors"
import { INSTALL_RECEIPT, LEGACY_INSTALL_RECEIPT, parseInstallReceipt } from "./install-receipt"
import type { UpgradeFs } from "./ports"
import { BIN_NAME, EXECUTABLE_MODE } from "./settings"
import { PROGRAM_NAME } from "@mendcode/program"

/**
 * The executables an upgrade manages. By default they live in `<dataDir>/bin`; `installPath` (the compiled program that runs, or
 * the one the installer put on PATH) puts them beside that program instead, so the command the user types is the one replaced.
 */
export function binPaths(dataDir: string, installPath?: string) {
  if (installPath) return { dir: path.dirname(installPath), current: installPath, next: `${installPath}.new`, prev: `${installPath}.prev` }
  const dir = path.join(dataDir, "bin")
  return { dir, current: path.join(dir, BIN_NAME), next: path.join(dir, `${BIN_NAME}.new`), prev: path.join(dir, `${BIN_NAME}.prev`) }
}

/**
 * The installed program a POSIX `upgrade` replaces: the running compiled binary, with symlinks resolved so a link is never replaced
 * by a file. Undefined when `mendcode` runs from source (no compiled program to replace): the data directory's `bin` is used then.
 */
export function runningInstallPath({ runningBinary, realpath = realpathSync }: { runningBinary?: string | undefined; realpath?: (file: string) => string }) {
  if (!runningBinary) return undefined
  try { return realpath(runningBinary) } catch { return runningBinary }
}

/** The name the managed executables had before (`bin/mendcode-next`, `.prev`); an install from then is moved to the new names. */
export const LEGACY_BIN_NAME = "mendcode-next"

/** Moves an install's old executables to the new names, once, unless a file already has the new name. Runs under the upgrade lock. */
export async function adoptLegacyBin(fs: UpgradeFs, dataDir: string) {
  const paths = binPaths(dataDir)
  for (const [from, to] of [[path.join(paths.dir, LEGACY_BIN_NAME), paths.current], [path.join(paths.dir, `${LEGACY_BIN_NAME}.prev`), paths.prev]] as const) {
    if (await fs.exists(from) && !await fs.exists(to)) await fs.rename(from, to)
  }
}

const within = (parent: string, child: string) => {
  const relative = path.relative(parent, child)
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))
}

/** MendCode v1's locations (set aside in `~/.mendcode-v1` when `~/.mendcode` became this version's folder); an upgrade never writes to or under them. */
export const v1Dirs = (home: string) => [path.join(home, ".mendcode-v1"), path.join(home, ".local", "share", "mendcode")]

/** The absolute data directory, or a refusal when it is (inside) a legacy MendCode directory. */
export function resolveDataDir({ dataDir, home }: { dataDir: string; home: string }) {
  const resolved = path.resolve(dataDir)
  const canonical = (file: string): string => {
    try { return realpathSync(file) } catch {
      const parent = path.dirname(file)
      return parent === file ? file : path.join(canonical(parent), path.basename(file))
    }
  }
  if (v1Dirs(home).some((v1) => within(v1, resolved) || within(canonical(v1), canonical(resolved)))) throw new UpgradeError("bad-data-dir", `${resolved} belongs to legacy MendCode; ${PROGRAM_NAME} never writes there`)
  return resolved
}

async function guarded<T>(step: string, run: () => Promise<T>) {
  try {
    return await run()
  } catch (error) {
    if (error instanceof UpgradeError) throw error
    throw new UpgradeError("io", `${step}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * Stages the binary as `mendcode.new`, keeps the running one as `.prev` and renames the new one over
 * `mendcode`. The command exists with complete content at every moment; a failure leaves it untouched.
 */
export async function installBinary({ fs, dataDir, bytes, installPath, smoke }: { fs: UpgradeFs; dataDir: string; bytes: Uint8Array; installPath?: string | undefined; smoke?: ((file: string) => Promise<void>) | undefined }) {
  const paths = binPaths(dataDir, installPath)
  await guarded(`cannot create ${paths.dir}`, () => fs.mkdir(paths.dir))
  try {
    await guarded(`cannot stage the new binary in ${paths.dir} (is the folder writable and the disk not full?)`, async () => {
      // Written fresh: whatever sits at the staging name (a link included) is removed, never written through.
      await fs.remove(paths.next)
      await fs.writeFile(paths.next, bytes)
      await fs.chmod(paths.next, EXECUTABLE_MODE)
    })
    // The staged program must start before it can take the command's place; a download that cannot run here leaves everything as it was.
    if (smoke) await smoke(paths.next)
    await guarded("cannot keep the previous binary", async () => {
      if (!(await fs.exists(paths.current))) return
      await fs.remove(paths.prev)
      await fs.copyFile(paths.current, paths.prev)
      await fs.chmod(paths.prev, EXECUTABLE_MODE)
    })
    await guarded("cannot install the new binary", () => fs.rename(paths.next, paths.current))
  } catch (error) {
    await fs.remove(paths.next).catch(() => undefined)
    throw error
  }
  return paths.current
}

const BUSY_RETRY_MS = [100, 200, 400, 800, 1_500, 3_000] as const
/** Renames a file on Windows, where a scanner can hold a program for a moment after it was written or run: a busy one is tried again for a few seconds. */
async function renameWhenFree({ fs, from, to }: { fs: UpgradeFs; from: string; to: string }) {
  for (let attempt = 0; ; attempt++) {
    try { return await fs.rename(from, to) } catch (error) {
      const wait = BUSY_RETRY_MS[attempt]
      if (wait === undefined || !["EBUSY", "EPERM", "EACCES"].includes(String((error as { code?: unknown }).code))) throw error
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }
}

/** What `install.ps1` calls the program: the executable is `<install dir>\mendcode.exe` and the replaced one waits beside it as `mendcode.exe.old`. */
export const WINDOWS_EXE = "mendcode.exe"
export const replacedExecutable = (executable: string) => `${executable}.old`

/**
 * The executable `upgrade` replaces on Windows: the running program when it is the compiled `mendcode.exe`, else the install
 * directory of `install.ps1` (`MENDCODE_INSTALL_DIR`, else `%LOCALAPPDATA%\Programs\mendcode`). Undefined when neither is known.
 */
export function windowsInstallPath({ runningBinary, env }: { runningBinary?: string | undefined; env: Record<string, string | undefined> }) {
  if (runningBinary) return runningBinary
  const dir = env.MENDCODE_INSTALL_DIR || (env.LOCALAPPDATA ? path.win32.join(env.LOCALAPPDATA, "Programs", "mendcode") : undefined)
  return dir ? path.win32.join(dir, WINDOWS_EXE) : undefined
}

/**
 * Replaces `target` with `bytes` the way Windows allows while the program runs: a running executable can be renamed but not
 * overwritten or deleted. The new file is staged beside it and its digest read back, the running one is renamed to `.old`
 * (removed at the next start of the new program), then the staged file takes its name. When the second rename fails the
 * first is undone, so `target` is always a complete program.
 */
export async function installWindowsBinary({ fs, target, bytes, sha256, smoke }: { fs: UpgradeFs; target: string; bytes: Uint8Array; sha256: string; smoke?: ((file: string) => Promise<void>) | undefined }) {
  const staged = `${target}.new`
  const old = replacedExecutable(target)
  let aside = false
  try {
    await guarded("cannot create the install directory", () => fs.mkdir(path.dirname(target)))
    await guarded("cannot stage the new executable", () => fs.writeFile(staged, bytes))
    const onDisk = await guarded("cannot read back the staged executable", () => fs.readBytes(staged))
    if (sha256Hex(onDisk) !== sha256) throw new UpgradeError("checksum-mismatch", `the staged ${path.basename(target)} does not match the verified SHA256; nothing was replaced`)
    if (smoke) await smoke(staged)
    if (await fs.exists(target)) {
      await guarded(`cannot clear ${old}: a program replaced earlier is still running, close it and run upgrade again`, () => fs.remove(old))
      await guarded(`cannot move ${target} aside`, () => renameWhenFree({ fs, from: target, to: old }))
      aside = true
    }
    await guarded("cannot put the new executable in place", () => renameWhenFree({ fs, from: staged, to: target }))
  } catch (error) {
    if (aside) {
      try { await renameWhenFree({ fs, from: old, to: target }) } catch (restore) {
        throw new UpgradeError("io", `${error instanceof Error ? error.message : String(error)}; restoring the previous program failed too (${restore instanceof Error ? restore.message : String(restore)}): it is at ${old}`)
      }
    }
    await fs.remove(staged).catch(() => undefined)
    throw error
  }
  return target
}

/** The installer's receipt beside `target` names the digest of the program; `uninstall` checks it, so a replaced program gets its new one (the tier stays). */
export async function refreshInstallReceipt({ fs, target, sha256 }: { fs: UpgradeFs; target: string; sha256: string }) {
  const dir = path.dirname(target)
  const current = path.join(dir, INSTALL_RECEIPT)
  const legacy = path.join(dir, LEGACY_INSTALL_RECEIPT)
  const text = (await fs.readText(current)) ?? (await fs.readText(legacy))
  const receipt = text === undefined ? undefined : parseInstallReceipt(text)
  const name = target.split(/[\\/]/).pop()
  // The receipt names the program it belongs to (`mendcode` or `mendcode.exe`); one for another file is left alone.
  if (!receipt || receipt.binary !== name) return false
  await fs.writeFile(`${current}.tmp`, new TextEncoder().encode(`schema=mendcode.install.v1\nbinary=${name}\nsha256=${sha256}\n${receipt.tier ? `tier=${receipt.tier}\n` : ""}`))
  await fs.rename(`${current}.tmp`, current)
  await fs.remove(legacy)
  return true
}

/** Swaps `mendcode` and `.prev`, so a second rollback goes forward again. */
export async function rollbackBinary({ fs, dataDir, installPath }: { fs: UpgradeFs; dataDir: string; installPath?: string | undefined }) {
  const paths = binPaths(dataDir, installPath)
  if (!(await fs.exists(paths.prev))) throw new UpgradeError("no-previous", `nothing to roll back: ${paths.prev} does not exist`)
  try {
    await guarded("cannot roll back", async () => {
      const hadCurrent = await fs.exists(paths.current)
      if (hadCurrent) { await fs.remove(paths.next); await fs.copyFile(paths.current, paths.next) }
      await fs.rename(paths.prev, paths.current)
      if (hadCurrent) await fs.rename(paths.next, paths.prev)
    })
  } catch (error) {
    await fs.remove(paths.next).catch(() => undefined)
    throw error
  }
  return paths.current
}
