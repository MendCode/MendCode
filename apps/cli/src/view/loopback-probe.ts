import { loopbackPort } from "@mendcode/protocol/loopback"
import type { Line } from "../ui/theme"

/** What follows a loopback link nothing answers (muted, at the end of its row when that row is otherwise empty after it). */
export const DEAD_NOTE = " (not responding)"
/** A check lasts this long, and waits this long for a connection (docs/layout.md "Links"). */
export const PROBE_TTL_MS = 10_000
export const PROBE_TIMEOUT_MS = 300
const MAX_PORTS = 64

/** Whether anything accepts a TCP connection on `port` of this machine's loopback (IPv4 or IPv6) within the timeout. Loads `node:net` at its first call. */
export async function tcpAlive(port: number, timeoutMs = PROBE_TIMEOUT_MS): Promise<boolean> {
  const net = await import("node:net")
  return new Promise<boolean>((resolve) => {
    const sockets: Array<InstanceType<typeof net.Socket>> = []
    let failed = 0
    let done = false
    const finish = (up: boolean) => {
      if (done) return
      done = true
      clearTimeout(timer)
      for (const socket of sockets) socket.destroy()
      resolve(up)
    }
    const timer = setTimeout(() => finish(false), timeoutMs)
    for (const host of ["127.0.0.1", "::1"]) {
      const socket = net.connect({ host, port })
      sockets.push(socket)
      socket.once("connect", () => finish(true))
      socket.once("error", () => { if (++failed === 2) finish(false) })
    }
  })
}

/**
 * Remembers, per port, whether anything answered the last check. A port is checked only when `dead` is asked about it, which the screen does
 * while a link to it is drawn: never in the background, at most once per `PROBE_TTL_MS`, and the screen is redrawn only when the answer changes
 * what it shows. A port not checked yet counts as alive.
 */
export function createLoopbackProbe(options: { now(): number; changed(): void; alive?(port: number): Promise<boolean> }) {
  const known = new Map<number, { at: number; up: boolean }>()
  const asking = new Set<number>()
  const alive = options.alive ?? tcpAlive
  function check(port: number) {
    asking.add(port)
    void alive(port).catch(() => false).then((up) => {
      asking.delete(port)
      const before = known.get(port)?.up !== false
      known.delete(port)
      known.set(port, { at: options.now(), up })
      if (known.size > MAX_PORTS) known.delete(known.keys().next().value!)
      if (before !== up) options.changed()
    })
  }
  return {
    dead(port: number): boolean {
      const entry = known.get(port)
      if (!asking.has(port) && (!entry || options.now() - entry.at >= PROBE_TTL_MS)) check(port)
      return entry?.up === false
    },
  }
}
export type LoopbackProbe = ReturnType<typeof createLoopbackProbe>

/**
 * `lines` with the loopback links nothing answers muted. `dead` is asked once per port and only for a link drawn here; `skip` is asked at the
 * first such link (a chat the hub runs has links that mean the hub's own ports, which are not checked here).
 */
export function markDeadLinks(lines: Line[], input: { dead(port: number): boolean; skip(): boolean; /** Columns a row may use, and the width of a text in them. */ width: number; measure(text: string): number }): Line[] {
  let skipped: boolean | undefined
  let out: Line[] | undefined
  lines.forEach((line, at) => {
    let changed: Line | undefined
    for (let index = 0; index < line.length; index++) {
      const link = line[index]!.link
      if (!link) continue
      const port = loopbackPort(link)
      if (port === undefined) continue
      skipped ??= input.skip()
      if (skipped || !input.dead(port)) continue
      changed ??= [...line]
      changed[index] = { ...line[index]!, dim: true, underline: false }
    }
    if (!changed) return
    const last = changed.findLastIndex((span) => span.link !== undefined && loopbackPort(span.link) !== undefined && span.dim === true)
    const used = input.measure(changed.slice(0, last + 1).map((span) => span.text).join(""))
    if (changed.slice(last + 1).every((span) => !span.text.trim()) && used + DEAD_NOTE.length <= input.width) changed.splice(last + 1, 0, { text: DEAD_NOTE, dim: true })
    out ??= [...lines]
    out[at] = changed
  })
  return out ?? lines
}
