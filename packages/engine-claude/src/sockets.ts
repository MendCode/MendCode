import { readFile, readdir, readlink } from "node:fs/promises"

/**
 * Whether a process holds an open internet socket (TCP, IPv4 or IPv6). A `claude` that waits for the API holds one; a `claude` that
 * holds none while it says nothing is waiting on nothing. Undefined when this machine cannot tell (no `lsof`, no `/proc`, Windows).
 * Asked only after minutes of silence in a turn, so it costs nothing while Claude Code streams.
 */
export async function hasInternetSockets(pid: number, platform: NodeJS.Platform = process.platform): Promise<boolean | undefined> {
  if (!Number.isSafeInteger(pid) || pid <= 1) return undefined
  if (platform === "linux") return linuxSockets(pid)
  if (platform === "darwin" || platform === "freebsd") return lsofSockets(pid)
  return undefined
}

async function lsofSockets(pid: number): Promise<boolean | undefined> {
  try {
    const proc = Bun.spawn(["lsof", "-a", "-n", "-P", "-p", String(pid), "-i", "TCP", "-s", "TCP:^LISTEN"], { stdout: "pipe", stderr: "ignore", stdin: "ignore" })
    const timer = setTimeout(() => proc.kill(), 5_000)
    const [text, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
    clearTimeout(timer)
    // lsof exits 1 with no rows when the process has no socket of that kind; a row after the header is a socket.
    if (text.trim().split("\n").length > 1) return true
    return code === 0 || code === 1 ? false : undefined
  } catch {
    return undefined
  }
}

async function linuxSockets(pid: number): Promise<boolean | undefined> {
  try {
    const inodes = new Set<string>()
    for (const fd of await readdir(`/proc/${pid}/fd`)) {
      const target = await readlink(`/proc/${pid}/fd/${fd}`).catch(() => "")
      const match = /^socket:\[(\d+)\]$/.exec(target)
      if (match) inodes.add(match[1]!)
    }
    if (!inodes.size) return false
    for (const table of ["tcp", "tcp6"]) {
      const rows = (await readFile(`/proc/${pid}/net/${table}`, "utf8").catch(() => "")).split("\n").slice(1)
      // Columns: sl local remote state … inode (the tenth). A listening socket (state 0A) waits for nobody.
      for (const row of rows) {
        const columns = row.trim().split(/\s+/)
        if (columns.length > 9 && columns[3] !== "0A" && inodes.has(columns[9]!)) return true
      }
    }
    return false
  } catch {
    return undefined
  }
}
