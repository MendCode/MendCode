import net from "node:net"
import { SYNC_PORT_CHUNK_BYTES, SYNC_PORT_QUEUE_BYTES, SYNC_TAIL_MAX_WAIT_MS, type SessionId, type SyncPeerInput } from "@mendcode/protocol"
import { SyncRefusal } from "./ingest"

/** The wait of one `port-read`, and how long the hub may stay unreachable before every forward ends. */
const READ_WAIT_MS = Math.min(20_000, SYNC_TAIL_MAX_WAIT_MS)
const HUB_LOST_MS = 30_000
const RETRY_MS = 1_000

type Reply = { ok: true; result?: Record<string, unknown> } | { ok: false; error: { code: string; message: string } }
export type PortClient = { send(command: { type: "sync.peer"; input: SyncPeerInput }): Promise<Reply>; close(): void }
export type PortForward = { sessionId: SessionId; hubPort: number; localPort: number; connections: number }
type Forward = PortForward & { server: net.Server; sockets: Set<net.Socket>; owners: Set<symbol> }
type Live = { socket: net.Socket; forward: Forward; closing: boolean }

/**
 * The device's half of a port forward (docs/sync.md, "Ports of a hub chat"): a listener on this machine's loopback for each forwarded port, whose
 * connections become streams on the hub's authenticated sync connection (`port-open`, `port-write`, `port-read`, `port-end`, `port-close`). It never binds
 * beyond `127.0.0.1`. Two connections to the hub carry it, one for the short requests and one for the long wait for the hub's bytes, so a write
 * never queues behind a wait; both exist only while a forward is open. Loaded by the first forward.
 */
