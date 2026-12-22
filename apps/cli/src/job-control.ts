import { spawnSync } from "node:child_process"

const ps = (field: string, pid: string) => spawnSync("ps", ["-o", `${field}=`, "-p", pid], { encoding: "utf8" }).stdout?.trim() ?? ""

/**
 * Whether a shell with job control started this process, so `fg` can bring it back after a suspend. Such a shell gives each job its
 * own process group; in a window that runs MendCode directly the group is the one that leads the session (`s` in ps's state), and a
 * stopped process there leaves a dead window.
 */
export function shellCanResume(read = ps, pid = process.pid): boolean {
  const group = read("pgid", String(pid))
  return group !== "" && !read("stat", group).includes("s")
}
