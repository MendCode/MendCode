import { accessSync, constants, statSync } from "node:fs"
import { fileSignature } from "@mendcode/protocol/wire"
import type { ItemId } from "@mendcode/protocol"
import type { KeptScroll } from "./ui/app/session-cache"

/** How often an open terminal looks at its own binary: one `stat`, nothing else. */
export const RELAUNCH_CHECK_MS = 20_000
/** Set for the process a terminal restarted into, so it can say once that it is the new build. */
export const RELAUNCHED_ENV = "MENDCODE_RELAUNCHED"

/** Launch options that describe the terminal or the daemon it uses and still hold for the same session reopened. The rest chose or started a session and are not repeated. */
const KEEP_VALUES = new Set(["--dir", "--data-dir", "--engine", "--config", "--add-dir", "--permission", "--tools", "--exclude-tools", "--system-prompt", "--append-system-prompt", "--process", "--tui", "--log-level"])
const KEEP_FLAGS = new Set(["--dangerously-skip-permissions", "--offline", "--no-context-files", "--alt-screen", "--no-alt-screen", "--accessible", "--pure", "--safe-mode", "--print-logs", "--no-print-logs", "--strict-config", "--trace", "--no-trace", "--no-approve", "--no-tools", "--tui-control", "--diagnostics"])

/** What identifies the file at a path now. An install replaces the file, so one of these changes; undefined while it is missing or not runnable. */
export function binaryStamp(file: string): string | undefined {
  try {
    const stat = statSync(file)
    if (!stat.isFile() || stat.size === 0) return undefined
    accessSync(file, constants.X_OK)
    return fileSignature(stat)
  } catch {
    return undefined
  }
}

/** The arguments that reopen the same session in the same terminal: the kept launch options, the project and the session. */
export function relaunchArgs(argv: readonly string[], target: { project: string; sessionId: string }): string[] {
  const kept: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (token === "--") break
    const name = token.split("=", 1)[0]!
    if (KEEP_FLAGS.has(name)) kept.push(token)
    else if (KEEP_VALUES.has(name)) {
      kept.push(token)
      if (!token.includes("=") && i + 1 < argv.length) kept.push(argv[++i]!)
    }
  }
  return [...kept, target.project, "--session", target.sessionId]
}

/** How long `/restart` waits for the new build's first run (the system's check of a new executable included) before it says so. */
export const BUILD_CHECK_MS = 15_000

/** What the installed binary's check found: it ran, it failed, it is still running, or there is no runnable file. */
export type BuildCheck = "ok" | "failed" | "slow" | "missing"

/**
 * Runs the binary installed under the terminal once per install (`run`: `--version`, launcher.ts `warmBinary`) and remembers whether it
 * exited cleanly, keyed by its stamp: another install is checked again. A check still running when asked is waited for up to
 * `timeoutMs`, and stays: asking again waits for the same run.
 */
export function createBuildCheck(input: { stamp(): string | undefined; run(): { once(event: "exit", listener: (code: number | null) => void): unknown; once(event: "error", listener: (error: Error) => void): unknown } | undefined }) {
  let last: { stamp: string; done: Promise<boolean> } | undefined
  return async (timeoutMs = BUILD_CHECK_MS): Promise<BuildCheck> => {
    const stamp = input.stamp()
    if (!stamp) return "missing"
    if (last?.stamp !== stamp) {
      const child = input.run()
      const done = child ? new Promise<boolean>((resolve) => { child.once("exit", (code) => resolve(code === 0)); child.once("error", () => resolve(false)) }) : Promise.resolve(false)
      last = { stamp, done }
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<"slow">((resolve) => { timer = setTimeout(() => resolve("slow"), timeoutMs) })
    const result = await Promise.race([last.done.then((ok): BuildCheck => (ok ? "ok" : "failed")), late])
    clearTimeout(timer)
    return result
  }
}

/** Carries the chat's view (relaunchView) from the terminal `/restart` replaces to the process that replaces it; read once, then dropped. */
export const RELAUNCH_VIEW_ENV = "MENDCODE_RELAUNCH_VIEW"

/** Where the reader was in the chat a terminal reopens: at the bottom, or on a row of a block, and the chat's height then. */
export type RelaunchView = { scroll: KeptScroll; height?: number }

/** The view as the environment carries it, tied to the session it belongs to. */
export function encodeRelaunchView(sessionId: string, view: RelaunchView): string {
  return JSON.stringify({ sessionId, ...view })
}

const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0

/**
 * The view handed over for `sessionId`, or undefined: missing, unreadable, malformed, or another session's (a restart that fell back to
 * a new chat). A bad value never stops the start; the chat then opens at its bottom.
 */
export function readRelaunchView(raw: string | undefined, sessionId: string): RelaunchView | undefined {
  if (!raw) return undefined
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return undefined }
  if (!parsed || typeof parsed !== "object") return undefined
  const { sessionId: owner, scroll, height } = parsed as { sessionId?: unknown; scroll?: unknown; height?: unknown }
  if (owner !== sessionId || !scroll || typeof scroll !== "object") return undefined
  const shown = height !== undefined && count(height) && height > 0 ? { height } : {}
  const s = scroll as { follow?: unknown; offset?: unknown; unseen?: unknown; anchor?: { itemId?: unknown; row?: unknown; screenRow?: unknown } }
  if (s.follow === true) return { scroll: { follow: true }, ...shown }
  if (s.follow !== false || !count(s.offset) || !count(s.unseen)) return undefined
  const a = s.anchor
  const anchor = a && typeof a.itemId === "string" && a.itemId && count(a.row) && count(a.screenRow) ? { anchor: { itemId: a.itemId as ItemId, row: a.row, screenRow: a.screenRow } } : {}
  return { scroll: { follow: false, offset: s.offset, unseen: s.unseen, ...anchor }, ...shown }
}

/** The daemon restarts itself in place with it too (packages/daemon/src/main.ts), so it lives beside the daemon. */
export { selfExec } from "@mendcode/client/self-exec"
