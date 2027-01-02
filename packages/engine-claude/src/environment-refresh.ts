import { lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

/** The variable the static script reads: this process's delta file. Credential names never start with `MENDCODE_` (the vault refuses them). */
export const ENV_DELTA_VARIABLE = "MENDCODE_ENV_DELTA"
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const FOLDER_PREFIX = "mendcode-claude-env-"

/**
 * Empties and remakes `dir`, true only when it is then a real folder of this user that nobody else can enter. In a shared temporary
 * folder another user may have made it first: then it is not used.
 */
function ownPrivateFolder(dir: string): boolean {
  try {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { mode: 0o700 })
    const info = lstatSync(dir)
    return info.isDirectory() && (process.getuid === undefined || info.uid === process.getuid()) && (process.platform === "win32" || (info.mode & 0o077) === 0)
  } catch {
    return false
  }
}

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

/**
 * The shell lines that bring a running process's environment up to the session's current `/env` credentials: `export` for each
 * value, `unset` for a name the process started with that is gone. Values are single-quoted, so nothing in them is expanded or run.
 */
export function environmentDelta(values: Readonly<Record<string, string>>, started: readonly string[]): string {
  const lines = started.filter((name) => NAME.test(name) && !Object.hasOwn(values, name)).map((name) => `unset ${name}`)
  for (const [name, value] of Object.entries(values)) if (NAME.test(name)) lines.push(`export ${name}=${quote(value)}`)
  return lines.length ? `${lines.join("\n")}\n` : ""
}

/**
 * Credentials saved in `/env` while a Claude Code process runs reach its next Bash command, without a restart: Claude Code sources
 * `CLAUDE_ENV_FILE` before each command, and that script sources this process's delta file when one exists.
 * - A delta exists only while the session's credentials differ from what the process started with. It is written atomically, private
 *   to the user (0600 in a 0700 folder), and removed when the credentials match again, when the process ends and when the engine stops;
 *   a folder a crashed daemon left is emptied on first use.
 * - Nothing is read per command by MendCode: the delta is written once per change, the script is the same for every process.
 * - A `CLAUDE_ENV_FILE` the daemon itself was started with is sourced first, so the user's own keeps working. A MendCode daemon's
 *   script is not: a daemon started from a chat inherits the path it is about to write, and would source itself without end.
 */
export function createEnvironmentRefresh(input: { dir?: string | undefined; inherited?: string | undefined }) {
  let root: string | undefined
  let script: string | undefined
  let next = 0

  function ensure(): { root: string; script: string } {
    if (root && script) return { root, script }
    root = input.dir && ownPrivateFolder(input.dir) ? input.dir : mkdtempSync(path.join(tmpdir(), FOLDER_PREFIX))
    const own = input.inherited && !(path.basename(input.inherited) === "env.sh" && path.basename(path.dirname(input.inherited)).startsWith(FOLDER_PREFIX)) ? `[ -r ${quote(input.inherited)} ] && . ${quote(input.inherited)}\n` : ""
    script = path.join(root, "env.sh")
    writeFileSync(script, `${own}if [ -n "\${${ENV_DELTA_VARIABLE}:-}" ] && [ -r "$${ENV_DELTA_VARIABLE}" ]; then . "$${ENV_DELTA_VARIABLE}"; fi\n`, { mode: 0o600 })
    return { root, script }
  }

  return {
    /** The variables a new process starts with, and its delta file's path; undefined when the folder cannot be made (the process then only gets values at start). */
    start(): { env: Record<string, string>; delta: string } | undefined {
      try {
        const { root, script } = ensure()
        const delta = path.join(root, `${process.pid}-${++next}.sh`)
        return { env: { CLAUDE_ENV_FILE: script, [ENV_DELTA_VARIABLE]: delta }, delta }
      } catch {
        return undefined
      }
    },
    /** Brings one process up to date: `text` from `environmentDelta`, or empty to remove its delta. */
    write(delta: string, text: string) {
      try {
        if (!text) return void rmSync(delta, { force: true })
        const temporary = `${delta}.tmp`
        writeFileSync(temporary, text, { mode: 0o600 })
        renameSync(temporary, delta)
      } catch {
        // A failed write leaves the process with what it started with; its next process gets the current values.
      }
    },
    end(delta: string) {
      try { rmSync(delta, { force: true }) } catch { /* already gone */ }
    },
    stop() {
      if (root) try { rmSync(root, { recursive: true, force: true }) } catch { /* already gone */ }
      root = script = undefined
    },
  }
}
