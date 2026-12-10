import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import path from "node:path"
import { isLoopbackHost, parseRemoteAddress } from "@mendcode/protocol/wire"

export const REMOTE_TOKENS_FILE = "remote-tokens.json"

/** A folder with symlinks resolved; one that does not exist (yet) keeps its normalized spelling. */
function canonicalFolder(folder: string): string {
  const absolute = path.resolve(folder)
  try { return realpathSync(absolute) } catch { return absolute }
}
/** `expiresAt` (epoch ms): after it the token no longer authenticates and an open connection drops; absent means it never expires. */
/**
 * `scope: "sync-run"`: a sync token that may also start chats, send prompts, cancel and answer approvals in the hub's own projects
 * (docs/sync.md, "Running on the hub"). `scope: "sync"`: the token of a device daemon that syncs sessions with this one (docs/sync.md); it may send only `hello` and
 * `sync.peer`, nothing else. `scope: "bot"`: the token of a chat bot on another machine (docs/remote.md, "Bot bridge"); it runs
 * turns only in sessions under its `root` folder and hears of nothing else. Absent means the token's usual authority (full, or read-only).
 */
export type RemoteTokenScope = "sync" | "sync-run" | "bot"
export type RemoteTokenInfo = { name: string; readOnly: boolean; createdAt: number; lastUsedAt?: number; expiresAt?: number; scope?: RemoteTokenScope; root?: string }
type Entry = RemoteTokenInfo & { hash: string }
const hashToken = (token: string) => createHash("sha256").update(token).digest()

/** Tokens never enter settings, logs or command replies. Management is local, against an explicit data dir. */
export function remoteTokens(dir: string) {
  const file = path.join(dir, REMOTE_TOKENS_FILE)
  function read(): Entry[] {
    let text: string
    try { text = readFileSync(file, "utf8") } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
      throw new Error("remote token store unreadable")
    }
    let entries: unknown
    try { entries = JSON.parse(text) } catch { throw new Error("invalid remote token store") }
    if (!Array.isArray(entries) || entries.length > 1000 || entries.some((e) => !e || typeof e.name !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(e.name) || typeof e.readOnly !== "boolean" || !/^[a-f0-9]{64}$/.test(e.hash) || !Number.isFinite(e.createdAt) || (e.lastUsedAt !== undefined && !Number.isFinite(e.lastUsedAt)) || (e.expiresAt !== undefined && !Number.isFinite(e.expiresAt)) || (e.scope !== undefined && (!["sync", "sync-run", "bot"].includes(e.scope) || e.readOnly)) || (e.scope === "bot") !== (e.root !== undefined) || (e.root !== undefined && (typeof e.root !== "string" || !path.isAbsolute(e.root))))) throw new Error("invalid remote token store")
    chmodSync(file, 0o600)
    return entries as Entry[]
  }
  function update<T>(run: (entries: Entry[]) => T): T {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const lock = `${file}.lock`
    let fd: number
    try { fd = openSync(lock, "wx", 0o600) } catch { throw new Error("remote token store busy") }
    try {
      const entries = read()
      const result = run(entries)
      const temp = `${file}.${randomBytes(8).toString("hex")}.tmp`
      try {
        writeFileSync(temp, `${JSON.stringify(entries, null, 2)}\n`, { mode: 0o600, flag: "wx" })
        renameSync(temp, file)
      } finally {
        try { unlinkSync(temp) } catch {}
      }
      return result
    } finally {
      closeSync(fd)
      unlinkSync(lock)
    }
  }
  const info = (entry: Entry): RemoteTokenInfo => ({ name: entry.name, readOnly: entry.readOnly, createdAt: entry.createdAt, ...(entry.lastUsedAt === undefined ? {} : { lastUsedAt: entry.lastUsedAt }), ...(entry.expiresAt === undefined ? {} : { expiresAt: entry.expiresAt }), ...(entry.scope ? { scope: entry.scope } : {}), ...(entry.root ? { root: entry.root } : {}) })
  const live = (entry: Entry) => entry.expiresAt === undefined || Date.now() < entry.expiresAt
  let checked: { stamp: string; entries: Entry[] } | undefined
  const matches = (entries: Entry[], peer: { name: string; hash: string; readOnly: boolean; scope?: RemoteTokenScope; root?: string }) =>
    entries.some((e) => e.name === peer.name && e.hash === peer.hash && e.readOnly === peer.readOnly && e.scope === peer.scope && e.root === peer.root && live(e))
  return {
    create(input: { name?: string; readOnly?: boolean; expiresInMs?: number; sync?: boolean; run?: boolean; botRoot?: string } = {}) {
      const name = input.name ?? `token-${randomBytes(4).toString("hex")}`
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name)) throw new Error("token name must use letters, digits, _ or - (1–64)")
      if (input.sync && input.readOnly) throw new Error("a sync token cannot also be read-only")
      if (input.run && !input.sync) throw new Error("a run token is a sync token that may also run turns: use sync and run together")
      if (input.botRoot !== undefined && (input.sync || input.readOnly)) throw new Error("a bot token cannot also be sync or read-only")
      if (input.botRoot !== undefined && (!path.isAbsolute(input.botRoot) || path.resolve(input.botRoot) === path.parse(input.botRoot).root)) throw new Error("a bot token needs an absolute folder that is not the filesystem root")
      // The daemon compares session folders with symlinks resolved, so the stored root is the real folder too (a root given as a link keeps working).
      const botRoot = input.botRoot === undefined ? undefined : canonicalFolder(input.botRoot)
      if (botRoot !== undefined && botRoot === path.parse(botRoot).root) throw new Error("a bot token needs an absolute folder that is not the filesystem root")
      const token = randomBytes(32).toString("base64url")
      return update((entries) => {
        if (entries.some((e) => e.name === name)) throw new Error("token name already exists")
        if (entries.length >= 1000) throw new Error("remote token limit reached")
        const entry: Entry = { name, readOnly: input.readOnly ?? false, createdAt: Date.now(), hash: hashToken(token).toString("hex"), ...(input.expiresInMs ? { expiresAt: Date.now() + input.expiresInMs } : {}), ...(input.sync ? { scope: input.run ? "sync-run" as const : "sync" as const } : {}), ...(botRoot !== undefined ? { scope: "bot" as const, root: botRoot } : {}) }
        entries.push(entry)
        return { token, ...info(entry) }
      })
    },
    list: () => read().map(info),
    revoke(name: string) {
      return update((entries) => {
        const index = entries.findIndex((e) => e.name === name)
        if (index < 0) throw new Error("unknown token name")
        entries.splice(index, 1)
      })
    },
    authenticate(token: string) {
      const digest = hashToken(token)
      return update((entries) => {
        let matched: Entry | undefined
        for (const entry of entries) if (timingSafeEqual(digest, Buffer.from(entry.hash, "hex")) && live(entry)) matched = entry
        if (!matched) return undefined
        matched.lastUsedAt = Date.now()
        return { ...matched }
      })
    },
    active(peer: { name: string; hash: string; readOnly: boolean; scope?: RemoteTokenScope; root?: string }) {
      // Asked on every request of a remote connection: the file is read and checked again only when it changed (every write renames a new file in).
      let stamp = ""
      try { const info = statSync(file); stamp = `${info.ino}:${info.size}:${info.mtimeMs}` } catch {}
      if (!stamp || stamp !== checked?.stamp) { const entries = read(); checked = stamp ? { stamp, entries } : undefined; return matches(entries, peer) }
      return matches(checked!.entries, peer)
    },
  }
}

