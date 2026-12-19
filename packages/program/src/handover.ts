import { readFileSync } from "node:fs"
import path from "node:path"

/**
 * A daemon replacing another (a terminal switching to a new build, apps/cli/src/launcher.ts `ensureDaemon({ after })`) starts while
 * the old one stops, and takes the data directory the moment it is let go: its runtime start and module loading overlap the old
 * daemon's stop instead of following it. This is the longest it waits before trying anyway (the lock then names who still holds it).
 */
export const HANDOVER_WAIT_MS = 30_000

/** Whether `pid` still holds `dir`'s writer lock: the lock names it and the process is alive. Reads one file, signals nothing. */
export function holdsDataDir(dir: string, pid: number) {
  let owner: number
  try {
    owner = Number(readFileSync(path.join(dir, "mendd.lock"), "utf8"))
  } catch {
    return false
  }
  if (owner !== pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

/** Waits until `pid` no longer holds `dir` (polled every `pollMs`), at most `timeoutMs`; true when it let go in time. */
export async function waitForHandover(dir: string, pid: number, { timeoutMs = HANDOVER_WAIT_MS, pollMs = 10 }: { timeoutMs?: number; pollMs?: number } = {}) {
  const deadline = Date.now() + timeoutMs
  while (holdsDataDir(dir, pid)) {
    if (Date.now() >= deadline) return false
    await Bun.sleep(pollMs)
  }
  return true
}
