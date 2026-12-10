import { loopbackPort, rewriteLoopback } from "@mendcode/protocol/loopback"

/** What `sync.control` `ports` answers for a chat the hub owns. */
export type PortsListing = { hub: string; named: Array<{ port: number; localPort?: number }>; forwards: Array<{ hubPort: number; localPort: number; connections: number }> }

export const PORTS_USAGE = "usage: /ports [open PORT | close [PORT]]"

export type PortsCommand = { op: "list" } | { op: "open"; port: number } | { op: "close"; port?: number } | { op: "usage" }

/** `/ports`, `/ports open 5173`, `/ports close`, `/ports close 5173` (also `5173` as `localhost:5173` or an address). */
export function parsePortsCommand(text: string): PortsCommand | undefined {
  const match = /^\/ports(?:\s+(.*))?$/s.exec(text.trim())
  if (!match) return undefined
  const rest = (match[1] ?? "").trim()
  if (!rest) return { op: "list" }
  const [word, ...more] = rest.split(/\s+/)
  const target = more.join(" ")
  const port = (value: string): number | undefined => {
    const direct = /^\d{1,5}$/.test(value) ? Number(value) : loopbackPort(/^https?:/i.test(value) ? value : `http://${value}`)
    return direct !== undefined && direct >= 1 && direct <= 65_535 ? direct : undefined
  }
  if (word === "open") { const wanted = port(target); return wanted === undefined ? { op: "usage" } : { op: "open", port: wanted } }
  if (word === "close") { if (!target) return { op: "close" }; const wanted = port(target); return wanted === undefined ? { op: "usage" } : { op: "close", port: wanted } }
  return { op: "usage" }
}

/** The lines `/ports` shows for a hub chat. */
export function portsText(listing: PortsListing): string {
  const rows = listing.named.map((entry) => entry.localPort !== undefined
    ? `${entry.port} -> localhost:${entry.localPort}  forwarded  (/ports close ${entry.port})`
    : `${entry.port}  on ${listing.hub}, not forwarded  (/ports open ${entry.port}, or click its link)`)
  // A forward whose address the chat's recent text no longer names stays listed, so it can be closed.
  for (const forward of listing.forwards) if (!listing.named.some((entry) => entry.port === forward.hubPort)) rows.push(`${forward.hubPort} -> localhost:${forward.localPort}  forwarded  (/ports close ${forward.hubPort})`)
  return rows.length ? `ports of ${listing.hub}\n${rows.join("\n")}` : `no loopback address in this chat yet; when it names one (http://localhost:5173), click it or /ports open PORT`
}

/** The address a click on `url` opens once `port` of the hub is forwarded to `localPort` here. */
export const forwardedUrl = (url: string, localPort: number): string => rewriteLoopback(url, localPort)