/** Backoff is address-scoped, bounded in memory, and successful authentication cannot erase failures. */
export function remoteBackoff(now = Date.now) {
  const failures = new Map<string, { count: number; until: number; expires: number }>()
  return {
    blocked(address: string) {
      const entry = failures.get(address)
      if (entry && now() >= entry.expires) failures.delete(address)
      return entry !== undefined && now() < entry.until
    },
    fail(address: string) {
      const time = now()
      for (const [key, entry] of failures) if (time >= entry.expires) failures.delete(key)
      const count = Math.min(8, (failures.get(address)?.count ?? 0) + 1)
      if (failures.size >= 4096 && !failures.has(address)) failures.delete(failures.keys().next().value!)
      failures.set(address, { count, until: time + Math.min(30_000, 250 * 2 ** (count - 1)), expires: time + 300_000 })
    },
  }
}

/** `tailscale`: bind only a Tailscale address and accept only peers from the tailnet ranges. */
export type RemoteMode = "tailscale"
export type RemoteListenerOptions = { listen?: string; tlsCert?: string; tlsKey?: string; mode?: RemoteMode }

/** Tailscale's ranges: IPv4 100.64.0.0/10 and IPv6 fd7a:115c:a1e0::/48 (also as an IPv4-mapped IPv6 address). */
export function tailscaleAddress(address: string): boolean {
  const host = address.replace(/^\[|\]$/g, "").toLowerCase()
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(host)?.[1] ?? host
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(mapped)
  if (v4) {
    const octets = v4.slice(1).map(Number)
    return octets.every((n) => n <= 255) && octets[0] === 100 && octets[1]! >= 64 && octets[1]! <= 127
  }
  return /^fd7a:115c:a1e0(:|$)/.test(host) && /^[0-9a-f:]+$/.test(host)
}

/** `<dir>/remote.json` contains listener settings only; flags override it. Validate before opening the store. */
export function remoteListenerConfig(dir: string, flags: RemoteListenerOptions): RemoteListenerOptions {
  let config: RemoteListenerOptions = {}
  try {
    const value = JSON.parse(readFileSync(path.join(dir, "remote.json"), "utf8"))
    if (!value || typeof value !== "object" || Object.keys(value).some((key) => !["listen", "tlsCert", "tlsKey", "mode", "server"].includes(key)) || Object.entries(value).some(([key, v]) => key !== "server" && typeof v !== "string") || value.mode !== undefined && value.mode !== "tailscale") throw new Error("invalid remote.json")
    config = { ...(value.listen ? { listen: value.listen } : {}), ...(value.tlsCert ? { tlsCert: value.tlsCert } : {}), ...(value.tlsKey ? { tlsKey: value.tlsKey } : {}), ...(value.mode ? { mode: value.mode as RemoteMode } : {}) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("invalid remote.json")
  }
  return { ...config, ...flags }
}

export function validateRemoteListener(options: RemoteListenerOptions) {
  if (!options.listen) {
    if (options.tlsCert || options.tlsKey) throw new Error("TLS listener needs --listen host:port")
    return undefined
  }
  const address = parseRemoteAddress(options.listen)
  if (Boolean(options.tlsCert) !== Boolean(options.tlsKey)) throw new Error("--tls-cert and --tls-key are required together")
  if (!isLoopbackHost(address.hostname) && (!options.tlsCert || !options.tlsKey)) throw new Error("non-loopback --listen requires --tls-cert and --tls-key")
  if (options.mode === "tailscale" && !tailscaleAddress(address.hostname)) throw new Error("remote mode tailscale listens only on a Tailscale address (100.64.0.0/10 or fd7a:115c:a1e0::/48), not a name or another address")
  return { ...address, ...(options.tlsCert && options.tlsKey ? { tls: { cert: readFileSync(options.tlsCert), key: readFileSync(options.tlsKey) } } : {}) }
}
