import { processField } from "./launcher"

/**
 * Whether a shell with job control started this process, so `fg` can bring it back after a suspend. Such a shell gives each job its
 * own process group; in a window that runs MendCode directly the group is the one that leads the session (`s` in ps's state), and a
 * stopped process there leaves a dead window.
 */
export function shellCanResume(read = processField, pid = process.pid): boolean {
  const group = read("pgid", String(pid))
  const status = group && read("stat", group)
  return status !== "" && !status.includes("s")
}