export function createDevicePorts(options: {
  hub: string
  connect(name: string, timeoutMs: number): Promise<PortClient>
  /** Whether the chat is a hub chat this machine may forward for. */
  forwardable(sessionId: SessionId): boolean
  /** The loopback ports the chat's own text names, newest last. */
  named(sessionId: SessionId): number[]
  log(message: string): void
  /** Called when the set of forwards changed. */
  changed?(): void
}) {
  const forwards = new Map<string, Forward>()
  const streams = new Map<string, Live>()
  let up: PortClient | undefined
  let down: PortClient | undefined
  let loop: Promise<void> | undefined
  let stopped = false
  type Incoming = { stream: string; data?: string; closed?: true }
  /** Streams being opened, and what the hub sent on streams not known here yet: its bytes may come before its answer to the open. */
  let openings = 0
  const early = new Map<string, { items: Incoming[]; cut: boolean }>()
  let earlyBytes = 0
  const keyOf = (sessionId: SessionId, hubPort: number) => `${sessionId}:${hubPort}`

  /** A connection that ended is let go, so the next request opens another: these clients never reconnect by themselves. */
  function lost(client: PortClient) {
    if (up === client) up = undefined
    if (down === client) down = undefined
    try { client.close() } catch {}
  }
  async function call(client: PortClient, input: SyncPeerInput): Promise<Record<string, unknown>> {
    let reply: Reply
    try { reply = await client.send({ type: "sync.peer", input }) } catch (error) { lost(client); throw error }
    if (reply.ok) return reply.result ?? {}
    // A connection that closed under the request answers with this error instead of throwing.
    if (reply.error.code === "internal" && /connection closed|not connected/.test(reply.error.message)) lost(client)
    throw new SyncRefusal(reply.error.code === "forbidden" ? "forbidden" : reply.error.code === "busy" ? "busy" : "invalid", reply.error.message.replace(/^\[SYNC\]: /, ""))
  }
  /** The connection being made; a second caller waits for it instead of opening another. */
  let upOpening: Promise<PortClient> | undefined
  async function upClient() {
    if (up) return up
    upOpening ??= options.connect("sync-ports", 30_000).then((client) => { up = client; return client }).finally(() => { upOpening = undefined })
    return upOpening
  }
  /** Opens a stream on the hub; a connection found dead by this request (an outage the long wait already recovered from) is replaced once. */
  async function openStream(input: { sessionId: SessionId; port: number }): Promise<string> {
    const client = await upClient()
    try { return String((await call(client, { op: "port-open", ...input })).stream) } catch (error) {
      if (up === client || stopped) throw error
      return String((await call(await upClient(), { op: "port-open", ...input })).stream)
    }
  }
  function endStream(id: string, live: Live) {
    streams.delete(id)
    live.forward.sockets.delete(live.socket)
    live.forward.connections = live.forward.sockets.size
    live.socket.destroy()
  }
  function listen(server: net.Server, port: number): Promise<number> {
    return new Promise((resolve, reject) => {
      server.once("error", reject)
      server.listen({ host: "127.0.0.1", port }, () => { server.off("error", reject); resolve((server.address() as net.AddressInfo).port) })
    })
  }
  /** The same port as the hub's when free here, otherwise any free one. */
  async function bind(server: net.Server, hubPort: number): Promise<number> {
    try { return await listen(server, hubPort) } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== "EADDRINUSE" && code !== "EACCES") throw error
      return listen(server, 0)
    }
  }

  function accept(forward: Forward, socket: net.Socket) {
    socket.setNoDelay(true)
    forward.sockets.add(socket)
    forward.connections = forward.sockets.size
    let id: string | undefined
    let closing = false
    /** Bytes read before the hub answered, and later ones, go out in order, one request at a time. */
    let writes: Promise<void> = Promise.resolve()
    let pending = 0
    openings++
    const opened = (async () => {
      try { id = await openStream({ sessionId: forward.sessionId, port: forward.hubPort }) } catch (error) {
        options.log(`[SYNC]: a forwarded connection to ${options.hub} port ${forward.hubPort} was refused: ${error instanceof Error ? error.message : String(error)}`)
        forward.sockets.delete(socket); forward.connections = forward.sockets.size
        socket.destroy()
        return
      }
      const live: Live = { socket, forward, closing: false }
      streams.set(id, live)
      const held = early.get(id)
      if (held?.cut) endStream(id, live)
      else for (const item of held?.items ?? []) deliver(item)
      forgetEarly(id)
      startLoop()
    })().finally(settleEarly)
    socket.on("data", (chunk: Buffer) => {
      // A reader that outruns the hub is cut instead of buffered without end.
      if (pending + chunk.length > SYNC_PORT_QUEUE_BYTES) { socket.destroy(); return }
      pending += chunk.length
      writes = writes.then(async () => {
        await opened
        if (id === undefined) return
        for (let at = 0; at < chunk.length; at += SYNC_PORT_CHUNK_BYTES) await call(await upClient(), { op: "port-write", stream: id, data: chunk.subarray(at, at + SYNC_PORT_CHUNK_BYTES).toString("base64") })
      }).catch(() => { socket.destroy() }).finally(() => { pending -= chunk.length })
    })
    const hangUp = () => {
      if (closing) return
      closing = true
      void writes.finally(async () => {
        await opened
        if (id === undefined) return
        try { if (up) await call(up, { op: "port-close", stream: id }) } catch {}
        const live = streams.get(id)
        if (live) endStream(id, live)
      })
    }
    // The client sends nothing more but may still read: what it sent goes out, then its end, and the answer comes back as before.
    socket.on("end", () => {
      writes = writes.then(async () => {
        await opened
        if (id !== undefined && !closing) await call(await upClient(), { op: "port-end", stream: id })
      }).catch(hangUp)
    })
    socket.on("close", hangUp)
    socket.on("error", hangUp)
  }

  function deliver(item: Incoming) {
    const live = streams.get(item.stream)
    if (!live) { if (up) void call(up, { op: "port-close", stream: item.stream }).catch(() => {}); return }
    if (item.data) live.socket.write(Buffer.from(item.data, "base64"))
    if (item.closed) { live.closing = true; live.socket.end(); setTimeout(() => endStream(item.stream, live), 2_000).unref?.() }
  }
  /** Kept until the open is answered, all streams together within the queue limit: the one that passes it is closed on the hub, and here once it opens. */
  function keepEarly(item: Incoming) {
    const held = early.get(item.stream) ?? { items: [], cut: false }
    early.set(item.stream, held)
    if (held.cut) return
    const size = item.data?.length ?? 0
    if (earlyBytes + size <= SYNC_PORT_QUEUE_BYTES) { held.items.push(item); earlyBytes += size; return }
    forgetEarly(item.stream)
    early.set(item.stream, { items: [], cut: true })
    void upClient().then((client) => call(client, { op: "port-close", stream: item.stream })).catch(() => {})
  }
  function forgetEarly(stream: string) {
    for (const item of early.get(stream)?.items ?? []) earlyBytes -= item.data?.length ?? 0
    early.delete(stream)
  }
  /** An open was answered: with none left, the streams still unknown are nobody's. */
  function settleEarly() {
    if (--openings > 0) return
    const left = [...early.values()].flatMap((held) => held.items)
    early.clear()
    earlyBytes = 0
    for (const item of left) deliver(item)
  }

  /** The long wait for what the hub's side of any stream sent; runs only while a forward exists. */
  function startLoop() {
    if (loop || stopped) return
    loop = (async () => {
      let lostSince = 0
      while (!stopped && forwards.size) {
        try {
          down ??= await options.connect("sync-ports-read", READ_WAIT_MS + 15_000)
          const reply = await call(down, { op: "port-read", waitMs: READ_WAIT_MS }) as { streams?: Incoming[] }
          lostSince = 0
          for (const item of reply.streams ?? []) {
            if (streams.has(item.stream) || !openings) deliver(item)
            else keepEarly(item)
          }
        } catch (error) {
          try { down?.close() } catch {}
          down = undefined
          lostSince ||= Date.now()
          if (Date.now() - lostSince > HUB_LOST_MS || error instanceof SyncRefusal && error.code === "forbidden") {
            options.log(`[SYNC]: ${options.hub} is out of reach, so its forwarded ports are closed`)
            closeAll()
            break
          }
          await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
        }
      }
    })().finally(() => { loop = undefined; if (!forwards.size) release() })
  }
  /** Both connections to the hub end when no forward is left. */
  function release() {
    try { up?.close() } catch {}
    try { down?.close() } catch {}
    up = undefined
    down = undefined
  }

  /** Ends this forward; one already closed (its port may be open again as another forward) is left alone. */
  function closeForward(forward: Forward) {
    const key = keyOf(forward.sessionId, forward.hubPort)
    if (forwards.get(key) !== forward) return
    forwards.delete(key)
    forward.server.close()
    for (const socket of forward.sockets) socket.destroy()
    for (const [id, live] of [...streams]) if (live.forward === forward) { streams.delete(id); if (up) void call(up, { op: "port-close", stream: id }).catch(() => {}) }
    options.changed?.()
    if (!forwards.size) setTimeout(() => { if (!forwards.size) release() }, 250).unref?.()
  }
  function closeAll() {
    for (const forward of [...forwards.values()]) closeForward(forward)
  }
  function closeMatching(input: { sessionId: SessionId; port?: number }): number {
    let closed = 0
    for (const forward of [...forwards.values()]) {
      if (forward.sessionId !== input.sessionId || input.port !== undefined && forward.hubPort !== input.port) continue
      closeForward(forward)
      closed++
    }
    return closed
  }
  /** Forwards being opened, and how many callers wait for each: two terminals asking for one port share one listener. */
  const opening = new Map<string, { forward: Promise<Forward>; waiting: number }>()
  async function create(input: { sessionId: SessionId; port: number }): Promise<Forward> {
    const probe = await openStream({ sessionId: input.sessionId, port: input.port })
    await call(await upClient(), { op: "port-close", stream: probe }).catch(() => {})
    const server = net.createServer({ allowHalfOpen: true })
    const forward: Forward = { sessionId: input.sessionId, hubPort: input.port, localPort: 0, connections: 0, server, sockets: new Set(), owners: new Set() }
    forward.localPort = await bind(server, input.port)
    if (stopped) { server.close(); throw new SyncRefusal("invalid", "sync is stopping") }
    server.on("connection", (socket) => accept(forward, socket))
    server.on("error", () => closeForward(forward))
    forwards.set(keyOf(input.sessionId, input.port), forward)
    startLoop()
    options.changed?.()
    return forward
  }
  const view = (forward: Forward): PortForward => ({ sessionId: forward.sessionId, hubPort: forward.hubPort, localPort: forward.localPort, connections: forward.connections })

  return {
    /**
     * Forwards `hubPort` of the hub to this machine's loopback for as long as `owner` (a client's connection) lasts. The hub is asked once first, so a port
     * nobody listens on, or one the chat does not name, is refused here with the reason instead of leaving a dead listener.
     */
    async open(input: { sessionId: SessionId; port: number; owner?: AbortSignal }): Promise<PortForward & { reused: boolean }> {
      if (stopped) throw new SyncRefusal("invalid", "sync is stopping")
      if (!options.forwardable(input.sessionId)) throw new SyncRefusal("invalid", `this chat does not run on ${options.hub}, so there is nothing to forward`)
      const key = keyOf(input.sessionId, input.port)
      const attach = (forward: Forward) => {
        if (!input.owner) return
        const owner = Symbol("owner")
        forward.owners.add(owner)
        input.owner.addEventListener("abort", () => { forward.owners.delete(owner); if (!forward.owners.size) closeForward(forward) }, { once: true })
      }
      const gone = () => new SyncRefusal("invalid", "the terminal that asked for this port has disconnected")
      if (input.owner?.aborted) throw gone()
      const existing = forwards.get(key)
      if (existing) { attach(existing); return { ...view(existing), reused: true } }
      const shared = opening.get(key)
      const entry = shared ?? { forward: create(input), waiting: 0 }
      if (!shared) opening.set(key, entry)
      entry.waiting++
      let forward: Forward
      try { forward = await entry.forward } finally {
        entry.waiting--
        if (opening.get(key) === entry) opening.delete(key)
      }
      // The terminal left while the port was opening: nobody owns the listener unless another caller has it or still waits for it.
      if (input.owner?.aborted) {
        if (!forward.owners.size && !entry.waiting) closeForward(forward)
        throw gone()
      }
      attach(forward)
      return { ...view(forward), reused: shared !== undefined }
    },
    close: closeMatching,
    /** A chat is gone (deleted, or no longer the hub's): its forwards end. */
    closeChat: (sessionId: SessionId) => closeMatching({ sessionId }),
    list(sessionId: SessionId): { named: Array<{ port: number; localPort?: number }>; forwards: PortForward[] } {
      const mine = [...forwards.values()].filter((forward) => forward.sessionId === sessionId)
      return {
        named: options.named(sessionId).map((port) => { const open = mine.find((forward) => forward.hubPort === port); return { port, ...(open ? { localPort: open.localPort } : {}) } }),
        forwards: mine.map(view),
      }
    },
    count: () => forwards.size,
    stop() { stopped = true; closeAll(); release() },
  }
}
export type DevicePorts = ReturnType<typeof createDevicePorts>
