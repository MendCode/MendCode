import { readFile, readdir, readlink } from "node:fs/promises"

/**
 * Whether any of `pids` holds a TCP socket, listening or connected; undefined when this machine cannot tell (no `lsof`, Windows).
 * `lsof` is ended after 5 s.
 */
export async function hasTcpSockets(pids: number[], platform: NodeJS.Platform = process.platform): Promise<boolean | undefined> {
  if (!pids.length) return false
  if (platform === "linux") return linuxSockets(pids)
  if (platform !== "darwin" && platform !== "freebsd") return undefined
  try {
    const child = Bun.spawn(["lsof", "-a", "-n", "-P", "-p", pids.join(","), "-i", "TCP", "-t"], { stdin: "ignore", stdout: "pipe", stderr: "ignore" })
    const timer = setTimeout(() => child.kill("SIGKILL"), 5_000)
    try {
      const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
      // With no rows lsof exits 1.
      return text.trim() ? true : code === 0 || code === 1 ? false : undefined
    } finally { clearTimeout(timer) }
  } catch {
    return undefined
  }
}

async function linuxSockets(pids: number[]): Promise<boolean | undefined> {
  let read = false
  for (const pid of pids) {
    try {
      const links = await Promise.all((await readdir(`/proc/${pid}/fd`)).map((fd) => readlink(`/proc/${pid}/fd/${fd}`).catch(() => "")))
      read = true
      const inodes = new Set(links.flatMap((link) => /^socket:\[(\d+)\]$/.exec(link)?.[1] ?? []))
      if (!inodes.size) continue
      for (const name of ["tcp", "tcp6"]) {
        const rows = (await readFile(`/proc/${pid}/net/${name}`, "utf8").catch(() => "")).split("\n").slice(1)
        // The tenth column is the socket's inode.
        if (rows.some((row) => inodes.has(row.trim().split(/\s+/)[9] ?? ""))) return true
      }
    } catch { /* the process ended meanwhile */ }
  }
  return read ? false : undefined
}
